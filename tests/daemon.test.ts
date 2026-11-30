import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { check, linkResolves } from '../packages/cli/src/check.ts';
import { detectStack } from '../packages/cli/src/detect.ts';
import { claudeDesktopConfigPath, mergeCodexServer, mergeJsonServer } from '../packages/cli/src/harness.ts';
import { init, upsertBlock } from '../packages/cli/src/init.ts';
import { buildCommand } from '../packages/daemon/src/devserver.ts';
import { runDaemon } from '../packages/daemon/src/run.ts';
import { createDaemon, injectOverlay } from '../packages/daemon/src/server.ts';
import { ProjectState } from '../packages/daemon/src/state.ts';
import { assetFor, projectSlug, sha256, verifyArchive, XERJ_ASSETS, XerjMemory } from '../packages/daemon/src/xerj.ts';
import { loadDictionary, searchDictionary, validateEntries, validateEntry } from '../packages/dictionary/src/index.ts';
import { cleanup, cliPath, copyExample, el, repoRoot, tempDir } from './helpers.ts';

const closers: (() => Promise<unknown> | unknown)[] = [];
after(async () => {
  for (const close of closers.splice(0)) await close();
  cleanup();
});

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)));
}

const post = (base: string, path: string, body: unknown, headers: Record<string, string> = { 'x-tandem': '1' }) =>
  fetch(`${base}/__tandem/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

// ---------- Phase 1: init ----------

test('tandem init detects the stack of each sample app and writes .tandem/config.json without asking a question', async () => {
  const expected: Record<string, [string, string, string | null, string | null]> = {
    'static-html': ['static-html', 'css', null, null],
    'react-tailwind': ['react', 'tailwind', 'react-tailwind', 'npm run dev'],
    'threejs-scene': ['static-html', 'css', null, null],
    'astro-minimal': ['astro', 'css', null, 'npm run dev'],
  };
  for (const [name, [framework, styling, adapter, command]] of Object.entries(expected)) {
    const root = copyExample(name);
    // stdin is closed, so any question would hang or fail.
    const result = await init({ root, cliPath, home: tempDir(), register: true });
    const config = JSON.parse(readFileSync(join(root, '.tandem/config.json'), 'utf8'));
    assert.equal(config.stack.framework, framework, name);
    assert.equal(config.stack.styling, styling, name);
    assert.equal(config.adapter, adapter, name);
    assert.equal(config.dev.command, command, name);
    assert.deepEqual(config.ports, { proxy: 4400, xerj: 9460 });
    assert.ok(result.findings.length >= 3);
    for (const dir of ['editors', 'adapters', 'dictionary']) assert.ok(existsSync(join(root, '.tandem', dir)));
  }
  assert.equal((await detectStack(join(repoRoot, 'examples/react-tailwind'))).stack.devTool, 'vite');
});

test('tandem init registers the MCP connection for Claude Desktop and keeps what is already there', async () => {
  const root = copyExample('static-html');
  const home = tempDir();
  const desktop = claudeDesktopConfigPath(home);
  mkdirSync(join(desktop, '..'), { recursive: true });
  writeFileSync(desktop, JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x', args: [] } } }));
  mkdirSync(join(home, '.codex'));
  writeFileSync(join(home, '.codex/config.toml'), 'model = "o"\n');

  const result = await init({ root, cliPath, home });
  const config = JSON.parse(readFileSync(desktop, 'utf8'));
  assert.equal(config.theme, 'dark');
  assert.deepEqual(config.mcpServers.other, { command: 'x', args: [] });
  const name = `tandem-${projectSlug(root)}`;
  assert.deepEqual(config.mcpServers[name], { command: process.execPath, args: [cliPath, 'mcp', '--project', root] });
  assert.ok(existsSync(desktop + '.tandem-backup'));
  assert.equal(result.registrations.find((r) => r.harness === 'Claude Desktop')!.result, 'added');
  // Claude Code (project scope) and Codex (TOML) as well.
  assert.ok(JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8')).mcpServers.tandem);
  const toml = readFileSync(join(home, '.codex/config.toml'), 'utf8');
  assert.ok(toml.startsWith('model = "o"\n'));
  assert.match(toml, /\n\[mcp_servers\.tandem_[a-z0-9_]+\]\ncommand = /);
  assert.equal(result.registrations.find((r) => r.harness === 'Cursor')!.result, 'not installed');

  // Running init again changes nothing.
  const again = await init({ root, cliPath, home });
  assert.equal(again.registrations.find((r) => r.harness === 'Claude Desktop')!.result, 'unchanged');
  assert.equal(mergeCodexServer(join(home, '.codex/config.toml'), 'x', { command: 'a', args: ['b'] }), 'added');
  writeFileSync(join(home, 'broken.json'), '{ nope');
  assert.throws(() => mergeJsonServer(join(home, 'broken.json'), 't', { command: 'a', args: [] }), /not valid JSON/);
});

test('the registered MCP command answers over stdio', async () => {
  const root = copyExample('static-html');
  const child = spawn(process.execPath, [cliPath, 'mcp', '--project', root], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines: any[] = [];
  let buffer = '';
  child.stdout.on('data', (c) => {
    buffer += c;
    let i;
    while ((i = buffer.indexOf('\n')) !== -1) {
      lines.push(JSON.parse(buffer.slice(0, i)));
      buffer = buffer.slice(i + 1);
    }
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'tandem_status', arguments: {} } }) + '\n');
  child.stdin.end();
  await new Promise((r) => child.on('exit', r));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].result.serverInfo.name, 'tandem');
  assert.equal(JSON.parse(lines[1].result.content[0].text).daemonRunning, false);
});

test('tandem init installs instructions and skills for Claude and for AGENTS.md-based harnesses', async () => {
  const root = copyExample('static-html');
  writeFileSync(join(root, 'AGENTS.md'), '# My project\n\nKeep it simple.\n');
  await init({ root, cliPath, home: tempDir() });
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.ok(agents.startsWith('# My project\n\nKeep it simple.\n'));
  assert.match(agents, /<!-- tandem:start -->[\s\S]*tandem_list_edits[\s\S]*tandem_list_requests[\s\S]*<!-- tandem:end -->/);
  assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), '@AGENTS.md\n');
  for (const skill of ['tandem-apply-requests', 'tandem-build-editor', 'tandem-build-adapter']) {
    assert.match(readFileSync(join(root, '.claude/skills', skill, 'SKILL.md'), 'utf8'), new RegExp(`^---\\nname: ${skill}\\n`));
    assert.ok(existsSync(join(root, '.tandem/skills', skill, 'SKILL.md')));
  }
  await init({ root, cliPath, home: tempDir() });
  assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), agents, 'a second init does not duplicate the block');
  assert.equal(upsertBlock('a\n<!-- tandem:start -->\nold\n<!-- tandem:end -->\nb\n', 'new'), 'a\n<!-- tandem:start -->\nnew\n<!-- tandem:end -->\nb\n');
});

test('tandem init refuses a .tandem folder that belongs to another tool', async () => {
  const root = copyExample('static-html');
  mkdirSync(join(root, '.tandem'));
  writeFileSync(join(root, '.tandem/other.json'), '{}');
  await assert.rejects(init({ root, cliPath, home: tempDir() }), /another tool uses the same name/);
  assert.equal(existsSync(join(root, '.tandem/config.json')), false);
});

// ---------- Phase 1: proxy ----------

test('the proxied preview behaves like the original, including hot-reload websockets', async () => {
  const page = '<!doctype html><html><head><title>t</title></head><body><h1>Hi</h1></body></html>';
  const origin = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-app': 'yes', 'set-cookie': 'a=1' });
      res.end(page);
    } else if (req.url === '/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end('console.log("<html></head>")');
    } else if (req.url === '/echo' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ body, host: req.headers.host, cookie: req.headers.cookie }));
      });
    } else {
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end('<html><body>missing</body></html>');
    }
  });
  // A minimal stand-in for a hot-reload socket: it upgrades and echoes bytes.
  origin.on('upgrade', (req, socket) => {
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Path: ${req.url}\r\n\r\n`);
    socket.on('data', (d) => socket.write(`echo:${d}`));
  });
  const originPort = await listen(origin);
  const daemon = createDaemon({ root: copyExample('static-html'), target: { host: '127.0.0.1', port: originPort }, adapter: null });
  const port = await daemon.listen(0);
  closers.push(() => daemon.close(), () => origin.close());
  const base = `http://127.0.0.1:${port}`;

  // HTML is the original plus exactly one script tag.
  const res = await fetch(base + '/');
  const html = await res.text();
  const tag = '<script src="/__tandem/overlay.js" data-tandem></script>';
  assert.equal(html, page.replace('</head>', tag + '</head>'));
  assert.equal(res.headers.get('x-app'), 'yes');
  assert.equal(res.headers.get('set-cookie'), 'a=1');
  assert.equal(Number(res.headers.get('content-length')), Buffer.byteLength(html));
  // Everything else passes through untouched.
  assert.equal(await (await fetch(base + '/app.js')).text(), 'console.log("<html></head>")');
  const echo = await fetch(base + '/echo', { method: 'POST', body: 'ping', headers: { cookie: 'b=2' } });
  assert.equal(echo.status, 201);
  assert.deepEqual(await echo.json(), { body: 'ping', host: `127.0.0.1:${originPort}`, cookie: 'b=2' });
  const missing = await fetch(base + '/nope');
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /missing<script/);

  // The websocket upgrade reaches the dev server and data flows both ways.
  const got = await new Promise<string>((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write('GET /@hmr?token=1 HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: abc\r\nSec-WebSocket-Version: 13\r\n\r\n');
    });
    let data = '';
    socket.on('data', (d) => {
      data += d;
      if (data.includes('101') && !data.includes('echo:')) socket.write('reload');
      if (data.includes('echo:reload')) {
        socket.destroy();
        resolve(data);
      }
    });
    socket.on('error', reject);
  });
  assert.match(got, /^HTTP\/1\.1 101 Switching Protocols/);
  assert.match(got, /X-Path: \/@hmr\?token=1/);

  // Tandem's own pages are served under /__tandem and are not proxied.
  assert.match(await (await fetch(base + '/__tandem/')).text(), /<title>Tandem<\/title>/);
  assert.match(await (await fetch(base + '/__tandem/overlay.js')).text(), /tandem-overlay/);
  assert.equal(injectOverlay('<p>fragment</p>'), '<p>fragment</p>' + tag);
  assert.equal(injectOverlay(html), html, 'never injected twice');
});

