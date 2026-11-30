/**
 * The daemon's HTTP server: a proxy in front of the project's dev server, plus
 * Tandem's own pages and local API under `/__tandem/`.
 *
 * The proxy passes everything through, hot-reload websockets included, and adds
 * one script tag to HTML responses. That is what makes Tandem work on any stack.
 */
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import net from 'node:net';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Adapter, Change, ElementSnapshot } from '../../adapter-kit/src/index.ts';
import { GROUP_ORDER, loadDictionary } from '../../dictionary/src/index.ts';
import { listProjectAdapters } from './adapters.ts';
import type { Picked } from './adapters.ts';
import { loadEditors } from './editors.ts';
import { trustAdapter } from './trust.ts';
import { Pipeline } from './pipeline.ts';
import { ProjectState, readConfig } from './state.ts';
import type { XerjMemory } from './xerj.ts';
import { describeRecord } from './xerj.ts';

const here = dirname(fileURLToPath(import.meta.url));
const OVERLAY_DIR = join(here, '..', '..', 'overlay', 'src');
const EDITOR_DIR = join(here, '..', '..', 'editor', 'src');
export const PREFIX = '/__tandem';
const SCRIPT_TAG = `<script src="${PREFIX}/overlay.js" data-tandem></script>`;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/** Add the overlay script to an HTML document, just before the end of the head or body. */
export function injectOverlay(html: string): string {
  if (html.includes('data-tandem')) return html;
  for (const marker of ['</head>', '</body>', '</html>']) {
    const at = html.toLowerCase().lastIndexOf(marker);
    if (at !== -1) return html.slice(0, at) + SCRIPT_TAG + html.slice(at);
  }
  return html + SCRIPT_TAG;
}

export interface DaemonOptions {
  root: string;
  /** Where the project's dev server listens. */
  target: { host: string; port: number };
  adapter: Adapter | null;
  /** The active adapter's place in the project, when it is a project adapter, plus the ones that are off. */
  adapters?: Pick<Picked, 'local' | 'waiting' | 'problems'>;
  /** Look at the project's adapters again (after the user turns one on, or the agent writes one). */
  repick?: () => Promise<Picked>;
  xerj?: XerjMemory | null;
  /** Problems worth showing in the panel, such as xerj not starting. */
  notices?: string[];
}

export interface Daemon {
  server: http.Server;
  state: ProjectState;
  pipeline: Pipeline;
  listen(port: number): Promise<number>;
  close(): Promise<void>;
}

function isLocalHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return name === 'localhost' || name === '127.0.0.1' || name === '::1';
}

async function readBody(req: IncomingMessage, limit = 2_000_000): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('Request body too large.');
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

function isSnapshot(x: any): x is ElementSnapshot {
  return !!x && typeof x.selector === 'string' && typeof x.tag === 'string' && Array.isArray(x.classes);
}

