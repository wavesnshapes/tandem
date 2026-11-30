/** Picks the active adapter: a built-in one, or one the agent built in `.tandem/adapters/`. */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Adapter, ProjectInfo } from '../../adapter-kit/src/index.ts';
import { runAdapterCases } from './adapter-cases.ts';
import { withTimeout } from './guard.ts';
import { adapterHash, isTrusted, trustRecord } from './trust.ts';
import { reactTailwind } from '../../../adapters/react-tailwind/src/index.ts';

export const BUILT_IN: Adapter[] = [reactTailwind];

const SKIP = new Set(['node_modules', 'dist', 'build', '.git', '.next', '.tandem', 'out', 'coverage']);

export function readProjectInfo(root: string): ProjectInfo {
  let packageJson: Record<string, any> | null = null;
  try {
    packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  } catch {
    packageJson = null;
  }
  const dependencies = Object.keys({ ...(packageJson?.dependencies ?? {}), ...(packageJson?.devDependencies ?? {}) });
  const files: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (files.length >= 2000 || depth > 6) return;
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (SKIP.has(name)) continue;
      const abs = join(dir, name);
      try {
        if (statSync(abs).isDirectory()) walk(abs, depth + 1);
        else files.push(relative(root, abs).split(sep).join('/'));
      } catch {
        // Unreadable entries are skipped.
      }
    }
  };
  walk(root, 0);
  return { root, packageJson, dependencies, files };
}

export function isAdapter(x: any): x is Adapter {
  return !!x && typeof x.name === 'string' && ['detect', 'locate', 'canApply', 'apply'].every((m) => typeof x[m] === 'function');
}

export interface LocalAdapter {
  /** The folder name under `.tandem/adapters/`. This is what the user turns on. */
  id: string;
  dir: string;
  file: string;
  /** Fingerprint of all its files. */
  hash: string;
}

export interface WaitingAdapter {
  id: string;
  /** True when the user turned an earlier version on and the files changed since. */
  changed: boolean;
}

export interface LoadedAdapters {
  adapters: { adapter: Adapter; local: LocalAdapter }[];
  /** Adapters that are off, each with the reason. */
  problems: string[];
  /** Adapters that run only after the user turns them on. */
  waiting: WaitingAdapter[];
}

/** The adapters saved in the project, found without running any of their code. */
export function listProjectAdapters(root: string): { found: LocalAdapter[]; problems: string[] } {
  const base = join(root, '.tandem', 'adapters');
  const found: LocalAdapter[] = [];
  const problems: string[] = [];
  if (!existsSync(base)) return { found, problems };
  for (const name of readdirSync(base).sort()) {
    const dir = join(base, name);
    if (!statSync(dir).isDirectory()) {
      if (/\.m?js$/.test(name)) problems.push(`.tandem/adapters/${name} is a single file. Move it to .tandem/adapters/<name>/index.mjs and add cases.json beside it.`);
      continue;
    }
    const file = join(dir, 'index.mjs');
    if (!existsSync(file)) continue;
    found.push({ id: name, dir, file, hash: adapterHash(dir) });
  }
  return { found, problems };
}

/**
 * Load the project's adapters. Each is an ES module whose default export is an Adapter,
 * with its tests in cases.json. With `requireTrust`, an adapter the user has not turned on
 * is not run at all. An adapter whose cases fail stays off.
 */
export async function loadProjectAdapters(root: string, opts: { requireTrust?: boolean } = {}): Promise<LoadedAdapters> {
  const { found, problems } = listProjectAdapters(root);
  const adapters: LoadedAdapters['adapters'] = [];
  const waiting: WaitingAdapter[] = [];
  for (const local of found) {
    const where = relative(root, local.dir).split(sep).join('/');
    if (opts.requireTrust && !isTrusted(root, local.id, local.hash)) {
      waiting.push({ id: local.id, changed: !!trustRecord(root, local.id) });
      continue;
    }
    try {
      const mod = await withTimeout(import(pathToFileURL(local.file).href + `?t=${local.hash.slice(0, 16)}`), `${where} loading`);
      const adapter = mod.default ?? mod.adapter;
      if (!isAdapter(adapter)) {
        problems.push(`${where}/index.mjs does not export an adapter (name, detect, locate, canApply, apply).`);
        continue;
      }
      const cases = await runAdapterCases(adapter, local.dir);
      if (cases.problems.length) {
        for (const p of cases.problems) problems.push(`${where}: ${p}`);
        continue;
      }
      adapters.push({ adapter, local });
    } catch (err) {
      problems.push(`${where} failed to load: ${(err as Error).message}`);
    }
  }
  return { adapters, problems, waiting };
}

export interface Picked {
  adapter: Adapter | null;
  /** Set when the active adapter is one saved in the project. */
  local: LocalAdapter | null;
  waiting: WaitingAdapter[];
  problems: string[];
}

/** The adapter most sure about this project, among built-in ones and those the user turned on. Project adapters win ties. */
export async function pickAdapterDetailed(root: string): Promise<Picked> {
  const info = readProjectInfo(root);
  const loaded = await loadProjectAdapters(root, { requireTrust: true });
  const rank = { none: 0, low: 1, high: 2 } as const;
  let best: Adapter | null = null;
  let bestLocal: LocalAdapter | null = null;
  let bestRank = 0;
  const candidates: { adapter: Adapter; local: LocalAdapter | null }[] = [...loaded.adapters, ...BUILT_IN.map((adapter) => ({ adapter, local: null }))];
  for (const { adapter, local } of candidates) {
    try {
      const r = rank[await withTimeout(adapter.detect(info), `${adapter.name} detect`)] ?? 0;
      if (r > bestRank) {
        best = adapter;
        bestLocal = local;
        bestRank = r;
      }
    } catch {
      // An adapter that fails to detect is not used.
    }
  }
  return { adapter: best, local: bestLocal, waiting: loaded.waiting, problems: loaded.problems };
}

export async function pickAdapter(root: string): Promise<Adapter | null> {
  return (await pickAdapterDetailed(root)).adapter;
}