test('selecting an element stores the selection where the agent can read it, and the API only answers its own pages', async () => {
  const root = copyExample('static-html');
  const origin = http.createServer((_, res) => res.end('ok'));
  const daemon = createDaemon({ root, target: { host: '127.0.0.1', port: await listen(origin) }, adapter: null });
  const base = `http://127.0.0.1:${await daemon.listen(0)}`;
  closers.push(() => daemon.close(), () => origin.close());

  const h1 = el({ selector: 'main > section > h1', tag: 'h1', classes: ['hero-title'], text: 'Stay by the lake', html: '<h1 class="hero-title">Stay by the lake</h1>', computed: { 'padding-top': '16px' } });
  assert.equal((await post(base, '/selection', { element: h1, url: '/' })).status, 200);
  const stored = new ProjectState(root).readSelection()!;
  assert.equal(stored.element.selector, h1.selector);
  assert.equal(stored.element.computed!['padding-top'], '16px');

  // Without the custom header (a cross-site form or script cannot send it) writes are refused.
  assert.equal((await post(base, '/selection', { element: h1 }, {})).status, 403);
  // A page on another site that points its own host name at this machine is refused too.
  const rebind = await new Promise<number>((resolve) => {
    http.get(base + '/__tandem/api/state', { headers: { host: 'evil.example' } }, (res) => resolve(res.statusCode!)).end();
  });
  assert.equal(rebind, 403);

  const edit = await (await post(base, '/edits', { target: h1, change: { property: 'padding-top', from: '16px', to: '24px' } })).json();
  assert.equal(edit.path, 'sent');
  assert.equal(edit.state.supportLevel, 1);
  assert.equal(edit.state.requests.length, 1);
  const build = await (await post(base, '/requests', { type: 'build-adapter' })).json();
  assert.equal(build.request.type, 'build-adapter');
  const state = await (await fetch(base + '/__tandem/api/state')).json();
  assert.equal(state.requests.length, 2);
  assert.equal(state.canUndo, true);
  const dict = await (await fetch(base + '/__tandem/api/dictionary')).json();
  assert.ok(dict.entries.length > 25);
});

