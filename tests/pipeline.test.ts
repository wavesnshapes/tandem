import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { reactTailwind } from '../adapters/react-tailwind/src/index.ts';
import { callTool, handleMessage } from '../packages/daemon/src/mcp.ts';
import { Pipeline } from '../packages/daemon/src/pipeline.ts';
import { ProjectState } from '../packages/daemon/src/state.ts';
import { cleanup, copyExample, el } from './helpers.ts';

after(cleanup);

const heroPath = 'src/components/Hero.jsx';
const h1 = el({
  selector: 'main > section:nth-of-type(1) > h1',
  tag: 'h1',
  classes: ['pt-4', 'text-5xl', 'font-bold', 'text-slate-900'],
  text: 'Stay by the lake',
  html: '<h1 class="pt-4 text-5xl font-bold text-slate-900">Stay by the lake</h1>',
});
const staticH1 = el({
  selector: 'main > section > h1',
  tag: 'h1',
  classes: ['hero-title'],
  text: 'Stay by the lake',
  html: '<h1 class="hero-title">Stay by the lake</h1>',
});

function reactProject() {
  const root = copyExample('react-tailwind');
  const state = new ProjectState(root);
  const read = () => readFileSync(join(root, heroPath), 'utf8');
  return { root, state, pipeline: new Pipeline(state, reactTailwind), read, original: read() };
}

/** The element as the page shows it after earlier edits changed its classes. */
function h1With(classes: string[]) {
  return { ...h1, classes };
}

test('an edit the adapter can apply is written to the source and logged in the documented format', async () => {
  const p = reactProject();
  const result = await p.pipeline.commit({ target: h1, change: { property: 'padding-top', from: '16px', to: '24px' } });
  assert.equal(result.path, 'applied');
  assert.equal(result.written, 'pt-6');
  assert.equal(p.read(), p.original.replace('pt-4', 'pt-6'));

  const [entry] = p.state.readEdits();
  assert.match(entry.id, /^edit_\d{4}$/);
  assert.match(entry.group, /^g_\d{4}$/);
  assert.ok(!Number.isNaN(Date.parse(entry.time)));
  assert.equal(entry.actor, 'user');
  assert.equal(entry.target.selector, h1.selector);
  assert.deepEqual(entry.target.source, { file: heroPath, line: 4, column: 7, confidence: 'exact' });
  assert.deepEqual(entry.change, { property: 'padding-top', from: '16px', to: '24px' });
  assert.equal(entry.appliedBy, 'adapter:react-tailwind');
  assert.equal(entry.patch!.file, heroPath);
  assert.equal(entry.patch!.before, 'pt-4');
  assert.equal(entry.patch!.after, 'pt-6');
  assert.equal(p.original.slice(...entry.patch!.range), 'pt-4');
  assert.equal(entry.status, 'applied');
  assert.equal(p.state.readRequests().length, 0);
});

