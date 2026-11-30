import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { after, test } from 'node:test';
import { Extension, EXTENSION_TOOLS, loginShellPath, setupPromptText } from '../packages/extension/src/server.ts';
import { ProjectState } from '../packages/daemon/src/state.ts';
import { cleanup, copyExample, repoRoot, tempDir } from './helpers.ts';

const extensions: Extension[] = [];
after(async () => {
  for (const e of extensions) await e.stopAll();
  cleanup();
});

function extension(opts: ConstructorParameters<typeof Extension>[0] = {}) {
  const opened: string[] = [];
  const e = new Extension({ xerj: false, proxyPort: 0, openBrowser: (url) => opened.push(url), ...opts });
  extensions.push(e);
  return { e, opened };
}

const addressIn = (text: string) => /Editor address: (\S+)/.exec(text)?.[1];

test('the extension manifest lists exactly the tools the server offers', () => {
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'packages/extension/manifest.json'), 'utf8'));
  assert.deepEqual(manifest.tools.map((t: { name: string }) => t.name), EXTENSION_TOOLS.map((t) => t.name));
  assert.equal(manifest.server.type, 'node');
  assert.ok(manifest.server.mcp_config.args[0].endsWith(manifest.server.entry_point));
  assert.equal(manifest.user_config.project.required, false);
  for (const t of EXTENSION_TOOLS) assert.ok('project' in t.inputSchema.properties, t.name);
});

test('tandem_open sets up a new project, starts Tandem and returns an editor address that works', async () => {
  const root = copyExample('static-html');
  const { e, opened } = extension();
  const out = await e.call('tandem_open', { project: root });
  assert.ok(!out.isError, out.text);
  assert.match(out.text, /was set up now/);
  assert.ok(existsSync(join(root, '.tandem/config.json')));
  assert.ok(existsSync(join(root, 'AGENTS.md')));
  assert.ok(!existsSync(join(root, '.mcp.json')), 'no agent settings are written, the extension is the connection');
  const url = addressIn(out.text)!;
  assert.match(url, /^http:\/\/localhost:\d+\/__tandem\/$/);
  assert.match(out.text, /built-in Browser pane/);
  assert.match(out.text, /Claude_Browser__preview_start/);
  assert.match(out.text, /Do not open the user's own browser/);
  assert.deepEqual(opened, [], 'the default browser is not opened unless asked');
  assert.equal(new ProjectState(root).agentConnected(), true, 'the editor shows the agent as connected as soon as it is open');

  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /scope-theme/);

  // The other tools follow the project that was opened, with no project argument.
  const status = JSON.parse((await e.call('tandem_status', {})).text);
  assert.equal(status.root, root);
  assert.equal(status.daemonRunning, true);
  assert.equal(status.editorUrl, url);

  const again = await e.call('tandem_open', { show: 'browser' });
  assert.match(again.text, /already running/);
  assert.equal(addressIn(again.text), url);
  assert.deepEqual(opened, [url]);

  const stopped = await e.call('tandem_stop', {});
  assert.match(stopped.text, /Stopped/);
  await assert.rejects(fetch(url));
  assert.equal(new ProjectState(root).readDaemonInfo(), null);
});

test('two projects run side by side, each on its own address', async () => {
  const a = copyExample('static-html');
  const b = copyExample('static-html');
  const { e } = extension({ proxyPort: undefined });
  const first = addressIn((await e.call('tandem_open', { project: a })).text)!;
  const second = addressIn((await e.call('tandem_open', { project: b })).text)!;
  assert.notEqual(first, second);
  assert.equal((await fetch(first)).status, 200);
  assert.equal((await fetch(second)).status, 200);
  assert.equal(JSON.parse((await e.call('tandem_status', { project: a })).text).editorUrl, first);
});

test('without a project the tools say what to ask the user, and a bad folder is refused', async () => {
  const { e } = extension();
  const none = await e.call('tandem_list_requests', {});
  assert.equal(none.isError, true);
  assert.match(none.text, /Ask the user which folder/);
  const missing = await e.call('tandem_open', { project: join(tempDir(), 'nope') });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /is not a folder/);
  const fresh = await e.call('tandem_get_selection', { project: tempDir() });
  assert.match(fresh.text, /Call tandem_open first/);
});