// ---------- Phase 1: tandem dev ----------

const FAKE_XERJ = `#!/usr/bin/env node
// A stand-in for the xerj binary. It serves the documented memory routes and records what it was started with.
const http = require('node:http');
const fs = require('node:fs');
const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]);
const dataDir = args[args.indexOf('--data-dir') + 1];
const memory = {};
fs.writeFileSync(dataDir + '/started.json', JSON.stringify({ args, pid: process.pid, typesafe: process.env.TYPESAFE_API_KEY || null }));
http.createServer((req, res) => {
  const m = /^\\/_memory\\/([^/]+)$/.exec(req.url);
  if (m && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const doc = JSON.parse(body);
      (memory[m[1]] ??= {})[doc.id] = doc;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ created: true, id: doc.id, namespace: m[1] }));
    });
  } else if (m) {
    const entries = Object.values(memory[m[1]] || {});
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ count: entries.length, entries }));
  } else res.end('{}');
}).listen(port, '127.0.0.1');
process.on('SIGTERM', () => { fs.writeFileSync(dataDir + '/stopped', '1'); process.exit(0); });
`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  // A process that has exited and is waiting to be reaped still answers signal 0 on Linux.
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1][0] !== 'Z';
  } catch {
    return true;
  }
}

test('tandem dev starts the xerj sidecar, the dev server and the proxy, and stops all three cleanly', async () => {
  const root = copyExample('static-html');
  await init({ root, cliPath, home: tempDir(), register: false });
  // Give the project a real dev command, so there is a child process to stop.
  writeFileSync(join(root, 'serve.cjs'), `require('node:fs').writeFileSync('dev.pid', String(process.pid));
require('node:http').createServer((q, s) => { s.writeHead(200, {'content-type':'text/html'}); s.end(require('node:fs').readFileSync('index.html')); }).listen(process.env.PORT, '127.0.0.1');`);
  const configPath = join(root, '.tandem/config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.dev.command = `"${process.execPath}" serve.cjs`;
  config.ports.xerj = 19460 + Math.floor(Math.random() * 500);
  writeFileSync(configPath, JSON.stringify(config));

  const home = tempDir();
  const bin = join(home, 'fake-xerj.cjs');
  writeFileSync(bin, FAKE_XERJ);
  chmodSync(bin, 0o755);
  process.env.TANDEM_XERJ_BIN = bin;
  process.env.TANDEM_HOME = home;
  process.env.TYPESAFE_API_KEY = 'should-not-reach-xerj';
  let running;
  try {
    running = await runDaemon({ root, proxyPort: 0 });
  } finally {
    delete process.env.TANDEM_XERJ_BIN;
    delete process.env.TYPESAFE_API_KEY;
  }
  closers.push(() => running.stop());
  assert.equal(running.xerj, true);
  assert.deepEqual(running.notices, []);

  const dataDir = join(home, 'xerj-data', projectSlug(root));
  const started = JSON.parse(readFileSync(join(dataDir, 'started.json'), 'utf8'));
  assert.deepEqual(started.args, ['--insecure', '--port', String(config.ports.xerj), '--data-dir', dataDir]);
  assert.equal(started.typesafe, null, 'the reranking key is kept away from xerj');
  const devPid = Number(readFileSync(join(root, 'dev.pid'), 'utf8'));
  assert.ok(alive(devPid) && alive(started.pid));

  // The preview comes through the proxy with the overlay, and `tandem open` knows the address.
  assert.match(await (await fetch(running.url + '/')).text(), /overlay\.js[\s\S]*Stay by the lake/);
  const info = new ProjectState(root).readDaemonInfo()!;
  assert.equal(info.editorUrl, running.editorUrl);

  // Edits are mirrored into xerj memory, in the project's own namespace.
  const h1 = el({ selector: 'h1', tag: 'h1', classes: ['hero-title'], text: 'Stay by the lake' });
  await post(running.url, '/edits', { target: h1, change: { property: 'padding-top', from: '16px', to: '24px' } });
  const memory = new XerjMemory(`http://127.0.0.1:${config.ports.xerj}`, `tandem-${projectSlug(root)}`);
  await new Promise((r) => setTimeout(r, 300));
  const listed = await memory.list();
  assert.deepEqual(listed.entries.map((e: any) => e.id).sort(), ['edit_0001', 'req_0001']);
  assert.match(listed.entries.find((e: any) => e.id === 'edit_0001').text, /changed padding-top from "16px" to "24px"/);

  await running.stop();
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(alive(devPid), false, 'dev server stopped');
  assert.equal(alive(started.pid), false, 'xerj stopped');
  assert.ok(existsSync(join(dataDir, 'stopped')), 'xerj was asked to stop, not killed');
  await assert.rejects(fetch(running.url + '/'), 'proxy stopped');
  assert.equal(new ProjectState(root).readDaemonInfo(), null);
});

test('when xerj cannot start, tandem dev keeps working from files and says so', async () => {
  const root = copyExample('static-html');
  await init({ root, cliPath, home: tempDir(), register: false });
  process.env.TANDEM_XERJ_BIN = join(tempDir(), 'missing-binary');
  let running;
  try {
    running = await runDaemon({ root, proxyPort: 0 });
  } finally {
    delete process.env.TANDEM_XERJ_BIN;
  }
  closers.push(() => running.stop());
  assert.equal(running.xerj, false);
  assert.match(running.notices[0], /xerj is not running/);
  assert.match(await (await fetch(running.url + '/')).text(), /Stay by the lake/);
  await running.stop();
});

test('the xerj download is pinned per platform and refused when the checksum differs', () => {
  assert.deepEqual(Object.keys(XERJ_ASSETS).sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']);
  for (const a of Object.values(XERJ_ASSETS)) assert.match(a.sha256, /^[0-9a-f]{64}$/);
  assert.equal(assetFor('linux', 'x64')!.url, 'https://github.com/xerj-org/xerj/releases/download/v1.0.0-rc.105/xerj-1.0.0-rc.105-x86_64-unknown-linux-musl.tar.gz');
  assert.equal(assetFor('win32', 'x64')!.name.endsWith('.zip'), true);
  assert.equal(assetFor('sunos', 'x64'), null);
  const data = new TextEncoder().encode('archive');
  verifyArchive(data, sha256(data));
  assert.throws(() => verifyArchive(data, XERJ_ASSETS['linux-x64'].sha256), /does not match its pinned checksum/);
  assert.equal(buildCommand({ command: 'npm run dev', devTool: 'vite', packageManager: 'npm', port: null }, 5000), 'npm run dev -- --port 5000 --strictPort');
  assert.equal(buildCommand({ command: 'pnpm run dev', devTool: 'next', packageManager: 'pnpm', port: null }, 5000), 'pnpm run dev -p 5000');
  assert.equal(buildCommand({ command: 'npm run dev', devTool: 'unknown', packageManager: 'npm', port: null }, 5000), 'npm run dev');
});

// ---------- Phase 2: dictionary, and tandem check ----------

test('every setting comes from the dictionary with a friendly label, technical term, tooltip and docs link', async () => {
  const entries = loadDictionary();
  assert.deepEqual(validateEntries(entries), []);
  const groups = new Set(entries.map((e) => e.group));
  for (const g of ['Spacing', 'Size', 'Typography', 'Color', 'Border', 'Layout']) assert.ok(groups.has(g), g);
  const padding = entries.find((e) => e.id === 'padding')!;
  assert.equal(padding.friendly, 'Inner spacing');
  assert.equal(padding.technical, 'padding');
  assert.equal(padding.docs, 'https://developer.mozilla.org/en-US/docs/Web/CSS/padding');
  // Search finds a setting by either name.
  assert.deepEqual(searchDictionary(entries, 'inner sp').map((e) => e.id), ['padding']);
  assert.deepEqual(searchDictionary(entries, 'PADDING').map((e) => e.id), ['padding']);
  assert.ok(searchDictionary(entries, 'justify-content').some((e) => e.friendly === 'Distribute'));

  const result = await check({ links: false });
  assert.deepEqual(result.problems, []);
});

test('tandem check fails on a setting without a tooltip or docs link, and on a docs link that does not resolve', async () => {
  assert.deepEqual(validateEntry({ id: 'x', friendly: 'Glow', technical: 'glow', group: 'Look', control: 'slider' }), [
    'no tooltip summary (what it changes)',
    'no tooltip explanation',
    'no docs link',
  ]);
  assert.match(validateEntry({ id: 'x', friendly: 'A very long friendly label', technical: 't', group: 'g', control: 'text', summary: 'S.', explain: 'E', docs: 'https://e.test' })[0], /longer than three words/);
  assert.match(validateEntry({ id: 'x', friendly: 'Glow', technical: 't', group: 'g', control: 'text', summary: 'A — B.', explain: 'E', docs: 'https://e.test' })[0], /dash/);

  const root = copyExample('threejs-scene');
  mkdirSync(join(root, '.tandem/editors'), { recursive: true });
  mkdirSync(join(root, '.tandem/adapters'), { recursive: true });
  writeFileSync(join(root, '.tandem/editors/cube.yaml'), `id: cube\ntitle: Cube\nmatch: { tag: canvas }\nsettings:\n  - id: speed\n    friendly: Spin speed\n    technical: rotation\n    group: Motion\n    control: slider\n    summary: How fast it turns.\n    binding: { file: src/scene.js, const: NOPE }\n`);
  mkdirSync(join(root, '.tandem/adapters/bad'), { recursive: true });
  writeFileSync(join(root, '.tandem/adapters/bad/index.mjs'), 'export default { name: "bad" };');
  const dead = 'https://developer.mozilla.org/en-US/docs/Web/CSS/gap';
  const fetcher = (async (url: string) => new Response(null, { status: url === dead ? 404 : 200 })) as typeof fetch;
  const result = await check({ root, fetcher });
  const text = result.problems.map((p) => `${p.where}: ${p.problem}`);
  assert.ok(text.includes('.tandem/editors/cube.yaml: speed: no tooltip explanation'));
  assert.ok(text.includes('.tandem/editors/cube.yaml: speed: no docs link'));
  assert.ok(text.some((t) => /speed: binding does not resolve: No constant named NOPE/.test(t)));
  assert.ok(text.some((t) => /adapters\/bad\/index\.mjs does not export an adapter/.test(t)));
  assert.ok(text.includes(`dictionary: gap: docs link does not resolve: ${dead}`));
  assert.equal(result.problems.length, 5);

  const server = http.createServer((req, res) => res.writeHead(req.url === '/ok' ? 200 : 404).end());
  const port = await listen(server);
  closers.push(() => server.close());
  assert.equal(await linkResolves(`http://127.0.0.1:${port}/ok`), true);
  assert.equal(await linkResolves(`http://127.0.0.1:${port}/gone`), false);
});