test('with no adapter, an edit becomes an exact change request the agent can read, apply and mark done', async () => {
  const root = copyExample('static-html');
  const state = new ProjectState(root);
  const pipeline = new Pipeline(state, null);
  const result = await pipeline.commit({ target: staticH1, change: { property: 'padding-top', from: '16px', to: '24px' } });
  assert.equal(result.path, 'sent');
  assert.equal(result.agentConnected, false);
  assert.equal(readFileSync(join(root, 'style.css'), 'utf8').includes('padding-top: 16px'), true);

  // The agent's side, through the MCP tools.
  const listed = JSON.parse(callTool(state, 'tandem_list_requests', {}).text);
  assert.equal(listed.length, 1);
  const req = listed[0];
  assert.equal(req.type, 'edit');
  assert.equal(req.status, 'pending');
  assert.equal(req.target.selector, staticH1.selector);
  assert.equal(req.target.html, staticH1.html);
  assert.deepEqual(req.change, { property: 'padding-top', from: '16px', to: '24px' });
  assert.equal(state.readEdits()[0].status, 'pending');
  assert.equal(state.agentConnected(), true);

  assert.equal(JSON.parse(callTool(state, 'tandem_claim_request', { id: req.id }).text).status, 'claimed');
  assert.equal(callTool(state, 'tandem_claim_request', { id: req.id }).isError, true);
  const css = join(root, 'style.css');
  writeFileSync(css, readFileSync(css, 'utf8').replace('padding-top: 16px', 'padding-top: 24px'));
  const done = JSON.parse(callTool(state, 'tandem_complete_request', { id: req.id, status: 'done', result: 'style.css line 20' }).text);
  assert.equal(done.status, 'done');

  const [entry] = state.readEdits();
  assert.equal(entry.status, 'applied');
  assert.equal(entry.appliedBy, 'agent');
  assert.equal(JSON.parse(callTool(state, 'tandem_list_requests', {}).text).length, 0);

  // Undo of an agent-applied edit goes back to the agent as the reverse change.
  const undo = pipeline.undo();
  assert.equal(undo.ok, true);
  const reverse = state.readRequests().at(-1)!;
  assert.deepEqual(reverse.change, { property: 'padding-top', from: '24px', to: '16px' });
  assert.equal(reverse.status, 'pending');
});

test('an edit the adapter cannot apply safely falls back to a change request with the reason', async () => {
  const p = reactProject();
  const result = await p.pipeline.commit({ target: h1, change: { property: 'overflow', from: 'visible', to: 'hidden' } });
  assert.equal(result.path, 'sent');
  assert.match(result.reason!, /no certain class/);
  assert.equal(p.read(), p.original);
  const [req] = p.state.readRequests();
  assert.equal(req.target.source!.file, heroPath);
  assert.equal(req.target.source!.confidence, 'exact');
  assert.match(req.note, /no certain class/);
});

test('undo and redo work, a drag is one step, and history survives a restart', async () => {
  const p = reactProject();
  const t0 = Date.parse('2026-11-29T08:40:00Z');
  // One drag: three rapid commits on the same control.
  await p.pipeline.commit({ target: h1, change: { property: 'padding-top', from: '16px', to: '20px' }, now: new Date(t0) });
  await p.pipeline.commit({ target: h1With(['pt-5', 'text-5xl', 'font-bold', 'text-slate-900']), change: { property: 'padding-top', from: '20px', to: '24px' }, now: new Date(t0 + 200) });
  await p.pipeline.commit({ target: h1With(['pt-6', 'text-5xl', 'font-bold', 'text-slate-900']), change: { property: 'padding-top', from: '24px', to: '32px' }, now: new Date(t0 + 400) });
  // A separate, later edit.
  await p.pipeline.commit({ target: h1With(['pt-8', 'text-5xl', 'font-bold', 'text-slate-900']), change: { property: 'font-weight', from: '700', to: '500' }, now: new Date(t0 + 5000) });
  const edited = p.original.replace('pt-4', 'pt-8').replace('font-bold', 'font-medium');
  assert.equal(p.read(), edited);
  const groups = p.state.readEdits().map((e) => e.group);
  assert.equal(new Set(groups.slice(0, 3)).size, 1);
  assert.notEqual(groups[3], groups[0]);

  // A new process: nothing is kept in memory.
  const restarted = new Pipeline(new ProjectState(p.root), reactTailwind);
  assert.equal(restarted.canUndo(), true);
  assert.equal(restarted.undo().ok, true);
  assert.equal(p.read(), p.original.replace('pt-4', 'pt-8'));
  const drag = restarted.undo();
  assert.equal(drag.ok, true);
  assert.equal(drag.entries.length, 3);
  assert.equal(p.read(), p.original);
  assert.equal(restarted.undo().ok, false);

  const again = new Pipeline(new ProjectState(p.root), reactTailwind);
  assert.equal(again.canRedo(), true);
  assert.equal(again.redo().ok, true);
  assert.equal(p.read(), p.original.replace('pt-4', 'pt-8'));
  assert.equal(again.redo().ok, true);
  assert.equal(p.read(), edited);
  assert.equal(again.redo().ok, false);

  // A new edit after an undo ends the redo history.
  again.undo();
  await again.commit({ target: h1With(['pt-8', 'text-5xl', 'font-bold', 'text-slate-900']), change: { property: 'text-align', from: 'start', to: 'center' } });
  assert.equal(again.canRedo(), false);
});