export function createDaemon(opts: DaemonOptions): Daemon {
  const state = new ProjectState(opts.root);
  state.ensure();
  const pipeline = new Pipeline(state, opts.adapter, opts.adapters?.local ?? null);
  let waiting = opts.adapters?.waiting ?? [];
  let adapterProblems = opts.adapters?.problems ?? [];
  const adapterPrint = () => listProjectAdapters(opts.root).found.map((a) => a.id + a.hash).join(',');
  let lastAdapters = adapterPrint();
  let repicking: Promise<void> = Promise.resolve();
  /** Pick the adapter again. The agent may have written or fixed one while Tandem was running. */
  const repick = (): Promise<void> => {
    if (!opts.repick) return Promise.resolve();
    repicking = repicking.then(async () => {
      try {
        const picked = await opts.repick!();
        pipeline.setAdapter(picked.adapter, picked.local);
        waiting = picked.waiting;
        adapterProblems = picked.problems;
        lastAdapters = adapterPrint();
      } catch {
        // The adapters stay as they were.
      }
      push();
    });
    return repicking;
  };
  const clients = new Set<ServerResponse>();
  const sockets = new Set<net.Socket>();

  const push = () => {
    for (const res of clients) res.write(`event: state\ndata: {}\n\n`);
  };
  pipeline.onChange = (kind, record: any) => {
    if (opts.xerj) void opts.xerj.store(record.id ?? kind, describeRecord(kind, record), { kind, record });
    push();
  };

  // Requests change on disk when the agent works on them, so watch for that too.
  let lastPrint = state.fingerprint();
  const poll = setInterval(() => {
    const print = state.fingerprint();
    if (print !== lastPrint) {
      lastPrint = print;
      push();
    }
    if (opts.repick && adapterPrint() !== lastAdapters) void repick();
  }, 1000);
  poll.unref();

  // File watchers of dev servers can miss the second of two writes that land a few
  // milliseconds apart, which leaves the preview one step behind the source. Source
  // writes are therefore spaced out and never overlap.
  const WRITE_GAP_MS = 250;
  let lastWrite = 0;
  let writeQueue: Promise<unknown> = Promise.resolve();
  const spaced = <T>(work: () => T | Promise<T>): Promise<T> => {
    const run = writeQueue.then(async () => {
      const wait = lastWrite + WRITE_GAP_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        return await work();
      } finally {
        lastWrite = Date.now();
      }
    });
    writeQueue = run.catch(() => {});
    return run;
  };

  const snapshotState = () => {
    const config = readConfig(opts.root);
    const edits = state.readEdits();
    const requests = state.readRequests();
    const agentConnected = state.agentConnected();
    const level = pipeline.adapter ? 3 : agentConnected ? 2 : 1;
    return {
      project: { root: opts.root, stack: config?.stack ?? null },
      adapter: pipeline.adapter?.name ?? null,
      adapterTrial: pipeline.trialRemaining(),
      adaptersWaiting: waiting,
      adapterProblems,
      supportLevel: level,
      agentConnected,
      xerj: !!opts.xerj,
      notices: opts.notices ?? [],
      selection: state.readSelection(),
      edits: edits.slice(-60),
      requests: requests.filter((r) => r.status === 'pending' || r.status === 'claimed'),
      canUndo: pipeline.canUndo(),
      canRedo: pipeline.canRedo(),
    };
  };

  async function handleApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method ?? 'GET';
    // Only pages served by this daemon may call the API. The custom header cannot be
    // sent across origins without a preflight, and no preflight is ever answered.
    if (!isLocalHost(req.headers.host)) return sendJson(res, 403, { error: 'Tandem only answers on localhost.' });
    if (method !== 'GET' && req.headers['x-tandem'] !== '1') return sendJson(res, 403, { error: 'Missing x-tandem header.' });

    if (method === 'GET' && path === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`event: state\ndata: {}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (method === 'GET' && path === '/state') return sendJson(res, 200, snapshotState());
    if (method === 'GET' && path === '/dictionary') {
      return sendJson(res, 200, { groups: GROUP_ORDER, entries: loadDictionary(opts.root), editors: loadEditors(opts.root) });
    }
    if (method === 'POST' && path === '/selection') {
      const body = await readBody(req);
      if (body.element === null) {
        state.writeSelection(null);
        if (opts.xerj) void opts.xerj.store('selection', describeRecord('selection', null), { kind: 'selection', record: null });
        return sendJson(res, 200, { selection: null });
      }
      if (!isSnapshot(body.element)) return sendJson(res, 400, { error: 'element is not a snapshot.' });
      const source = await pipeline.locate(body.element);
      const selection = { time: new Date().toISOString(), url: String(body.url ?? ''), element: body.element, source };
      state.writeSelection(selection);
      lastPrint = state.fingerprint();
      if (opts.xerj) void opts.xerj.store('selection', describeRecord('selection', selection), { kind: 'selection', record: selection });
      return sendJson(res, 200, { selection });
    }
    if (method === 'POST' && path === '/edits') {
      const body = await readBody(req);
      const c = body.change;
      if (!isSnapshot(body.target) || !c || typeof c.property !== 'string' || typeof c.to !== 'string') {
        return sendJson(res, 400, { error: 'An edit needs a target snapshot and a change.' });
      }
      const change: Change = { property: c.property, from: String(c.from ?? ''), to: c.to };
      if (c.scope === 'theme') {
        change.scope = 'theme';
        const sh = c.shared;
        if (sh && sh.kind === 'token' && typeof sh.name === 'string' && /^--[\w-]+$/.test(sh.name)) {
          change.shared = { kind: 'token', name: sh.name, selector: typeof sh.selector === 'string' ? sh.selector : undefined, conditional: !!sh.conditional };
        } else if (sh && sh.kind === 'rule' && typeof sh.selector === 'string') {
          change.shared = { kind: 'rule', selector: sh.selector, count: Number(sh.count) || undefined, conditional: !!sh.conditional };
        }
      }
      const result = await spaced(() => pipeline.commit({ target: body.target, change }));
      return sendJson(res, 200, { ...result, state: snapshotState() });
    }
    const decide = /^\/edits\/(edit_\d+)\/(approve|decline|verify)$/.exec(path);
    if (method === 'POST' && decide) {
      const body = await readBody(req);
      const result = await spaced(() =>
        decide[2] === 'verify'
          ? pipeline.verify(decide[1], body.ok === true, typeof body.seen === 'string' ? body.seen.slice(0, 80) : undefined)
          : pipeline.resolveProposal(decide[1], decide[2] === 'approve'),
      );
      if (!result) return sendJson(res, 409, { error: 'That edit is not waiting for this.', state: snapshotState() });
      return sendJson(res, 200, { ...result, state: snapshotState() });
    }
    if (method === 'POST' && path === '/adapters/trust') {
      const body = await readBody(req);
      // The fingerprint is taken now, from the files as they are, so what the user turns on is what runs.
      const found = listProjectAdapters(opts.root).found.find((a) => a.id === body.id);
      if (!found) return sendJson(res, 404, { error: 'There is no adapter with that name in this project.' });
      trustAdapter(opts.root, found.id, found.hash);
      await repick();
      return sendJson(res, 200, { state: snapshotState() });
    }
    if (method === 'POST' && path === '/undo') return sendJson(res, 200, { ...(await spaced(() => pipeline.undo())), state: snapshotState() });
    if (method === 'POST' && path === '/redo') return sendJson(res, 200, { ...(await spaced(() => pipeline.redo())), state: snapshotState() });
    if (method === 'POST' && path === '/requests') {
      const body = await readBody(req);
      if (body.type !== 'build-editor' && body.type !== 'build-adapter') return sendJson(res, 400, { error: 'Unknown request type.' });
      const selection = state.readSelection();
      const target = selection
        ? { selector: selection.element.selector, html: selection.element.html, source: selection.source }
        : { selector: '', source: null };
      const request = pipeline.requestBuild(body.type, target, String(body.note ?? ''));
      return sendJson(res, 200, { request, agentConnected: state.agentConnected(), state: snapshotState() });
    }
    const cancel = /^\/requests\/(req_\d+)\/cancel$/.exec(path);
    if (method === 'POST' && cancel) {
      const request = pipeline.cancelRequest(cancel[1]);
      return sendJson(res, request ? 200 : 409, { request, state: snapshotState() });
    }
    sendJson(res, 404, { error: 'Unknown Tandem API route.' });
  }

  function serveFile(res: ServerResponse, dir: string, name: string): void {
    const file = normalize(join(dir, name));
    if (!file.startsWith(dir) || !existsSync(file)) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  }

  function proxy(req: IncomingMessage, res: ServerResponse): void {
    const headers = { ...req.headers };
    // Ask for an uncompressed response so HTML can be read and extended.
    delete headers['accept-encoding'];
    headers.host = `${opts.target.host.includes(':') ? `[${opts.target.host}]` : opts.target.host}:${opts.target.port}`;
    const upstream = http.request(
      { host: opts.target.host, port: opts.target.port, method: req.method, path: req.url, headers },
      (up) => {
        const type = String(up.headers['content-type'] ?? '');
        const isHtml = type.includes('text/html') && !up.headers['content-encoding'];
        if (!isHtml) {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
          return;
        }
        const chunks: Buffer[] = [];
        up.on('data', (c) => chunks.push(c));
        up.on('end', () => {
          const body = Buffer.from(injectOverlay(Buffer.concat(chunks).toString('utf8')), 'utf8');
          const out = { ...up.headers };
          delete out['content-length'];
          delete out['transfer-encoding'];
          delete out.etag;
          out['content-length'] = String(body.length);
          res.writeHead(up.statusCode ?? 200, out);
          res.end(body);
        });
      },
    );
    upstream.on('error', () => {
      if (res.headersSent) return res.destroy();
      res.writeHead(502, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><meta charset="utf-8"><title>Tandem</title><body style="font:16px system-ui;padding:40px">' +
          '<h1>The dev server is not answering</h1><p>Tandem is running, and the project\'s own dev server is not reachable yet. ' +
          'This page reloads when it is back.</p><script>setTimeout(()=>location.reload(),1500)</script></body>',
      );
    });
    req.pipe(upstream);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (path === PREFIX || path.startsWith(PREFIX + '/')) {
      const rest = path.slice(PREFIX.length) || '/';
      if (rest.startsWith('/api/')) {
        handleApi(req, res, rest.slice(4)).catch((err) => {
          if (!res.headersSent) sendJson(res, 500, { error: (err as Error).message });
          else res.end();
        });
        return;
      }
      if (rest === '/overlay.js') return serveFile(res, OVERLAY_DIR, 'overlay.js');
      if (rest === '/') return serveFile(res, EDITOR_DIR, 'index.html');
      return serveFile(res, EDITOR_DIR, rest.slice(1));
    }
    proxy(req, res);
  });

  // Websockets (hot reload) are passed straight through to the dev server.
  server.on('upgrade', (req, socket, head) => {
    const upstream = net.connect(opts.target.port, opts.target.host, () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      upstream.write(lines.join('\r\n') + '\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    const end = () => {
      upstream.destroy();
      socket.destroy();
    };
    upstream.on('error', end);
    socket.on('error', end);
    upstream.on('close', end);
    socket.on('close', end);
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  return {
    server,
    state,
    pipeline,
    listen(port: number) {
      return new Promise<number>((resolve, reject) => {
        let tries = 0;
        const attempt = (p: number) => {
          server.once('error', (err: NodeJS.ErrnoException) => {
            if (err.code === 'EADDRINUSE' && tries++ < 20) attempt(p + 1);
            else reject(err);
          });
          server.listen(p, '127.0.0.1', () => {
            server.removeAllListeners('error');
            resolve((server.address() as net.AddressInfo).port);
          });
        };
        attempt(port);
      });
    },
    close() {
      clearInterval(poll);
      for (const res of clients) res.end();
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
