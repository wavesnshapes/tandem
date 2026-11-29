/**
 * Whole-site edits: change the shared source of a value, not one element.
 *
 * The overlay reports where a value comes from: a theme variable (a CSS custom
 * property such as `--brand`) or a shared CSS rule (such as `.button`). This module
 * finds that definition in the project's CSS files and rewrites one value. It knows
 * nothing about frameworks. When the definition is not in exactly one certain place,
 * it says so and the change goes to the agent.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { FilePatch, SharedSource } from '../../adapter-kit/src/index.ts';

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.next', '.tandem', '.vite', '.turbo', '.cache', '.astro', '.svelte-kit']);
const MAX_FILES = 800;

export interface CssDeclaration {
  property: string;
  value: string;
  /** Offsets of the value text in the file. */
  valueStart: number;
  valueEnd: number;
  important: boolean;
}

export interface CssRule {
  /** The text before the block: a selector, or an at-rule such as "@theme". */
  prelude: string;
  bodyStart: number;
  bodyEnd: number;
  declarations: CssDeclaration[];
  /** Inside @media, @supports or @container, so it applies only some of the time. */
  conditional: boolean;
  /** Nested inside another style rule. */
  nested: boolean;
}

/** Replace comments and strings with spaces, keeping every offset the same. */
function mask(text: string): string {
  const out = text.split('');
  let i = 0;
  while (i < text.length) {
    if (text[i] === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      for (let k = i; k < stop; k++) if (out[k] !== '\n') out[k] = ' ';
      i = stop;
    } else if (text[i] === '"' || text[i] === "'") {
      const quote = text[i];
      let k = i + 1;
      while (k < text.length && text[k] !== quote && text[k] !== '\n') k += text[k] === '\\' ? 2 : 1;
      for (let m = i + 1; m < Math.min(k, text.length); m++) out[m] = '_';
      i = k + 1;
    } else i++;
  }
  return out.join('');
}

/** A small, tolerant reading of a CSS file: rules, their declarations, and where each value sits. */
export function parseCss(text: string): CssRule[] {
  const masked = mask(text);
  const rules: CssRule[] = [];

  const declaration = (start: number, end: number): CssDeclaration | null => {
    const raw = masked.slice(start, end);
    const colon = raw.indexOf(':');
    if (colon === -1) return null;
    const property = raw.slice(0, colon).trim();
    if (!/^(--)?[a-zA-Z_][\w-]*$/.test(property) && !/^--[\w-]+$/.test(property)) return null;
    const rest = raw.slice(colon + 1);
    const lead = rest.length - rest.trimStart().length;
    let value = rest.trim();
    const important = /!\s*important$/i.test(value);
    if (important) value = value.replace(/\s*!\s*important$/i, '');
    const valueStart = start + colon + 1 + lead;
    return { property, value: text.slice(valueStart, valueStart + value.length), valueStart, valueEnd: valueStart + value.length, important };
  };

  const block = (start: number, end: number, ctx: { conditional: boolean; inStyle: boolean }): CssDeclaration[] => {
    const declarations: CssDeclaration[] = [];
    let seg = start;
    let i = start;
    while (i < end) {
      const c = masked[i];
      if (c === ';') {
        const d = declaration(seg, i);
        if (d) declarations.push(d);
        seg = i + 1;
      } else if (c === '{') {
        let depth = 1;
        let j = i + 1;
        while (j < end && depth > 0) {
          if (masked[j] === '{') depth++;
          else if (masked[j] === '}') depth--;
          j++;
        }
        const close = depth === 0 ? j - 1 : end;
        const prelude = text.slice(seg, i).replace(/\/\*[\s\S]*?\*\//g, ' ').trim().replace(/\s+/g, ' ');
        const isAt = prelude.startsWith('@');
        const rule: CssRule = { prelude, bodyStart: i + 1, bodyEnd: close, declarations: [], conditional: ctx.conditional, nested: ctx.inStyle };
        rule.declarations = block(i + 1, close, {
          conditional: ctx.conditional || /^@(media|supports|container|starting-style)\b/.test(prelude),
          inStyle: ctx.inStyle || !isAt,
        });
        rules.push(rule);
        i = close;
        seg = close + 1;
      }
      i++;
    }
    const last = declaration(seg, end);
    if (last) declarations.push(last);
    return declarations;
  };

  block(0, text.length, { conditional: false, inStyle: false });
  return rules;
}

export function normalizeSelector(selector: string): string {
  return selector.replace(/\s+/g, ' ').replace(/\s*([>+~,])\s*/g, '$1').trim();
}

export function listCssFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (out.length >= MAX_FILES) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (SKIP_DIRS.has(name)) continue;
      const abs = join(dir, name);
      try {
        if (statSync(abs).isDirectory()) walk(abs);
        else if (name.endsWith('.css') && !name.endsWith('.min.css')) out.push(abs);
      } catch {
        // Unreadable entries are skipped.
      }
    }
  };
  walk(root);
  return out;
}

