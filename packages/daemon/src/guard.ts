/**
 * Limits on what an adapter may do. An adapter can be written by a model, so the core
 * does not take its word: a patch must be small, in a source file, and where it says it is.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import type { FilePatch } from '../../adapter-kit/src/index.ts';
import type { ProjectState } from './state.ts';

export const ADAPTER_TIMEOUT_MS = 5000;
/** A style or attribute edit is a few characters. Text may be a paragraph. */
export const MAX_PATCH_CHARS = 600;
export const MAX_TEXT_PATCH_CHARS = 5000;
export const MAX_PATCH_LINES = 3;

const SOURCE_EXTENSIONS = new Set([
  '.html', '.htm', '.css', '.scss', '.sass', '.less', '.styl', '.pcss', '.postcss',
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts',
  '.vue', '.svelte', '.astro', '.md', '.mdx', '.markdown',
  '.njk', '.liquid', '.hbs', '.handlebars', '.ejs', '.pug', '.twig', '.erb', '.haml', '.slim', '.php', '.blade.php', '.heex', '.eex', '.jinja', '.j2', '.tmpl', '.gohtml', '.templ',
]);
const OFF_LIMITS = new Set(['node_modules', '.git', '.tandem', 'dist', 'build', 'out', '.next', '.nuxt', '.astro', '.svelte-kit', '.vercel', '.output', 'coverage', 'vendor']);

/** Run an adapter call with a time limit, so a hanging adapter cannot block later edits. */
export function withTimeout<T>(work: Promise<T> | T, what: string, ms = ADAPTER_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)} seconds`)), ms);
  });
  return Promise.race([Promise.resolve(work), late]).finally(() => clearTimeout(timer));
}

/** Why a patch from an adapter must not be written, or null when it is within the limits. */
export function patchProblem(state: ProjectState, patch: FilePatch, property: string): string | null {
  if (!patch || typeof patch.file !== 'string' || typeof patch.before !== 'string' || typeof patch.after !== 'string') {
    return 'The adapter returned something that is not a patch.';
  }
  const [start, end] = Array.isArray(patch.range) ? patch.range : [NaN, NaN];
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end - start !== patch.before.length) {
    return 'The adapter returned a patch whose position does not fit its text.';
  }
  const parts = patch.file.split(/[\\/]/);
  if (patch.file.startsWith('/') || /^[a-zA-Z]:/.test(patch.file) || parts.includes('..')) return `The adapter tried to write outside the project (${patch.file}).`;
  const blocked = parts.find((p) => OFF_LIMITS.has(p));
  if (blocked) return `The adapter tried to write inside ${blocked}/, which is not source code.`;
  const name = parts[parts.length - 1].toLowerCase();
  if (name.startsWith('.env') || !SOURCE_EXTENSIONS.has(extname(name))) return `The adapter tried to write to ${patch.file}, which is not a markup, style or script file.`;
  let abs: string;
  try {
    abs = state.resolveInside(patch.file);
  } catch (err) {
    return (err as Error).message;
  }
  if (!existsSync(abs) || !statSync(abs).isFile()) return `The adapter pointed at ${patch.file}, which does not exist.`;
  if (patch.before === patch.after) return 'The adapter returned a patch that changes nothing.';
  const limit = property === 'text' ? MAX_TEXT_PATCH_CHARS : MAX_PATCH_CHARS;
  if (patch.before.length > limit || patch.after.length > limit) {
    return `The adapter wanted to replace ${patch.before.length} characters with ${patch.after.length}. One edit may change at most ${limit}.`;
  }
  const lines = (s: string) => s.split('\n').length;
  if (property !== 'text' && (lines(patch.before) > MAX_PATCH_LINES || lines(patch.after) > MAX_PATCH_LINES)) {
    return `The adapter wanted to rewrite more than ${MAX_PATCH_LINES} lines for one setting.`;
  }
  if (readFileSync(abs, 'utf8').slice(start, end) !== patch.before) return `The adapter's patch does not match ${patch.file} at the place it named.`;
  return null;
}
