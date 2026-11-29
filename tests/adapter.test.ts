import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { diffSpan, minimizePatch, runAdapterCase } from '../packages/adapter-kit/src/index.ts';
import { reactTailwind } from '../adapters/react-tailwind/src/index.ts';
import { editClassList, planClass, textKind } from '../adapters/react-tailwind/src/tailwind.ts';
import { readProjectInfo } from '../packages/daemon/src/adapters.ts';
import { cleanup, el, repoRoot, tempDir } from './helpers.ts';

after(cleanup);

const hero = readFileSync(join(repoRoot, 'examples/react-tailwind/src/components/Hero.jsx'), 'utf8');
const rooms = readFileSync(join(repoRoot, 'examples/react-tailwind/src/components/Rooms.jsx'), 'utf8');
const files = { 'src/components/Hero.jsx': hero, 'src/components/Rooms.jsx': rooms };
const h1 = el({ tag: 'h1', classes: ['pt-4', 'text-5xl', 'font-bold', 'text-slate-900'], text: 'Stay by the lake' });

test('detects React with Tailwind and nothing else', async () => {
  assert.equal(await reactTailwind.detect(readProjectInfo(join(repoRoot, 'examples/react-tailwind'))), 'high');
  assert.equal(await reactTailwind.detect(readProjectInfo(join(repoRoot, 'examples/static-html'))), 'none');
  assert.equal(await reactTailwind.detect(readProjectInfo(join(repoRoot, 'examples/astro-minimal'))), 'none');
});

test('maps a selected element to its exact source location', async () => {
  const r = await runAdapterCase(reactTailwind, tempDir(), { files, target: h1, change: { property: 'padding-top', from: '16px', to: '24px' } });
  assert.equal(r.location?.file, 'src/components/Hero.jsx');
  assert.equal(r.location?.line, 4);
  assert.equal(r.location?.column, 7);
  assert.equal(r.location?.confidence, 'exact');
});

test('a source hint from the framework is checked against the file, then trusted', async () => {
  const root = tempDir();
  const twice = `export const A = () => (\n  <div>\n    <p className="note">Hi</p>\n    <p className="note">Hi</p>\n  </div>\n);\n`;
  const target = el({ tag: 'p', classes: ['note'], text: 'Hi', sourceHints: [{ kind: 'react-fiber', file: join(root, 'src/A.jsx'), line: 4, column: 5 }] });
  const r = await runAdapterCase(reactTailwind, root, { files: { 'src/A.jsx': twice }, target, change: { property: 'color', from: 'rgb(0, 0, 0)', to: '#ff0000' } });
  assert.equal(r.location?.line, 4);
  assert.equal(r.output, twice.replace('    <p className="note">Hi</p>\n  </div>', '    <p className="note text-[#ff0000]">Hi</p>\n  </div>'));
});

const cases: [string, string, string, string, string][] = [
  // property, from, to, removed, added
  ['padding-top', '16px', '24px', '4', '6'],
  ['padding-top', '16px', '18px', '4', '[18px]'],
  ['padding-bottom', '0px', '32px', '', ' pb-8'],
  ['color', 'rgb(15, 23, 42)', '#dc2626', 'slate-900', '[#dc2626]'],
  ['font-size', '48px', '60px', '5', '6'],
  ['font-size', '48px', '50px', '5xl', '[50px]'],
  ['font-weight', '700', '500', 'bold', 'medium'],
  ['text-align', 'start', 'center', '', ' text-center'],
  ['background-color', 'rgba(0, 0, 0, 0)', '#ffffff', '', ' bg-white'],
  ['text', 'Stay by the lake', 'Sleep by the lake', 'tay', 'leep'],
];

for (const [property, from, to, removed, added] of cases) {
  test(`writeback changes only the affected characters: ${property} to ${to}`, async () => {
    const r = await runAdapterCase(reactTailwind, tempDir(), { files, target: h1, change: { property, from, to } });
    assert.ok(r.applicable.ok, r.applicable.reason);
    assert.equal(r.patch!.file, 'src/components/Hero.jsx');
    assert.equal(r.diff!.removed, removed);
    assert.equal(r.diff!.added, added);
    // Everything outside the changed span is byte for byte the same.
    const d = r.diff!;
    assert.equal(r.output!.slice(0, d.start), hero.slice(0, d.start));
    assert.equal(r.output!.slice(d.start + d.added.length), hero.slice(d.start + d.removed.length));
    // The patch itself carries no unchanged characters beyond one whole class or text.
    const min = minimizePatch(r.patch!);
    assert.equal(min.before, removed);
    assert.equal(min.after, added);
  });
}