test('undo still finds its spot after the file changed somewhere else', async () => {
  const p = reactProject();
  await p.pipeline.commit({ target: h1, change: { property: 'padding-top', from: '16px', to: '24px' } });
  writeFileSync(join(p.root, heroPath), '// A comment added by the agent.\n' + p.read());
  assert.equal(p.pipeline.undo().ok, true);
  assert.equal(p.read(), '// A comment added by the agent.\n' + p.original);
});

test('undo is refused with a clear message when the code changed underneath', async () => {
  const p = reactProject();
  await p.pipeline.commit({ target: h1, change: { property: 'padding-top', from: '16px', to: '24px' } });
  const changed = p.read().replace('pt-6', 'pt-10');
  writeFileSync(join(p.root, heroPath), changed);
  const result = p.pipeline.undo();
  assert.equal(result.ok, false);
  assert.match(result.message, /Undo refused/);
  assert.match(result.message, /src\/components\/Hero\.jsx/);
  assert.match(result.message, /padding-top: 16px to 24px/);
  assert.match(result.message, /line 4 now reads: <h1 className="pt-10/);
  assert.equal(p.read(), changed, 'newer work is never overwritten');
  assert.equal(p.state.readEdits()[0].status, 'applied');
});

test('a pending edit can be cancelled, and undo cancels it too', async () => {
  const root = copyExample('static-html');
  const state = new ProjectState(root);
  const pipeline = new Pipeline(state, null);
  const a = await pipeline.commit({ target: staticH1, change: { property: 'color', from: 'rgb(31, 41, 55)', to: '#dc2626' } });
  assert.equal(pipeline.cancelRequest(a.entry.request!)!.status, 'cancelled');
  assert.equal(state.readEdits()[0].status, 'cancelled');
  assert.equal(callTool(state, 'tandem_complete_request', { id: a.entry.request, status: 'done' }).isError, true);

  const b = await pipeline.commit({ target: staticH1, change: { property: 'font-size', from: '48px', to: '56px' } });
  assert.equal(pipeline.undo().ok, true);
  assert.equal(state.readRequest(b.entry.request!)!.status, 'cancelled');
  assert.equal(pipeline.redo().ok, true);
  assert.equal(state.readEdits().at(-1)!.status, 'pending');
});

test('Tandem never touches git', async () => {
  const p = reactProject();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: p.root, encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'start');
  const before = git('rev-parse', 'HEAD') + git('stash', 'list') + git('branch', '--list');
  await p.pipeline.commit({ target: h1, change: { property: 'padding-top', from: '16px', to: '24px' } });
  p.pipeline.undo();
  p.pipeline.redo();
  assert.equal(git('rev-parse', 'HEAD') + git('stash', 'list') + git('branch', '--list'), before);
  // And the diff reads like a careful hand edit: one line, one class.
  const diff = git('diff', '--unified=0', '--', heroPath).split('\n').filter((l) => /^[+-][^+-]/.test(l));
  assert.equal(diff.length, 2);
  assert.match(diff[0], /pt-4/);
  assert.match(diff[1], /pt-6/);
});

