#!/usr/bin/env node
/**
 * Tandem as a Claude Desktop extension (an MCP bundle, `.mcpb`).
 *
 * `tandem mcp` serves one project and expects `tandem dev` to run in a terminal.
 * This server needs no terminal: it is installed once, serves any project folder,
 * sets a project up on first use, and runs the Tandem daemon inside its own process.
 * When Claude Desktop quits, the daemon and the dev server stop with it.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { detectStack } from '../../cli/src/detect.ts';
import { init } from '../../cli/src/init.ts';
import { callTool, PROTOCOL_VERSION, TOOLS } from '../../daemon/src/mcp.ts';
import { runDaemon } from '../../daemon/src/run.ts';
import type { Running } from '../../daemon/src/run.ts';
import { ProjectState, readConfig } from '../../daemon/src/state.ts';

const PROJECT_ARG = {
  type: 'string',
  description: 'Absolute path of the project folder. Leave it out to use the project opened last (or the default folder from the extension settings).',
};

/** What Claude tells the user once the editor is open for the first time. */
export const TOUR = [
  'Give the user this short tour, in your own words, as numbered steps:',
  '1. Click any element in the preview to select it. The panel on the right shows its settings.',
  '2. Change a setting. The preview updates at once. The badge beside the setting says what happened: "Applied" means Tandem wrote it to the source file, "Sent to agent" means it is waiting for you (Claude).',
  '3. The switch above the settings chooses between "This element" (only what is selected) and "Whole site" (the shared style or theme value, everywhere it is used).',
  '4. Undo is the Undo button or Cmd+Z (Ctrl+Z on Windows). It is Tandem\'s own history and never touches git.',
  '5. When edits are waiting, the user says "apply my Tandem edits" and you apply them with tandem_list_requests.',
  'Then offer one next step: if there is no adapter for this stack, explain that pressing "Build an adapter for this stack" lets you make common edits instant, and that it stays off until they turn it on.',
].join('\n');

export const SETUP_PROMPT = {
  name: 'set_up_tandem',
  description: 'Set up Tandem for a project and open the visual editor, step by step.',
  arguments: [{ name: 'folder', description: 'The project folder. Leave empty to be asked.', required: false }],
};

export function setupPromptText(folder?: string): string {
  const where = folder?.trim() ? `My project is in this folder: ${folder.trim()}` : 'Ask me which folder my project is in (I can also drag the folder into this chat).';
  return [
    'Set up Tandem, the visual editor, for my project and walk me through it.',
    where,
    'Steps: 1) Call tandem_setup for that folder and tell me in plain words what you found and what Tandem will add to the project. ' +
      '2) Call tandem_open. 3) Open the editor inside the Claude app, in the built-in Browser pane. 4) Give me the short tour. Keep each step to a sentence or two.',
  ].join('\n');
}

export const EXTENSION_TOOLS = [
  {
    name: 'tandem_setup',
    description:
      'First step for a project that has not used Tandem yet, or when the user asks to set up, start or check Tandem. It changes nothing. ' +
      'It looks at the project folder and reports the stack, how the dev server will be started, whether edits can be written directly, and exactly which files Tandem will add. ' +
      'Tell the user what it found, then call tandem_open.',
    inputSchema: { type: 'object', properties: { project: PROJECT_ARG } },
  },
  {
    name: 'tandem_open',
    description:
      'Open a project in the Tandem visual editor. Use it when the user says "open this in Tandem", "let me edit this visually" or similar. ' +
      'It sets the project up on first use, starts the project\'s dev server behind Tandem, and returns the editor address. ' +
      'The editor belongs INSIDE the Claude app, in the built-in Browser pane, not in the user\'s own browser. After this call, open the returned address with the built-in browser tool ' +
      '(its name ends in Claude_Browser__preview_start, or Claude_Browser__navigate). Those tools are often not loaded yet: search your tools for "Claude_Browser" or "preview_start" and load them before deciding you have none. ' +
      'Do not pass "show": "browser" unless the user asked for their own browser in words.',
    inputSchema: {
      type: 'object',
      properties: {
        project: PROJECT_ARG,
        show: {
          type: 'string',
          enum: ['claude', 'browser'],
          description: '"claude" (default) returns the address for you to open in the built-in Browser pane. "browser" opens the user\'s own default browser: only when the user asked for that in words.',
        },
      },
    },
  },
  {
    name: 'tandem_stop',
    description: 'Stop the Tandem editor and the dev server this extension started for a project.',
    inputSchema: { type: 'object', properties: { project: PROJECT_ARG } },
  },
  ...TOOLS.map((t) => ({ ...t, inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties, project: PROJECT_ARG } } })),
];

