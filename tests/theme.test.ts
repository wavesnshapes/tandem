import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { applyPatchToText } from '../packages/adapter-kit/src/index.ts';
import { Pipeline } from '../packages/daemon/src/pipeline.ts';
import { ProjectState } from '../packages/daemon/src/state.ts';
import { parseCss, patchShared } from '../packages/daemon/src/theme.ts';
import { cleanup, copyExample, el, tempDir } from './helpers.ts';

after(cleanup);

function project(files: Record<string, string>): string {
  const root = tempDir('tandem-theme-');
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

function patched(root: string, result: ReturnType<typeof patchShared>): string {
  assert.ok(result.ok, result.ok ? '' : result.reason);
  return applyPatchToText(readFileSync(join(root, result.patch.file), 'utf8'), result.patch);
}

test('the CSS reader finds rules, values and conditions, and ignores comments and strings', () => {
  const css = `/* .x { color: red; } */\n:root { --brand: #0f766e; }\n.a::before { content: "}{;"; color: blue }\n@media (min-width: 600px) {\n  .a { color: green !important; }\n}\n`;
  const rules = parseCss(css);
  const root = rules.find((r) => r.prelude === ':root')!;
  assert.equal(root.declarations[0].property, '--brand');
  assert.equal(css.slice(root.declarations[0].valueStart, root.declarations[0].valueEnd), '#0f766e');
  const before = rules.find((r) => r.prelude === '.a::before')!;
  assert.deepEqual(before.declarations.map((d) => [d.property, d.value]), [['content', '"}{;"'], ['color', 'blue']]);
  const inMedia = rules.find((r) => r.prelude === '.a')!;
  assert.equal(inMedia.conditional, true);
  assert.equal(inMedia.declarations[0].important, true);
  assert.equal(inMedia.declarations[0].value, 'green');
  assert.ok(!rules.some((r) => r.prelude === '.x'));
});

test('a theme variable defined once is changed in place, and nothing else in the file moves', () => {
  const css = ':root {\n  --brand: #0f766e;\n  --radius: 8px;\n}\n.button { background-color: var(--brand); }\n';
  const root = project({ 'src/theme.css': css });
  const result = patchShared(root, { kind: 'token', name: '--brand' }, 'background-color', '#1d4ed8');
  assert.equal(patched(root, result), css.replace('#0f766e', '#1d4ed8'));
  assert.ok(result.ok);
  assert.equal(result.patch.file, 'src/theme.css');
  assert.equal(result.line, 2);
  assert.equal(result.patch.written, '--brand: #1d4ed8');
});

test('a theme variable defined in two places, or nowhere, is not guessed at', () => {
  const root = project({ 'a.css': ':root { --brand: #fff; }\n.dark { --brand: #000; }\n' });
  const twice = patchShared(root, { kind: 'token', name: '--brand' }, 'color', 'red');
  assert.equal(twice.ok, false);
  assert.match((twice as { reason: string }).reason, /2 places/);
  const none = patchShared(root, { kind: 'token', name: '--missing' }, 'color', 'red');
  assert.equal(none.ok, false);
  assert.match((none as { reason: string }).reason, /not defined/);
});

test('a shared rule gets its value replaced, or one line added in the file\'s indentation', () => {
  const css = '.card {\n    padding: 16px 20px;\n    font-size: 16px;\n}\n';
  const root = project({ 'style.css': css, 'node_modules/x/x.css': '.card { font-size: 1px; }' });
  const replace = patchShared(root, { kind: 'rule', selector: '.card' }, 'font-size', '18px');
  assert.equal(patched(root, replace), css.replace('font-size: 16px', 'font-size: 18px'));
  const add = patchShared(root, { kind: 'rule', selector: '.card' }, 'padding-top', '24px');
  assert.equal(patched(root, add), '.card {\n    padding: 16px 20px;\n    font-size: 16px;\n    padding-top: 24px;\n}\n');
});

test('a rule under a condition, written twice, or with an unsafe value goes to the agent', () => {
  const root = project({
    'style.css': '@media (min-width: 600px) { .wide { color: red; } }\n.twice { color: red; }\n.twice { margin: 0; }\n.ok { color: red; }\n',
  });
  for (const selector of ['.wide', '.twice', '.nowhere']) {
    assert.equal(patchShared(root, { kind: 'rule', selector }, 'color', 'blue').ok, false, selector);
  }
  assert.equal(patchShared(root, { kind: 'rule', selector: '.ok', conditional: true }, 'color', 'blue').ok, false);
  assert.equal(patchShared(root, { kind: 'rule', selector: '.ok' }, 'color', 'blue; } body { display: none').ok, false);
  assert.equal(patchShared(root, { kind: 'rule', selector: '.ok' }, 'color', 'blue').ok, true);
});

const button = el({
  selector: 'main > section:nth-of-type(1) > a',
  tag: 'a',
  classes: ['button'],
  text: 'Book a room',
  html: '<a class="button" href="#book">Book a room</a>',
});

test('a whole-site edit rewrites the theme variable, is logged with its scope, and undoes and redoes', async () => {
  const root = copyExample('static-html');
  const state = new ProjectState(root);
  const pipeline = new Pipeline(state, null);
  const read = () => readFileSync(join(root, 'style.css'), 'utf8');
  const original = read();
  const change = { property: 'background-color', from: '#0f766e', to: '#1d4ed8', scope: 'theme' as const, shared: { kind: 'token' as const, name: '--brand' } };

  const result = await pipeline.commit({ target: button, change });
  assert.equal(result.path, 'applied');
  assert.equal(read(), original.replace('--brand: #0f766e', '--brand: #1d4ed8'));
  const [entry] = state.readEdits();
  assert.equal(entry.appliedBy, 'core:css');
  assert.equal(entry.change.scope, 'theme');
  assert.deepEqual(entry.change.shared, { kind: 'token', name: '--brand' });
  assert.equal(entry.patch!.file, 'style.css');

  await pipeline.undo();
  assert.equal(read(), original);
  await pipeline.redo();
  assert.equal(read(), original.replace('--brand: #0f766e', '--brand: #1d4ed8'));
});

test('a whole-site edit on a shared rule changes the rule, and the same edit for one element still becomes a request', async () => {
  const root = copyExample('static-html');
  const state = new ProjectState(root);
  const pipeline = new Pipeline(state, null);
  const card = el({ selector: 'main > section:nth-of-type(2) > div:nth-of-type(1)', tag: 'div', classes: ['card'], html: '<div class="card">' });
  const original = readFileSync(join(root, 'style.css'), 'utf8');

  const site = await pipeline.commit({
    target: card,
    change: { property: 'font-size', from: '16px', to: '18px', scope: 'theme', shared: { kind: 'rule', selector: '.card', count: 3 } },
  });
  assert.equal(site.path, 'applied');
  assert.equal(readFileSync(join(root, 'style.css'), 'utf8'), original.replace('font-size: 16px', 'font-size: 18px'));

  const one = await pipeline.commit({ target: card, change: { property: 'font-size', from: '18px', to: '20px' } });
  assert.equal(one.path, 'sent');
});

test('a whole-site edit that is not certain becomes a request that tells the agent what is shared', async () => {
  const root = copyExample('static-html');
  writeFileSync(join(root, 'dark.css'), '.dark { --brand: #5eead4; }\n');
  const state = new ProjectState(root);
  const pipeline = new Pipeline(state, null);
  const original = readFileSync(join(root, 'style.css'), 'utf8');
  const result = await pipeline.commit({
    target: button,
    change: { property: 'background-color', from: '#0f766e', to: '#1d4ed8', scope: 'theme', shared: { kind: 'token', name: '--brand' } },
  });
  assert.equal(result.path, 'sent');
  assert.equal(readFileSync(join(root, 'style.css'), 'utf8'), original);
  const [request] = state.readRequests();
  assert.equal(request.change!.scope, 'theme');
  assert.deepEqual(request.change!.shared, { kind: 'token', name: '--brand' });
  assert.match(request.note ?? '', /2 places/);
});