export type ThemePatch = { ok: true; patch: FilePatch; line: number } | { ok: false; reason: string };

function lineOf(text: string, offset: number): number {
  return text.slice(0, offset).split('\n').length;
}

/** Build the patch for a whole-site change, or say why it is not certain. */
export function patchShared(root: string, shared: SharedSource, property: string, to: string): ThemePatch {
  const value = to.trim();
  if (!value || /[;{}\n]/.test(value)) return { ok: false, reason: 'The new value contains characters that cannot be written as one CSS value.' };
  if (shared.conditional) {
    return { ok: false, reason: 'This style applies only under a condition (such as a screen size), so the right place to change is not certain.' };
  }

  interface Hit {
    file: string;
    text: string;
    rule: CssRule;
    declaration: CssDeclaration | null;
  }
  const hits: Hit[] = [];
  const want = shared.kind === 'rule' ? normalizeSelector(shared.selector) : '';
  for (const abs of listCssFiles(root)) {
    let text: string;
    try {
      text = readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    if (shared.kind === 'token' && !text.includes(shared.name)) continue;
    const file = relative(root, abs).split(sep).join('/');
    for (const rule of parseCss(text)) {
      if (shared.kind === 'token') {
        for (const d of rule.declarations) if (d.property === shared.name) hits.push({ file, text, rule, declaration: d });
      } else if (!rule.prelude.startsWith('@') && normalizeSelector(rule.prelude) === want) {
        const same = rule.declarations.filter((d) => d.property === property);
        if (same.length > 1) return { ok: false, reason: `${shared.selector} sets ${property} more than once in ${file}.` };
        hits.push({ file, text, rule, declaration: same[0] ?? null });
      }
    }
  }

  if (shared.kind === 'token') {
    if (hits.length === 0) {
      return { ok: false, reason: `${shared.name} is not defined in this project's own CSS files (it may come from a framework's defaults).` };
    }
    if (hits.length > 1) {
      return { ok: false, reason: `${shared.name} is defined in ${hits.length} places (for example for light and dark themes), so which one to change is not certain.` };
    }
    const { file, text, declaration: d } = hits[0];
    if (d!.important) return { ok: false, reason: `${shared.name} is marked important.` };
    if (d!.value === value) return { ok: false, reason: 'The source already has this value.' };
    return {
      ok: true,
      line: lineOf(text, d!.valueStart),
      patch: { file, before: d!.value, after: value, range: [d!.valueStart, d!.valueEnd], written: `${shared.name}: ${value}` },
    };
  }

  if (hits.length === 0) {
    return { ok: false, reason: `The rule ${shared.selector} is not written in this project's own CSS files (it may be generated).` };
  }
  if (hits.some((h) => h.rule.conditional || h.rule.nested) || hits.length > 1) {
    return { ok: false, reason: `The rule ${shared.selector} appears in more than one place, so which one to change is not certain.` };
  }
  const { file, text, rule, declaration: d } = hits[0];
  const written = `${shared.selector} { ${property}: ${value} }`;
  if (d) {
    if (d.important) return { ok: false, reason: `${property} is marked important in ${shared.selector}.` };
    if (d.value === value) return { ok: false, reason: 'The source already has this value.' };
    return { ok: true, line: lineOf(text, d.valueStart), patch: { file, before: d.value, after: value, range: [d.valueStart, d.valueEnd], written } };
  }
  // The rule sets this through a shorthand or not at all. Add one declaration at the end of the rule,
  // where it wins over the shorthand, in the file's own indentation.
  const body = text.slice(rule.bodyStart, rule.bodyEnd);
  const trimmed = body.replace(/\s+$/, '');
  const at = rule.bodyStart + trimmed.length;
  const lastLine = trimmed.split('\n').pop() ?? '';
  const multiLine = body.includes('\n');
  const indent = multiLine ? (/^\s*/.exec(lastLine)?.[0] ?? '  ') : '';
  const needsSemicolon = trimmed.trim().length > 0 && !trimmed.endsWith(';');
  const after = `${needsSemicolon ? ';' : ''}${multiLine ? '\n' + indent : ' '}${property}: ${value};`;
  return { ok: true, line: lineOf(text, at), patch: { file, before: '', after, range: [at, at], written } };
}
