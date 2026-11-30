import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Adapter } from '../packages/adapter-kit/src/index.ts';
import { runAdapterCases } from '../packages/daemon/src/adapter-cases.ts';
import { listProjectAdapters, loadProjectAdapters, pickAdapterDetailed } from '../packages/daemon/src/adapters.ts';
import { patchProblem, withTimeout } from '../packages/daemon/src/guard.ts';
import { Pipeline } from '../packages/daemon/src/pipeline.ts';
import { ProjectState } from '../packages/daemon/src/state.ts';
import { adapterHash, isTrusted, trialRemaining, trustAdapter, TRIAL_WRITES } from '../packages/daemon/src/trust.ts';
import { check } from '../packages/cli/src/check.ts';
import { cleanup, copyExample, el, repoRoot, tempDir } from './helpers.ts';

after(cleanup);

const reference = join(repoRoot, 'skills/tandem-build-adapter/reference');
const h1 = el({ selector: 'main > section:nth-of-type(1) > h1', tag: 'h1', classes: ['hero-title'], text: 'Stay by the lake', html: '<h1 class="hero-title">Stay by the lake</h1>' });
const text = (to: string) => ({ property: 'text', from: 'Stay by the lake', to });

/** A static project with the reference adapter saved in it as "template-text". */
function projectWithAdapter(edit?: (dir: string) => void) {
  const root = copyExample('static-html');
  const dir = join(root, '.tandem/adapters/template-text');
  mkdirSync(dir, { recursive: true });
  cpSync(reference, dir, { recursive: true });
  edit?.(dir);
  const read = () => readFileSync(join(root, 'index.html'), 'utf8');
  return { root, dir, read, original: read() };
}

async function pipelineFor(root: string) {
  const picked = await pickAdapterDetailed(root);
  const state = new ProjectState(root);
  return { picked, state, pipeline: new Pipeline(state, picked.adapter, picked.local) };
}

/** An adapter that returns whatever patch a test hands it. */
function fake(patch: () => any, extra: Partial<Adapter> = {}): Adapter {
  return {
    name: 'fake',
    detect: async () => 'high',
    locate: async () => ({ file: 'index.html', line: 1, column: 1, confidence: 'exact' }),
    canApply: async () => true,
    apply: async () => patch(),
    ...extra,
  };
}

test('the reference adapter in the skill passes its own cases', async () => {
  const adapter = (await import(join(reference, 'index.mjs'))).default;
  assert.deepEqual(await runAdapterCases(adapter, reference), { problems: [], ran: 6 });
});

test('a patch outside the limits is never written, and the change goes to the agent with the reason', async () => {
  const root = copyExample('static-html');
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  writeFileSync(join(root, '.env'), 'KEY=1\n');
  writeFileSync(join(root, 'package.json'), '{}\n');
  const at = html.indexOf('Stay by the lake');
  const bad: Record<string, [any, RegExp]> = {
    'the whole file': [{ file: 'index.html', before: html, after: '<p>gone</p>', range: [0, html.length] }, /at most 600/],
    'a file outside the project': [{ file: '../x.html', before: '', after: 'x', range: [0, 0] }, /outside the project/],
    'a secrets file': [{ file: '.env', before: 'KEY=1', after: 'KEY=2', range: [0, 5] }, /not a markup, style or script file/],
    'package.json': [{ file: 'package.json', before: '{}', after: '{"a":1}', range: [0, 2] }, /not a markup, style or script file/],
    'node_modules': [{ file: 'node_modules/x/index.js', before: '', after: 'x', range: [0, 0] }, /inside node_modules/],
    'a wrong position': [{ file: 'index.html', before: 'Stay by the lake', after: 'Hi', range: [0, 16] }, /does not match/],
    'a range that does not fit': [{ file: 'index.html', before: 'Stay', after: 'Hi', range: [at, at + 9] }, /does not fit/],
    'many lines': [{ file: 'index.html', before: '', after: 'a\nb\nc\nd', range: [at, at] }, /more than 3 lines/],
    'not a patch': [null, /not a patch/],
  };
  for (const [name, [patch, why]] of Object.entries(bad)) {
    const state = new ProjectState(root);
    const result = await new Pipeline(state, fake(() => patch)).commit({ target: h1, change: { property: 'padding-top', from: '16px', to: '24px' } });
    assert.equal(result.path, 'sent', name);
    assert.match(result.reason ?? '', why, name);
  }
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), html);
  assert.equal(readFileSync(join(root, '.env'), 'utf8'), 'KEY=1\n');

  const good = { file: 'index.html', before: 'Stay by the lake', after: 'Hi', range: [at, at + 16] };
  assert.equal(patchProblem(new ProjectState(root), good as any, 'text'), null);
});

