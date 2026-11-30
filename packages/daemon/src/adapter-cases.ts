/**
 * The tests every project adapter must carry: `.tandem/adapters/<name>/cases.json`.
 *
 * Each case is a tiny project, an element and a change, with what must happen: an exact
 * result, or a refusal. `tandem check` runs them, and Tandem runs them again before it
 * turns an adapter on. An adapter with no cases, or with a failing case, stays off.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Adapter, AdapterCaseResult, Change, ElementSnapshot } from '../../adapter-kit/src/index.ts';
import { runAdapterCase } from '../../adapter-kit/src/index.ts';
import { patchProblem, withTimeout } from './guard.ts';
import { ProjectState } from './state.ts';

export interface StoredCase {
  name: string;
  files: Record<string, string>;
  target: ElementSnapshot;
  change: Change;
  expect:
    | { refuse: true }
    /** The whole file after the edit, or the one replacement that must be the only difference. */
    | { file: string; after?: string; replace?: [string, string] };
}

export const MIN_APPLY_CASES = 2;
export const MIN_REFUSE_CASES = 2;

function shapeProblem(c: any, i: number): string | null {
  const where = `case ${i + 1}${c && typeof c.name === 'string' ? ` ("${c.name}")` : ''}`;
  if (!c || typeof c !== 'object') return `${where} is not an object.`;
  if (typeof c.name !== 'string' || !c.name.trim()) return `${where} needs a "name" that says what it proves.`;
  if (!c.files || typeof c.files !== 'object' || Object.values(c.files).some((v) => typeof v !== 'string')) return `${where} needs "files" (path to file text).`;
  if (!c.target || typeof c.target.selector !== 'string' || typeof c.target.tag !== 'string') return `${where} needs a "target" element snapshot.`;
  if (!c.change || typeof c.change.property !== 'string' || typeof c.change.to !== 'string') return `${where} needs a "change" with property, from and to.`;
  const e = c.expect;
  if (!e || typeof e !== 'object') return `${where} needs "expect".`;
  if (e.refuse === true) return null;
  if (typeof e.file !== 'string' || !(e.file in c.files)) return `${where}: expect.file must be one of the case's files.`;
  const hasAfter = typeof e.after === 'string';
  const hasReplace = Array.isArray(e.replace) && e.replace.length === 2 && e.replace.every((s: unknown) => typeof s === 'string');
  if (hasAfter === hasReplace) return `${where}: expect needs either "after" (the whole file) or "replace" ([before, after]).`;
  return null;
}

/** Run an adapter's cases. Returns one sentence per problem, and how many cases ran. */
export async function runAdapterCases(adapter: Adapter, dir: string): Promise<{ problems: string[]; ran: number }> {
  const file = join(dir, 'cases.json');
  if (!existsSync(file)) return { problems: ['It has no cases.json, so nothing shows that it writes correctly.'], ran: 0 };
  let cases: StoredCase[];
  try {
    cases = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    return { problems: [`cases.json is not valid JSON: ${(err as Error).message}`], ran: 0 };
  }
  if (!Array.isArray(cases)) return { problems: ['cases.json must be a list of cases.'], ran: 0 };

  const problems: string[] = [];
  for (const [i, c] of cases.entries()) {
    const p = shapeProblem(c, i);
    if (p) problems.push(p);
  }
  if (problems.length) return { problems, ran: 0 };
  const applies = cases.filter((c) => !('refuse' in c.expect)).length;
  const refusals = cases.length - applies;
  if (applies < MIN_APPLY_CASES) problems.push(`It needs at least ${MIN_APPLY_CASES} cases that apply an edit, and has ${applies}.`);
  if (refusals < MIN_REFUSE_CASES) problems.push(`It needs at least ${MIN_REFUSE_CASES} cases that must be refused (for example an element that appears twice), and has ${refusals}.`);

  let ran = 0;
  for (const c of cases) {
    const root = mkdtempSync(join(tmpdir(), 'tandem-case-'));
    try {
      let result: AdapterCaseResult;
      try {
        result = await withTimeout(runAdapterCase(adapter, root, c), `Case "${c.name}"`);
      } catch (err) {
        problems.push(`Case "${c.name}" failed: ${(err as Error).message}`);
        continue;
      }
      ran++;
      if ('refuse' in c.expect) {
        if (result.patch) problems.push(`Case "${c.name}" must be refused, but the adapter wrote ${JSON.stringify(result.patch.after.slice(0, 60))} to ${result.patch.file}.`);
        continue;
      }
      if (!result.patch || result.output === null) {
        problems.push(`Case "${c.name}" must apply, but the adapter refused (${result.applicable.reason ?? 'no reason given'}).`);
        continue;
      }
      // The same limits the core enforces on a real write. The files of the case are on disk in `root`.
      const limit = patchProblem(new ProjectState(root), result.patch, c.change.property);
      if (limit) {
        problems.push(`Case "${c.name}": ${limit}`);
        continue;
      }
      const input = c.files[c.expect.file];
      let want: string;
      if (c.expect.after !== undefined) want = c.expect.after;
      else {
        const [before, after] = c.expect.replace!;
        if (input.split(before).length !== 2) {
          problems.push(`Case "${c.name}": expect.replace[0] must appear exactly once in ${c.expect.file}.`);
          continue;
        }
        want = input.replace(before, () => after);
      }
      if (result.patch.file !== c.expect.file) problems.push(`Case "${c.name}" changed ${result.patch.file}, not ${c.expect.file}.`);
      else if (result.output !== want) {
        problems.push(`Case "${c.name}" produced the wrong file. It removed ${JSON.stringify(result.diff?.removed.slice(0, 80))} and added ${JSON.stringify(result.diff?.added.slice(0, 80))}.`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  return { problems, ran };
}
