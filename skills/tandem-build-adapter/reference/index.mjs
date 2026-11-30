/**
 * Reference adapter: text edits in markup templates.
 *
 * Copy this folder to `.tandem/adapters/<your-name>/` and grow it from there. It is small
 * on purpose. It shows the three habits every adapter needs:
 *
 *   1. Certain or silent. It writes only when exactly one place in the source can be the element.
 *   2. Smallest patch. It replaces the changed characters and nothing around them.
 *   3. Refuse by default. Everything it does not explicitly understand becomes a change request.
 *
 * It needs no dependencies and no build step. Tandem runs it with Node.js.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const TEMPLATE = /\.(html?|astro|vue|svelte|njk|liquid|hbs|ejs)$/;
const SKIP = new Set(['node_modules', '.git', '.tandem', 'dist', 'build', 'out', '.astro', '.next', '.nuxt', '.svelte-kit', 'coverage', 'public']);
const MAX_FILES = 1500;
const MAX_FILE_BYTES = 300_000;

/** Characters that mean "this is not plain text in the source": markup, expressions, entities. */
const NOT_PLAIN = /[<>{}&]/;

async function templateFiles(root) {
  const out = [];
  async function walk(dir) {
    if (out.length >= MAX_FILES) return;
    let names = [];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (SKIP.has(name)) continue;
      const abs = join(dir, name);
      const info = await stat(abs).catch(() => null);
      if (!info) continue;
      if (info.isDirectory()) await walk(abs);
      else if (TEMPLATE.test(name) && info.size <= MAX_FILE_BYTES) out.push(abs);
    }
  }
  await walk(root);
  return out;
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Every place where `<tag ...>text</tag>` is written literally.
 * The attribute part may not contain "<" or ">", so a tag with an arrow function or a
 * comparison in an attribute is not matched. That is a refusal, which is the safe side.
 */
function findLiteral(source, tag, text) {
  const pattern = new RegExp(`<${escapeRegExp(tag)}(?=[\\s>])[^<>]*>(\\s*)(${escapeRegExp(text)})\\s*</${escapeRegExp(tag)}\\s*>`, 'g');
  const hits = [];
  for (const m of source.matchAll(pattern)) {
    const start = m.index + m[0].indexOf('>') + 1 + m[1].length;
    hits.push({ start, end: start + text.length });
  }
  return hits;
}

export default {
  name: 'template-text',

  // "low" lets a more specific adapter win. Return "high" only for a stack you fully handle.
  async detect(project) {
    return project.files.some((f) => TEMPLATE.test(f)) ? 'low' : 'none';
  },

  async locate(el, ctx) {
    // Only an element that holds nothing but text can be found by its text.
    if (typeof el.text !== 'string' || el.text.trim() === '' || NOT_PLAIN.test(el.text)) return null;
    const text = el.text.trim();
    const hits = [];
    for (const abs of await templateFiles(ctx.root)) {
      const source = await readFile(abs, 'utf8');
      for (const hit of findLiteral(source, el.tag, text)) hits.push({ abs, source, ...hit });
      if (hits.length > 1) break;
    }
    if (hits.length === 0) return null;
    const first = hits[0];
    const before = first.source.slice(0, first.start);
    return {
      file: relative(ctx.root, first.abs).split(sep).join('/'),
      line: before.split('\n').length,
      column: first.start - before.lastIndexOf('\n'),
      // Two places with the same tag and text: it could be either, so it is a guess and is never written.
      confidence: hits.length === 1 ? 'exact' : 'guess',
      data: { start: first.start, end: first.end, text },
    };
  },

  async canApply(edit, at) {
    const { property, to } = edit.change;
    if (property !== 'text') return { ok: false, reason: 'This adapter writes text only. Styles go to your agent.' };
    if (at.confidence !== 'exact' || !at.data) return { ok: false, reason: 'More than one place in the source could be this element.' };
    if (NOT_PLAIN.test(to) || /[\r\n]/.test(to)) return { ok: false, reason: 'The new text contains markup or special characters, which needs a careful hand edit.' };
    if (to.trim() === '') return { ok: false, reason: 'Emptying an element is a structural change.' };
    return true;
  },

  async apply(edit, at, ctx) {
    const source = await readFile(join(ctx.root, at.file), 'utf8');
    const { start, end, text } = at.data;
    // The file may have changed since locate(). Check again before promising a patch.
    if (source.slice(start, end) !== text) throw new Error('The source changed while the edit was being prepared.');
    return { file: at.file, before: text, after: edit.change.to.trim(), range: [start, end], written: `text: "${edit.change.to.trim()}"` };
  },
};