test('the default folder from the extension settings is used, and an unset setting is ignored', async () => {
  const root = copyExample('static-html');
  const { e } = extension({ defaultProject: root });
  const out = await e.call('tandem_open', {});
  assert.ok(!out.isError, out.text);
  assert.ok(existsSync(join(root, '.tandem/config.json')));
  for (const unset of ['', '  ', '${user_config.project}']) {
    const { e: blank } = extension({ defaultProject: unset });
    assert.match((await blank.call('tandem_status', {})).text, /Ask the user which folder/);
  }
});

test('the server speaks MCP over stdio and finishes answers before it ends', async () => {
  const root = copyExample('static-html');
  const { e } = extension();
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', (d) => (text += d));
  const done = e.serve(input, output);
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'tandem_open', arguments: { project: root } } }) + '\n');
  input.end();
  await done;
  await new Promise((r) => setTimeout(r, 20));
  const replies = text.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(replies.map((r) => r.id).sort(), [1, 2, 3]);
  const byId = (id: number) => replies.find((r) => r.id === id).result;
  assert.equal(byId(1).serverInfo.name, 'tandem');
  assert.equal(byId(2).tools.length, 9);
  assert.match(byId(3).content[0].text, /Editor address: http/);
});

test('the PATH of the user\'s shell is read, so a dev command finds npm when the app was started from the Dock', () => {
  assert.equal(loginShellPath({ SHELL: '/bin/sh' }, 'win32'), null);
  assert.equal(loginShellPath({ SHELL: '/no/such/shell' }, 'linux'), null);
  const path = loginShellPath({ ...process.env, SHELL: '/bin/sh' }, 'linux');
  assert.ok(path === null || path.includes('/'), String(path));
});

test('tandem_setup says what will happen and writes nothing, and the first open comes with the tour', async () => {
  const root = copyExample('react-tailwind');
  const { e } = extension();
  const report = await e.call('tandem_setup', { project: root });
  assert.ok(!report.isError, report.text);
  assert.match(report.text, /Framework: react\. Styling: tailwind/);
  assert.match(report.text, /Adapter: react-tailwind/);
  assert.match(report.text, /will run "npm run dev"/);
  assert.match(report.text, /\.tandem\/ +Tandem's settings/);
  assert.match(report.text, /No source file is changed by setup/);
  assert.match(report.text, /NEXT STEP: .* call tandem_open/);
  assert.ok(!existsSync(join(root, '.tandem')), 'setup only looks');
  assert.ok(!existsSync(join(root, 'AGENTS.md')));

  const plain = copyExample('static-html');
  const first = await e.call('tandem_open', { project: plain });
  assert.match(first.text, /first time this project is open in Tandem/);
  assert.match(first.text, /"This element" .* "Whole site"/);
  const second = await e.call('tandem_open', { project: plain });
  assert.doesNotMatch(second.text, /first time/);
  assert.match((await e.call('tandem_setup', { project: plain })).text, /already set up for Tandem[\s\S]*running for this project already/);

  const foreign = tempDir();
  mkdirSync(join(foreign, '.tandem'));
  writeFileSync(join(foreign, '.tandem/other.txt'), 'x');
  assert.match((await e.call('tandem_setup', { project: foreign })).text, /Tandem did not create/);
});

test('the extension offers a "set up Tandem" prompt that matches its manifest', async () => {
  const { e } = extension();
  const list = await e.handle({ jsonrpc: '2.0', id: 1, method: 'prompts/list' });
  assert.deepEqual(list.result.prompts.map((p: { name: string }) => p.name), ['set_up_tandem']);
  const got = await e.handle({ jsonrpc: '2.0', id: 2, method: 'prompts/get', params: { name: 'set_up_tandem', arguments: { folder: '/tmp/site' } } });
  const text = got.result.messages[0].content.text;
  assert.match(text, /My project is in this folder: \/tmp\/site/);
  assert.match(text, /tandem_setup[\s\S]*tandem_open[\s\S]*Browser pane[\s\S]*tour/);
  assert.match(setupPromptText(), /Ask me which folder/);
  assert.ok((await e.handle({ jsonrpc: '2.0', id: 3, method: 'prompts/get', params: { name: 'nope' } })).error);
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'packages/extension/manifest.json'), 'utf8'));
  assert.deepEqual(manifest.prompts.map((p: { name: string }) => p.name), ['set_up_tandem']);
  assert.match(manifest.prompts[0].text, /\$\{arguments\.folder\}/);
});