export interface ExtensionOptions {
  /** The default project folder from the extension settings, if the user chose one. */
  defaultProject?: string;
  /** Start xerj with the daemon. Tests turn it off. */
  xerj?: boolean;
  /** Port for the Tandem proxy. Tests pass 0 for any free port. */
  proxyPort?: number;
  openBrowser?: (url: string) => void;
  log?: (line: string) => void;
}

function openInBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}

/**
 * Apps started from the Dock or Start menu get a short PATH, without the folders where
 * node version managers and package managers live. The project's dev command needs those,
 * so take the PATH the user's own shell would have.
 */
export function loginShellPath(env = process.env, platform = process.platform): string | null {
  if (platform === 'win32') return null;
  const shell = env.SHELL || '/bin/sh';
  try {
    const out = execFileSync(shell, ['-ilc', 'printf "\\n__TANDEM_PATH__%s\\n" "$PATH"'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    const line = out.split('\n').find((l) => l.startsWith('__TANDEM_PATH__'));
    const path = line?.slice('__TANDEM_PATH__'.length).trim();
    return path || null;
  } catch {
    return null;
  }
}

function alive(pid: unknown): boolean {
  if (typeof pid !== 'number') return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class Extension {
  private running = new Map<string, Running>();
  private starting = new Map<string, Promise<Running>>();
  private current: string | null = null;
  private opts: ExtensionOptions;
  private pathFixed = false;
  private heartbeat: NodeJS.Timeout;

  private beat(): void {
    for (const root of this.running.keys()) {
      try {
        new ProjectState(root).touchAgent();
      } catch {
        // The project folder went away.
      }
    }
  }

  constructor(opts: ExtensionOptions = {}) {
    this.opts = opts;
    // This server lives inside the agent's app. While it runs, the agent is connected to
    // every project it has open, so the editor should say so even between tool calls.
    this.heartbeat = setInterval(() => this.beat(), 60_000);
    this.heartbeat.unref();
    const d = opts.defaultProject?.trim();
    // An unset setting can arrive empty or as the unreplaced placeholder.
    if (d && !d.includes('${')) this.current = resolve(d);
  }

  /** The project a tool call is about. Throws a sentence the agent can pass on. */
  private project(arg: unknown): string {
    const root = typeof arg === 'string' && arg.trim() ? resolve(arg.trim()) : this.current;
    if (!root) {
      throw new Error('No project folder yet. Ask the user which folder their project is in, then call tandem_open with "project" set to its absolute path.');
    }
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`${root} is not a folder on this computer.`);
    this.current = root;
    return root;
  }

  /** Look at a project and say what opening it in Tandem will do. Nothing is written. */
  private async setup(root: string): Promise<string> {
    const lines: string[] = [`Project folder: ${root}`];
    const config = readConfig(root);
    const foreign = !config && existsSync(resolve(root, '.tandem')) && readdirSync(resolve(root, '.tandem')).length > 0;
    if (foreign) {
      lines.push('', 'Problem: this folder already has a .tandem/ folder that Tandem did not create (another tool uses the same name). Tandem will not write into it. The user has to move or rename that folder first.');
      return lines.join('\n');
    }
    const found = await detectStack(root);
    lines.push('', 'What Tandem found:', ...found.findings.map((f) => `  ${f}`));
    if (!existsSync(resolve(root, 'package.json')) && !found.dev.command) {
      lines.push('  There is no package.json here. If this is not the folder with the site or app in it, ask the user for the right one (in a monorepo it is the app folder, for example apps/web).');
    }
    lines.push('');
    if (config) {
      lines.push('This project is already set up for Tandem. Nothing more will be added.');
    } else {
      lines.push(
        'Opening it will add these to the project (nothing is committed, the user decides that):',
        '  .tandem/           Tandem\'s settings, skills and edit history for this project',
        '  .claude/skills/    three tandem-* skills, so you know how to apply edits and build adapters',
        '  AGENTS.md          a short Tandem section between tandem:start and tandem:end markers (and CLAUDE.md pointing at it)',
        'No source file is changed by setup. Source files change only when the user makes an edit in the editor.',
      );
    }
    const running = this.running.has(root);
    lines.push(
      '',
      running
        ? 'Tandem is running for this project already.'
        : found.dev.command
          ? `Opening it will run "${found.dev.command}" in the project folder and put Tandem in front of it. The first start also downloads Tandem's memory engine (xerj), about a minute.`
          : "Opening it will serve the folder's files directly. The first start also downloads Tandem's memory engine (xerj), about a minute.",
      'Everything stops when the Claude app quits, or when the user says "stop Tandem".',
      '',
      'NEXT STEP: tell the user the above in two or three plain sentences, then call tandem_open for this project.',
    );
    return lines.join('\n');
  }

  private async open(root: string, show: string): Promise<string> {
    const lines: string[] = [];
    const firstRun = !readConfig(root);
    if (firstRun) {
      // The agent connection is this extension itself, so nothing is registered in app settings.
      const result = await init({ root, cliPath: realpathSync(fileURLToPath(import.meta.url)), register: false });
      lines.push('This project was not set up for Tandem yet, so it was set up now.');
      lines.push(...result.findings.map((f) => `  ${f}`));
      lines.push(`  Files written in the project: ${result.written.join(', ')}`);
    }

    let editorUrl: string;
    const mine = this.running.get(root);
    const info = new ProjectState(root).readDaemonInfo();
    if (mine) {
      editorUrl = mine.editorUrl;
      lines.push('Tandem was already running for this project.');
    } else if (info?.editorUrl && info.pid !== process.pid && alive(info.pid)) {
      editorUrl = info.editorUrl;
      lines.push('Tandem was already running for this project (started with `tandem dev`).');
    } else {
      if (!this.pathFixed) {
        this.pathFixed = true;
        const path = loginShellPath();
        if (path) process.env.PATH = path;
      }
      let pending = this.starting.get(root);
      if (!pending) {
        pending = runDaemon({ root, xerj: this.opts.xerj, proxyPort: this.opts.proxyPort, log: this.opts.log });
        this.starting.set(root, pending);
        pending.then(
          (r) => {
            this.running.set(root, r);
            this.starting.delete(root);
            this.beat();
          },
          () => this.starting.delete(root),
        );
      }
      // Tool calls have a time limit, and a first run downloads xerj. Answer before the limit and let the start go on.
      const slow = new Promise<null>((done) => setTimeout(() => done(null), 40000).unref());
      const started = await Promise.race([pending, slow]);
      if (!started) {
        return 'Tandem is still starting (a first run downloads its memory engine and starts the dev server, which can take a minute or two). Call tandem_open again in about 30 seconds.';
      }
      editorUrl = started.editorUrl;
      lines.push(`Tandem is running. Adapter: ${started.adapter ?? 'none, edits go to you as change requests'}.`);
      lines.push(...started.notices.map((n) => `  Note: ${n}`));
    }

    lines.push('', `Editor address: ${editorUrl}`);
    if (show === 'browser') {
      (this.opts.openBrowser ?? openInBrowser)(editorUrl);
      lines.push("It was opened in the user's default browser.");
    } else {
      lines.push(
        'NEXT STEP, do it now: open this address in the built-in Browser pane of the Claude app with the tool whose name ends in Claude_Browser__preview_start (pass it as "url"). ' +
          'If that tool is not in your list, search your tools for "Claude_Browser" or "preview_start" first, since browser tools are usually loaded on demand. ' +
          'Do not open the user\'s own browser. If the built-in browser really is not available in this conversation, give the user the address as a link and tell them: ' +
          'the built-in browser is available in the Cowork and Code tabs of the Claude desktop app, and the globe icon in the side panel opens it.',
      );
    }
    lines.push('The user edits there. Changes Tandem cannot write itself reach you through tandem_list_requests.');
    if (firstRun) lines.push('', 'This is the first time this project is open in Tandem.', TOUR);
    return lines.join('\n');
  }

  async call(name: string, args: Record<string, any>): Promise<{ text: string; isError?: boolean }> {
    try {
      const root = this.project(args.project);
      if (name === 'tandem_setup') return { text: await this.setup(root) };
      if (name === 'tandem_open') return { text: await this.open(root, args.show === 'browser' ? 'browser' : 'claude') };
      if (name === 'tandem_stop') {
        const r = this.running.get(root);
        if (!r) return { text: 'This extension is not running Tandem for that project.' };
        this.running.delete(root);
        await r.stop();
        return { text: 'Stopped Tandem and the dev server for this project.' };
      }
      if (!readConfig(root)) return { text: `${root} is not set up for Tandem yet. Call tandem_open first.`, isError: true };
      const { project: _project, ...rest } = args;
      return callTool(new ProjectState(root), name, rest);
    } catch (err) {
      return { text: (err as Error).message, isError: true };
    }
  }

  async handle(msg: any): Promise<any | null> {
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
    const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(-32600, 'Invalid request');
    if (msg.id === undefined) return null;
    switch (msg.method) {
      case 'initialize':
        return reply({
          protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : PROTOCOL_VERSION,
          capabilities: { tools: {}, prompts: {} },
          serverInfo: { name: 'tandem', version: '0.1.0' },
          instructions:
            'Tandem is a visual editor for the user\'s project. For a project that is new to Tandem, or when the user asks to set up or start Tandem, call tandem_setup first and say what it found. When the user asks to open something in Tandem, call tandem_open, then open the editor address in the built-in Browser pane (Claude_Browser tools, load them by search if needed). Never open the user\'s own browser unless they ask for it. ' +
            'Before changing a file, call tandem_list_edits to see what the user edited by hand. Call tandem_list_requests to find changes the user made in the editor that are waiting for you to apply.',
        });
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: EXTENSION_TOOLS });
      case 'tools/call': {
        const out = await this.call(String(msg.params?.name), msg.params?.arguments ?? {});
        return reply({ content: [{ type: 'text', text: out.text }], isError: !!out.isError });
      }
      case 'resources/list':
        return reply({ resources: [] });
      case 'prompts/list':
        return reply({ prompts: [SETUP_PROMPT] });
      case 'prompts/get': {
        if (msg.params?.name !== SETUP_PROMPT.name) return fail(-32602, `Unknown prompt: ${msg.params?.name}`);
        return reply({
          description: SETUP_PROMPT.description,
          messages: [{ role: 'user', content: { type: 'text', text: setupPromptText(msg.params?.arguments?.folder) } }],
        });
      }
    }
    return fail(-32601, `Method not found: ${msg.method}`);
  }

  async stopAll(): Promise<void> {
    clearInterval(this.heartbeat);
    const all = [...this.running.values()];
    this.running.clear();
    await Promise.allSettled(all.map((r) => r.stop()));
  }

  serve(input: Readable = process.stdin, output: Writable = process.stdout): Promise<void> {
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
      this.handle(msg).then((out) => {
        if (out) output.write(JSON.stringify(out) + '\n');
      });
    });
    return new Promise((done) => rl.on('close', done));
  }
}

const isMain = process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  // stdout carries the protocol, so everything else goes to stderr (Claude Desktop keeps it in the extension's log).
  const extension = new Extension({ defaultProject: process.env.TANDEM_PROJECT, log: (line) => process.stderr.write(line + '\n') });
  const stop = () => extension.stopAll().finally(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  extension.serve().then(stop);
}
