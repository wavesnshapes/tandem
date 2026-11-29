/**
 * Tandem's MCP server (stdio). It gives any agent harness the current selection,
 * the edit log and the request queue, and lets the agent claim and finish requests.
 *
 * It reads and writes the same `.tandem/state/` files as the daemon, so it works
 * whether or not `tandem dev` is running. The protocol is JSON-RPC 2.0, one message
 * per line, as the MCP stdio transport specifies.
 */
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { ProjectState, readConfig } from './state.ts';
import type { RequestStatus } from './state.ts';

export const PROTOCOL_VERSION = '2025-06-18';

export const TOOLS = [
  {
    name: 'tandem_get_selection',
    description:
      'The element the user has selected in the Tandem editor right now: its selector, HTML, computed styles and source location (with a confidence of "exact" or "guess"). Use it when the user says "this", "that element" or "the selected one".',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'tandem_list_edits',
    description:
      'Recent edits the user made by hand in the Tandem editor, newest last. Check this before changing a file the user touched, so manual edits are not overwritten. Each entry has the property, old and new value, source location, how it was applied and its status.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'How many edits to return. Default 20.' },
        file: { type: 'string', description: 'Only edits in this file (path relative to the project root).' },
      },
    },
  },
  {
    name: 'tandem_list_requests',
    description:
      'Work Tandem is handing to you. Type "edit" is an exact change to make in the source (element, source location, property, old value, new value). "build-editor" and "build-adapter" ask you to follow the matching Tandem skill. Returns pending and claimed requests unless a status is given.',
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['pending', 'claimed', 'done', 'failed', 'cancelled', 'all'] } },
    },
  },
  {
    name: 'tandem_claim_request',
    description: 'Mark a pending request as claimed before you start working on it, so it is not picked up twice.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'tandem_complete_request',
    description:
      'Report the outcome of a request. Use status "done" after the change is in the source, or "failed" with a result that says why in one plain sentence.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        status: { type: 'string', enum: ['done', 'failed'] },
        result: { type: 'string', description: 'What you changed (file and line), or why it failed.' },
      },
      required: ['id', 'status'],
    },
  },
  {
    name: 'tandem_status',
    description: 'The detected stack, the active adapter, whether the Tandem daemon is running and how many requests are waiting.',
    inputSchema: { type: 'object', properties: {} },
  },
];

export function callTool(state: ProjectState, name: string, args: Record<string, any>): { text: string; isError?: boolean } {
  state.touchAgent();
  const json = (x: unknown) => ({ text: JSON.stringify(x, null, 2) });
  switch (name) {
    case 'tandem_get_selection': {
      const sel = state.readSelection();
      return sel ? json(sel) : { text: 'Nothing is selected in the Tandem editor.' };
    }
    case 'tandem_list_edits': {
      let edits = state.readEdits();
      if (args.file) edits = edits.filter((e) => e.target.source?.file === args.file || e.patch?.file === args.file);
      const limit = Math.max(1, Math.min(200, Number(args.limit) || 20));
      return json(edits.slice(-limit));
    }
    case 'tandem_list_requests': {
      const want = args.status as string | undefined;
      const all = state.readRequests();
      const list = want === 'all' ? all : want ? all.filter((r) => r.status === want) : all.filter((r) => r.status === 'pending' || r.status === 'claimed');
      return json(list);
    }
    case 'tandem_claim_request': {
      const r = state.updateRequest(String(args.id), 'claimed');
      return r ? json(r) : { text: `Request ${args.id} cannot be claimed. It may not exist, or it is no longer pending.`, isError: true };
    }
    case 'tandem_complete_request': {
      const status = args.status as RequestStatus;
      if (status !== 'done' && status !== 'failed') return { text: 'status must be "done" or "failed".', isError: true };
      const r = state.updateRequest(String(args.id), status, args.result ? String(args.result) : undefined);
      return r
        ? json(r)
        : { text: `Request ${args.id} cannot be completed. It may not exist, or it was already finished or cancelled by the user.`, isError: true };
    }
    case 'tandem_status': {
      const config = readConfig(state.root);
      const daemon = state.readDaemonInfo();
      return json({
        root: state.root,
        stack: config?.stack ?? null,
        adapter: daemon?.adapter ?? config?.adapter ?? null,
        daemonRunning: !!daemon,
        editorUrl: daemon?.editorUrl ?? null,
        pendingRequests: state.readRequests().filter((r) => r.status === 'pending').length,
      });
    }
  }
  return { text: `Unknown tool: ${name}`, isError: true };
}

/** Answer one JSON-RPC message. Returns null for notifications. */
export function handleMessage(state: ProjectState, msg: any): any | null {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(-32600, 'Invalid request');
  if (msg.id === undefined) return null;
  switch (msg.method) {
    case 'initialize':
      return reply({
        protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'tandem', version: '0.1.0' },
        instructions:
          'Tandem is a visual editor the user runs beside you. Before changing a file, call tandem_list_edits to see what the user edited by hand. Call tandem_list_requests to find changes the user made in the editor that are waiting for you to apply.',
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      const out = callTool(state, String(msg.params?.name), msg.params?.arguments ?? {});
      return reply({ content: [{ type: 'text', text: out.text }], isError: !!out.isError });
    }
    case 'resources/list':
      return reply({ resources: [] });
    case 'prompts/list':
      return reply({ prompts: [] });
  }
  return fail(-32601, `Method not found: ${msg.method}`);
}

export function serveMcp(root: string, input: Readable = process.stdin, output: Writable = process.stdout): Promise<void> {
  const state = new ProjectState(root);
  const rl = createInterface({ input });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      return;
    }
    const out = handleMessage(state, msg);
    if (out) output.write(JSON.stringify(out) + '\n');
  });
  return new Promise((resolve) => rl.on('close', resolve));
}
