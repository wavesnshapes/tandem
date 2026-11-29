/**
 * The adapter interface and the helpers every adapter shares.
 *
 * An adapter teaches Tandem one stack. It makes editing faster. It is never what
 * makes editing possible: when an adapter is missing or unsure, the core turns the
 * edit into a change request for the agent.
 */

export type Confidence = 'none' | 'low' | 'high';

export interface ProjectInfo {
  /** Absolute path of the project root. */
  root: string;
  /** Parsed package.json, or null when the project has none. */
  packageJson: Record<string, any> | null;
  /** Dependency names from dependencies and devDependencies. */
  dependencies: string[];
  /** Project files relative to the root (bounded, build folders skipped). */
  files: string[];
}

export interface SourceHint {
  /** Where the hint came from, for example "react-fiber" or "astro". */
  kind: string;
  file: string;
  line?: number;
  column?: number;
}

export interface ElementSnapshot {
  /** CSS selector that finds the element in the page. */
  selector: string;
  tag: string;
  id?: string;
  classes: string[];
  /** The text of the element when it holds only text, otherwise null. */
  text: string | null;
  /** The element's outer HTML, shortened. */
  html: string;
  attributes?: Record<string, string>;
  computed?: Record<string, string>;
  /** Source locations the framework left in the DOM, if any. */
  sourceHints?: SourceHint[];
  /** For each property, the shared rule or theme variable its value comes from, when there is one. */
  shared?: Record<string, SharedSource>;
}

export interface SourceLocation {
  /** Path relative to the project root. */
  file: string;
  line: number;
  column: number;
  /** "exact" means the adapter is certain. Anything else is never written to. */
  confidence: 'exact' | 'guess';
  /** Adapter-private data carried from locate() to canApply() and apply(). */
  data?: unknown;
}

/**
 * Where a value comes from when it is shared: a theme variable (a CSS custom
 * property) or a CSS rule that styles every element matching its selector.
 */
export type SharedSource =
  | { kind: 'token'; name: string; selector?: string; conditional?: boolean }
  | { kind: 'rule'; selector: string; count?: number; conditional?: boolean };

export interface Change {
  /** A property dictionary id such as "padding-top", or "text". */
  property: string;
  from: string;
  to: string;
  /**
   * "element" (the default) changes the selected element only.
   * "theme" changes the shared source named in `shared`, everywhere it is used.
   */
  scope?: 'element' | 'theme';
  shared?: SharedSource;
}

export interface Edit {
  target: ElementSnapshot;
  change: Change;
}

export interface FilePatch {
  /** Path relative to the project root. */
  file: string;
  before: string;
  after: string;
  /** Character offsets of `before` in the file as it was read. */
  range: [number, number];
  /** What the user should see as "what was written", for example "pt-6". */
  written?: string;
}

export type Applicability = boolean | { ok: boolean; reason?: string };

export interface AdapterContext {
  root: string;
}

export interface Adapter {
  name: string;
  /** How sure are we that this project uses this stack? */
  detect(project: ProjectInfo): Promise<Confidence>;
  /** Map a selected element to its place in the source. */
  locate(el: ElementSnapshot, ctx: AdapterContext): Promise<SourceLocation | null>;
  /** Can this edit be applied directly and safely? */
  canApply(edit: Edit, at: SourceLocation, ctx: AdapterContext): Promise<Applicability>;
  /** Produce the smallest patch that applies the edit. */
  apply(edit: Edit, at: SourceLocation, ctx: AdapterContext): Promise<FilePatch>;
}

export function isApplicable(a: Applicability): { ok: boolean; reason?: string } {
  return typeof a === 'boolean' ? { ok: a } : a;
}

/** Apply a patch to a text. Throws when the text at the range is not what the patch expects. */
export function applyPatchToText(text: string, patch: FilePatch): string {
  const [start, end] = patch.range;
  if (text.slice(start, end) !== patch.before) {
    throw new Error(`Patch does not match ${patch.file} at ${start}-${end}.`);
  }
  return text.slice(0, start) + patch.after + text.slice(end);
}

/** Shrink a patch to the characters that really differ (shared prefix and suffix removed). */
export function minimizePatch(patch: FilePatch): FilePatch {
  let { before, after } = patch;
  let start = patch.range[0];
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  before = before.slice(prefix);
  after = after.slice(prefix);
  start += prefix;
  let suffix = 0;
  while (
    suffix < before.length &&
    suffix < after.length &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }
  before = before.slice(0, before.length - suffix);
  after = after.slice(0, after.length - suffix);
  return { ...patch, before, after, range: [start, start + before.length] };
}

export interface DiffSummary {
  /** Offset where the two texts first differ, or -1 when they are equal. */
  start: number;
  removed: string;
  added: string;
}

/** The single changed span between two texts. */
export function diffSpan(a: string, b: string): DiffSummary {
  if (a === b) return { start: -1, removed: '', added: '' };
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return { start: p, removed: a.slice(p, a.length - s), added: b.slice(p, b.length - s) };
}

export interface AdapterCase {
  /** File contents before the edit, keyed by path relative to the project root. */
  files: Record<string, string>;
  target: ElementSnapshot;
  change: Change;
}

export interface AdapterCaseResult {
  location: SourceLocation | null;
  applicable: { ok: boolean; reason?: string };
  patch: FilePatch | null;
  /** The patched file text, when a patch was produced. */
  output: string | null;
  /** The changed span between input and output. */
  diff: DiffSummary | null;
}

/**
 * Test harness: run one edit through an adapter against an in-memory project
 * written to `root`, and report exactly which characters changed.
 * The caller provides `root` (a temp folder) so the kit stays free of test tooling.
 */
export async function runAdapterCase(adapter: Adapter, root: string, c: AdapterCase): Promise<AdapterCaseResult> {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { dirname, join } = await import('node:path');
  for (const [file, text] of Object.entries(c.files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }
  const ctx = { root };
  const edit = { target: c.target, change: c.change };
  const location = await adapter.locate(c.target, ctx);
  if (!location || location.confidence !== 'exact') {
    return { location, applicable: { ok: false, reason: 'not located exactly' }, patch: null, output: null, diff: null };
  }
  const applicable = isApplicable(await adapter.canApply(edit, location, ctx));
  if (!applicable.ok) return { location, applicable, patch: null, output: null, diff: null };
  const patch = await adapter.apply(edit, location, ctx);
  const input = c.files[patch.file];
  if (input === undefined) throw new Error(`Adapter patched a file outside the case: ${patch.file}`);
  const output = applyPatchToText(input, patch);
  return { location, applicable, patch, output, diff: diffSpan(input, output) };
}
