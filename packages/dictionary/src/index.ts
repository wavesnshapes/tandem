/**
 * The property dictionary: one shared data set describing every editable setting.
 * The format is specified in docs/EDITOR-UX.md.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export type ControlType = 'four-sides' | 'length' | 'number' | 'slider' | 'select' | 'color' | 'text';

export interface DictionaryEntry {
  id: string;
  friendly: string;
  technical: string;
  group: string;
  control: ControlType;
  summary: string;
  explain: string;
  docs: string;
  /** Choices for a select control. */
  options?: { value: string; label: string }[];
  /** Bounds for slider and length controls. */
  min?: number;
  max?: number;
  step?: number;
}

export const CONTROL_TYPES: ControlType[] = ['four-sides', 'length', 'number', 'slider', 'select', 'color', 'text'];
export const GROUP_ORDER = ['Content', 'Spacing', 'Size', 'Typography', 'Color', 'Border', 'Layout'];
export const SIDES = ['top', 'right', 'bottom', 'left'];

const dataDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');

function readDir(dir: string): DictionaryEntry[] {
  if (!existsSync(dir)) return [];
  const out: DictionaryEntry[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!/\.ya?ml$/.test(name)) continue;
    const parsed = parseYaml(readFileSync(join(dir, name), 'utf8'));
    const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    for (const e of list) out.push(normalize(e));
  }
  return out;
}

function normalize(e: any): DictionaryEntry {
  const out = { ...e };
  for (const k of ['summary', 'explain', 'friendly', 'technical', 'docs', 'group']) {
    if (typeof out[k] === 'string') out[k] = out[k].replace(/\s+/g, ' ').trim();
  }
  return out;
}

/** The built-in dictionary, plus the project's own entries from `.tandem/dictionary/`. */
export function loadDictionary(projectRoot?: string): DictionaryEntry[] {
  const entries = readDir(dataDir);
  if (projectRoot) {
    const byId = new Map(entries.map((e) => [e.id, e]));
    for (const e of readDir(join(projectRoot, '.tandem', 'dictionary'))) byId.set(e.id, e);
    return [...byId.values()];
  }
  return entries;
}

/** The CSS properties an entry reads and writes ("padding" covers the four sides). */
export function entryProperties(e: DictionaryEntry): string[] {
  // border-width is the one four-sided setting whose side name sits in the middle.
  if (e.control === 'four-sides') return SIDES.map((s) => (e.id === 'border-width' ? `border-${s}-width` : `${e.id}-${s}`));
  return [e.id];
}

/** Search by either name, whichever is showing. */
export function searchDictionary(entries: DictionaryEntry[], query: string): DictionaryEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) => e.friendly.toLowerCase().includes(q) || e.technical.toLowerCase().includes(q));
}

export interface EntryProblem {
  id: string;
  problem: string;
}

/** The rules from Principle 1 and EDITOR-UX.md. A setting that breaks one is a bug. */
export function validateEntry(e: any): string[] {
  const problems: string[] = [];
  const text = (k: string) => typeof e?.[k] === 'string' && e[k].trim().length > 0;
  for (const k of ['id', 'friendly', 'technical', 'group', 'control']) {
    if (!text(k)) problems.push(`missing "${k}"`);
  }
  if (!text('summary')) problems.push('no tooltip summary (what it changes)');
  if (!text('explain')) problems.push('no tooltip explanation');
  if (!text('docs')) problems.push('no docs link');
  else if (!/^https:\/\/[^\s]+$/.test(e.docs)) problems.push(`docs link is not an https URL: ${e.docs}`);
  if (text('control') && !CONTROL_TYPES.includes(e.control)) problems.push(`unknown control type "${e.control}"`);
  if (e?.control === 'select' && !(Array.isArray(e.options) && e.options.length > 0)) {
    problems.push('a select control needs options');
  }
  if (text('friendly')) {
    const words = e.friendly.trim().split(/\s+/).length;
    if (words > 3) problems.push(`friendly label "${e.friendly}" is longer than three words`);
  }
  for (const k of ['friendly', 'summary', 'explain']) {
    if (text(k) && /[—–]/.test(e[k])) problems.push(`"${k}" uses a dash where a comma, period or parentheses belong`);
  }
  if (text('summary') && !/[.?!]$/.test(e.summary.trim())) problems.push('summary is not a full sentence');
  return problems;
}

export function validateEntries(entries: any[]): EntryProblem[] {
  const out: EntryProblem[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    const id = String(e?.id ?? '(no id)');
    for (const p of validateEntry(e)) out.push({ id, problem: p });
    if (seen.has(id)) out.push({ id, problem: 'duplicate id' });
    seen.add(id);
  }
  return out;
}