test('an adapter that never answers is cut off, and the edit still lands as a request', async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 'The adapter', 30), /did not answer/);
  assert.equal(await withTimeout(Promise.resolve(7), 'x', 30), 7);
  const root = copyExample('static-html');
  const hang = fake(() => null, { locate: () => new Promise(() => {}) });
  const started = Date.now();
  const pipeline = new Pipeline(new ProjectState(root), hang);
  const result = await pipeline.commit({ target: h1, change: text('Hi') });
  assert.equal(result.path, 'sent');
  assert.match(result.reason ?? '', /did not answer within 5 seconds/);
  assert.ok(Date.now() - started < 9000);
});

test('an adapter in the project does not run until the user turns it on, and is asked again when it changes', async () => {
  const p = projectWithAdapter((dir) => writeFileSync(join(dir, 'index.mjs'), `globalThis.__ran = true;\n` + readFileSync(join(dir, 'index.mjs'), 'utf8')));
  let picked = await pickAdapterDetailed(p.root);
  assert.equal(picked.adapter, null);
  assert.deepEqual(picked.waiting, [{ id: 'template-text', changed: false }]);
  assert.equal((globalThis as any).__ran, undefined, 'its code was not run');

  const [found] = listProjectAdapters(p.root).found;
  trustAdapter(p.root, found.id, found.hash);
  picked = await pickAdapterDetailed(p.root);
  assert.equal(picked.adapter?.name, 'template-text');
  assert.equal(picked.local?.id, 'template-text');
  assert.deepEqual(picked.waiting, []);
  assert.equal((globalThis as any).__ran, true);

  // Any change to its files, code or cases, turns it off again.
  writeFileSync(join(p.dir, 'index.mjs'), readFileSync(join(p.dir, 'index.mjs'), 'utf8') + '\n// changed\n');
  assert.notEqual(adapterHash(p.dir), found.hash);
  picked = await pickAdapterDetailed(p.root);
  assert.equal(picked.adapter, null);
  assert.deepEqual(picked.waiting, [{ id: 'template-text', changed: true }]);

  // Approval is per project: the same adapter in another folder is not turned on.
  const other = projectWithAdapter();
  assert.equal(isTrusted(other.root, 'template-text', adapterHash(other.dir)), false);
});

test('an adapter with no cases, too few cases or a failing case stays off, and tandem check says why', async () => {
  const none = projectWithAdapter((dir) => writeFileSync(join(dir, 'cases.json'), '[]'));
  let loaded = await loadProjectAdapters(none.root);
  assert.equal(loaded.adapters.length, 0);
  assert.ok(loaded.problems.some((p) => /needs at least 2 cases that apply/.test(p)));
  assert.ok(loaded.problems.some((p) => /needs at least 2 cases that must be refused/.test(p)));

  // Break the adapter: it now also "handles" the element that appears twice.
  const broken = projectWithAdapter((dir) => {
    const file = join(dir, 'index.mjs');
    writeFileSync(file, readFileSync(file, 'utf8').replace("confidence: hits.length === 1 ? 'exact' : 'guess'", "confidence: 'exact'"));
  });
  loaded = await loadProjectAdapters(broken.root);
  assert.equal(loaded.adapters.length, 0);
  assert.ok(loaded.problems.some((p) => /"the same tag and text in two places is refused" must be refused, but the adapter wrote "Details"/.test(p)), loaded.problems.join('\n'));
  const result = await check({ root: broken.root, links: false });
  assert.ok(result.problems.some((p) => p.where === '.tandem/adapters' && /must be refused/.test(p.problem)));

  // Even turned on, it is not used.
  trustAdapter(broken.root, 'template-text', adapterHash(broken.dir));
  const picked = await pickAdapterDetailed(broken.root);
  assert.equal(picked.adapter, null);
  assert.ok(picked.problems.length > 0);

  const missing = projectWithAdapter((dir) => writeFileSync(join(dir, 'cases.json'), 'not json'));
  assert.ok((await loadProjectAdapters(missing.root)).problems.some((p) => /not valid JSON/.test(p)));
  assert.equal((await check({ root: projectWithAdapter().root, links: false })).problems.length, 0);
});