test('a generated editor writes a bound constant directly', async () => {
  const root = copyExample('threejs-scene');
  const scene = join(root, 'src/scene.js');
  writeFileSync(scene, readFileSync(scene, 'utf8').replace("import * as THREE from 'three';\n", "import * as THREE from 'three';\n\nconst ROTATION_SPEED = 0.6;\nconst CUBE_COLOR = '#4f46e5';\n").replace('* 0.6;', '* ROTATION_SPEED;').replace("color: '#4f46e5'", 'color: CUBE_COLOR'));
  mkdirSync(join(root, '.tandem/editors'), { recursive: true });
  writeFileSync(
    join(root, '.tandem/editors/spinning-cube.yaml'),
    `id: spinning-cube
title: Spinning cube
match:
  selector: "#scene"
source: src/scene.js
settings:
  - id: rotation-speed
    friendly: Spin speed
    technical: rotation.y increment
    group: Motion
    control: slider
    min: 0
    max: 5
    step: 0.1
    summary: How fast the cube turns.
    explain: >
      The cube's rotation around its vertical axis grows by this many radians each second.
      It is not the camera moving. The camera stays still.
    docs: https://threejs.org/docs/#api/en/core/Object3D.rotation
    binding: { file: src/scene.js, const: ROTATION_SPEED }
  - id: cube-color
    friendly: Cube color
    technical: material.color
    group: Look
    control: color
    summary: The base color of the cube's surface.
    explain: >
      This is the color before lighting. Lights and shadows make parts of the cube look
      brighter or darker than the color you pick.
    docs: https://threejs.org/docs/#api/en/materials/MeshStandardMaterial.color
    binding: { file: src/scene.js, const: CUBE_COLOR }
`,
  );
  const before = readFileSync(scene, 'utf8');
  const state = new ProjectState(root);
  const pipeline = new Pipeline(state, null);
  const canvas = el({ selector: '#scene', tag: 'canvas', id: 'scene' });
  const a = await pipeline.commit({ target: canvas, change: { property: 'param:spinning-cube:rotation-speed', from: '0.6', to: '1.5' } });
  assert.equal(a.path, 'applied');
  assert.equal(a.entry.appliedBy, 'editor:spinning-cube');
  const b = await pipeline.commit({ target: canvas, change: { property: 'param:spinning-cube:cube-color', from: '#4f46e5', to: '#dc2626' } });
  assert.equal(b.path, 'applied');
  assert.equal(readFileSync(scene, 'utf8'), before.replace('= 0.6;', '= 1.5;').replace("= '#4f46e5';", "= '#dc2626';"));
  const bad = await pipeline.commit({ target: canvas, change: { property: 'param:spinning-cube:rotation-speed', from: '1.5', to: 'fast' } });
  assert.equal(bad.path, 'sent');
  pipeline.undo();
  pipeline.undo();
  pipeline.undo();
  assert.equal(readFileSync(scene, 'utf8'), before);
});

test('the MCP server speaks JSON-RPC and exposes the selection, edits and requests', async () => {
  const root = copyExample('static-html');
  const state = new ProjectState(root);
  const init = handleMessage(state, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {} } });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.serverInfo.name, 'tandem');
  assert.equal(handleMessage(state, { jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const tools = handleMessage(state, { jsonrpc: '2.0', id: 2, method: 'tools/list' }).result.tools.map((t: any) => t.name);
  assert.deepEqual(tools, ['tandem_get_selection', 'tandem_list_edits', 'tandem_list_requests', 'tandem_claim_request', 'tandem_complete_request', 'tandem_status']);

  let sel = handleMessage(state, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'tandem_get_selection', arguments: {} } });
  assert.match(sel.result.content[0].text, /Nothing is selected/);
  state.writeSelection({ time: new Date().toISOString(), url: '/', element: staticH1, source: null });
  sel = handleMessage(state, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'tandem_get_selection', arguments: {} } });
  assert.equal(JSON.parse(sel.result.content[0].text).element.selector, staticH1.selector);
  assert.equal(handleMessage(state, { jsonrpc: '2.0', id: 5, method: 'nope' }).error.code, -32601);
});