test('adds className when the element has none', async () => {
  const src = `export const B = () => <h2>Rooms and rates</h2>;\n`;
  const r = await runAdapterCase(reactTailwind, tempDir(), {
    files: { 'src/B.jsx': src },
    target: el({ tag: 'h2', text: 'Rooms and rates' }),
    change: { property: 'margin-top', from: '0px', to: '8px' },
  });
  assert.equal(r.output, `export const B = () => <h2 className="mt-2">Rooms and rates</h2>;\n`);
});

test('refuses what it is not certain about, so the edit falls back to a change request', async () => {
  const refuse = async (source: string, target: ReturnType<typeof el>, change: { property: string; from: string; to: string }) => {
    const r = await runAdapterCase(reactTailwind, tempDir(), { files: { 'src/C.jsx': source }, target, change });
    assert.equal(r.patch, null);
    return r;
  };
  // Two identical elements: no unique match.
  let r = await refuse(`export const C = () => (<><p className="a">x</p><p className="a">x</p></>);`, el({ tag: 'p', classes: ['a'], text: 'x' }), { property: 'color', from: '', to: '#111111' });
  assert.equal(r.location?.confidence, 'guess');
  // Classes computed in code.
  r = await refuse(`export const C = ({ on }) => <p className={on ? 'a' : 'b'}>x</p>;`, el({ tag: 'p', classes: ['a'], text: 'x' }), { property: 'color', from: '', to: '#111111' });
  assert.equal(r.location, null);
  // A screen-size variant of the same setting.
  r = await refuse(`export const C = () => <p className="pt-2 md:pt-8">x</p>;`, el({ tag: 'p', classes: ['pt-2', 'md:pt-8'], text: 'x' }), { property: 'padding-top', from: '8px', to: '12px' });
  assert.match(r.applicable.reason!, /variants/);
  // Text that comes from a variable.
  r = await refuse(`export const C = ({ name }) => <p className="who">{name}</p>;`, el({ tag: 'p', classes: ['who'], text: 'Ada' }), { property: 'text', from: 'Ada', to: 'Bob' });
  assert.match(r.applicable.reason!, /not plain text/);
  // A property this adapter has no certain class for.
  r = await refuse(`export const C = () => <p className="who">x</p>;`, el({ tag: 'p', classes: ['who'], text: 'x' }), { property: 'overflow', from: 'visible', to: 'hidden' });
  assert.match(r.applicable.reason!, /no certain class/);
  // An element produced by a loop is located, and its text is refused.
  r = await runAdapterCase(reactTailwind, tempDir(), { files, target: el({ tag: 'h2', classes: ['text-xl', 'font-semibold'], text: 'Pier room' }), change: { property: 'text', from: 'Pier room', to: 'Dock room' } });
  assert.equal(r.location?.file, 'src/components/Rooms.jsx');
  assert.equal(r.patch, null);
});

test('class planning', () => {
  assert.equal(planClass('margin-left', '-8px')!.className, '-ml-2');
  assert.equal(planClass('margin-left', 'auto')!.className, 'ml-auto');
  assert.equal(planClass('width', '100%')!.className, 'w-full');
  assert.equal(planClass('gap', '1px')!.className, 'gap-px');
  assert.equal(planClass('opacity', '0.5')!.className, 'opacity-50');
  assert.equal(planClass('opacity', '0.33')!.className, 'opacity-[0.33]');
  assert.equal(planClass('border-radius', '9999px')!.className, 'rounded-full');
  assert.equal(planClass('display', 'none')!.className, 'hidden');
  assert.equal(planClass('color', 'rgb(255, 255, 255)')!.className, 'text-white');
  assert.equal(planClass('padding-top', 'calc(1px + 2px)'), null);
  assert.equal(planClass('padding-top', '-4px'), null);
  assert.equal(textKind('text-lg'), 'size');
  assert.equal(textKind('text-[14px]'), 'size');
  assert.equal(textKind('text-red-500/50'), 'color');
  assert.equal(textKind('text-[#fff]'), 'color');
  assert.equal(textKind('text-center'), 'align');
  // Font family classes are not font weight classes, and gap-x blocks a plain gap.
  assert.deepEqual(editClassList('font-sans font-bold', planClass('font-weight', '400')!), { ok: true, start: 10, end: 19, before: 'font-bold', after: 'font-normal' });
  assert.equal(editClassList('gap-x-4', planClass('gap', '8px')!).ok, false);
  assert.equal(editClassList('rounded-t-lg', planClass('border-radius', '8px')!).ok, false);
  assert.equal(editClassList('!pt-2', planClass('padding-top', '12px')!).ok, false);
  assert.deepEqual(diffSpan('abc', 'abc'), { start: -1, removed: '', added: '' });
});