test('a new adapter starts in a trial: its writes are shown first and nothing is written until the user says so', async () => {
  const p = projectWithAdapter();
  trustAdapter(p.root, 'template-text', adapterHash(p.dir));
  const { pipeline, state } = await pipelineFor(p.root);
  assert.equal(pipeline.trialRemaining(), TRIAL_WRITES);

  const proposed = await pipeline.commit({ target: h1, change: text('Stay by the sea') });
  assert.equal(proposed.path, 'review');
  assert.equal(proposed.trialRemaining, TRIAL_WRITES);
  assert.equal(p.read(), p.original, 'nothing was written');
  const proposal = proposed.entry.proposal!;
  assert.equal(proposal.patch.file, 'index.html');
  assert.equal(proposal.lineBefore.trim(), '<h1 class="hero-title">Stay by the lake</h1>');
  assert.equal(proposal.lineAfter.trim(), '<h1 class="hero-title">Stay by the sea</h1>');
  assert.equal(state.readRequests().length, 0);
  assert.equal(pipeline.canUndo(), false);

  const written = pipeline.resolveProposal(proposed.entry.id, true)!;
  assert.equal(written.path, 'applied');
  assert.equal(p.read(), p.original.replace('Stay by the lake', 'Stay by the sea'));
  assert.equal(pipeline.resolveProposal(proposed.entry.id, true), null, 'it cannot be answered twice');

  // The page confirmed it, so the trial moves on.
  assert.equal(pipeline.verify(written.entry.id, true)!.path, 'applied');
  assert.equal(trialRemaining(p.root, 'template-text'), TRIAL_WRITES - 1);
  assert.equal(pipeline.verify(written.entry.id, true), null, 'a write is judged once');

  // Declining sends the change to the agent and writes nothing.
  const seaH1 = { ...h1, text: 'Stay by the sea', html: '<h1 class="hero-title">Stay by the sea</h1>' };
  const second = await pipeline.commit({ target: seaH1, change: { property: 'text', from: 'Stay by the sea', to: 'Stay on the pier' } });
  assert.equal(second.path, 'review');
  const declined = pipeline.resolveProposal(second.entry.id, false)!;
  assert.equal(declined.path, 'sent');
  assert.equal(state.readRequests().length, 1);
  assert.match(p.read(), /Stay by the sea/);

  // A proposal the user walks away from is dropped by the next edit.
  const third = await pipeline.commit({ target: seaH1, change: { property: 'text', from: 'Stay by the sea', to: 'One' } });
  const fourth = await pipeline.commit({ target: seaH1, change: { property: 'text', from: 'Stay by the sea', to: 'Two' } });
  assert.equal(state.readEdits().find((e) => e.id === third.entry.id)!.status, 'cancelled');
  assert.equal(fourth.path, 'review');
});

test('after the trial the adapter writes directly, and a write the page does not show is taken back and restarts the trial', async () => {
  const p = projectWithAdapter();
  trustAdapter(p.root, 'template-text', adapterHash(p.dir));
  const { pipeline, state } = await pipelineFor(p.root);
  let current = 'Stay by the lake';
  const edit = (to: string) => {
    const target = { ...h1, text: current, html: `<h1 class="hero-title">${current}</h1>` };
    const change = { property: 'text', from: current, to };
    current = to;
    return { target, change };
  };
  for (let i = 0; i < TRIAL_WRITES; i++) {
    const proposed = await pipeline.commit(edit(`Title ${i}`));
    assert.equal(proposed.path, 'review', `write ${i + 1} asks first`);
    pipeline.verify(pipeline.resolveProposal(proposed.entry.id, true)!.entry.id, true);
  }
  assert.equal(pipeline.trialRemaining(), 0);

  const direct = await pipeline.commit(edit('Direct now'));
  assert.equal(direct.path, 'applied');
  assert.match(p.read(), /Direct now/);
  const before = p.read().replace('Direct now', `Title ${TRIAL_WRITES - 1}`);

  // The editor reports that the selected element does not show the new text.
  const verdict = pipeline.verify(direct.entry.id, false, 'Title 4')!;
  assert.equal(verdict.path, 'sent');
  assert.match(verdict.reason ?? '', /did not show it on the page \(it shows Title 4\)\. The write was taken back/);
  assert.equal(p.read(), before, 'the file is as it was before the write');
  const [request] = state.readRequests();
  assert.equal(request.change!.to, 'Direct now');
  assert.match(request.note, /taken back/);
  const entry = state.readEdits().find((e) => e.id === direct.entry.id)!;
  assert.equal(entry.status, 'pending');
  assert.equal(entry.patch, null);
  assert.equal(pipeline.trialRemaining(), TRIAL_WRITES, 'the adapter is back in its trial');
});

test('built-in adapters have no trial, and their writes are checked against the page too', async () => {
  const root = copyExample('react-tailwind');
  const picked = await pickAdapterDetailed(root);
  assert.equal(picked.adapter?.name, 'react-tailwind');
  assert.equal(picked.local, null);
  const state = new ProjectState(root);
  const pipeline = new Pipeline(state, picked.adapter, picked.local);
  const file = join(root, 'src/components/Hero.jsx');
  const original = readFileSync(file, 'utf8');
  const target = el({ selector: 'main > section:nth-of-type(1) > h1', tag: 'h1', classes: ['pt-4', 'text-5xl', 'font-bold', 'text-slate-900'], text: 'Stay by the lake', html: '<h1 class="pt-4 text-5xl font-bold text-slate-900">Stay by the lake</h1>' });
  const result = await pipeline.commit({ target, change: { property: 'padding-top', from: '16px', to: '24px' } });
  assert.equal(result.path, 'applied');
  assert.notEqual(readFileSync(file, 'utf8'), original);
  assert.equal(pipeline.verify(result.entry.id, false)!.path, 'sent');
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.ok(existsSync(join(root, '.tandem/state/requests')));
});
