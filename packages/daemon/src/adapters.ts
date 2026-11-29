/** Picks the active adapter: a built-in one, or one the agent built in `.tandem/adapters/`. */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Adapter, ProjectInfo } from '../../adapter-kit/src/index.ts';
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

/** Adapters saved in the project. Each is an ES module whose default export is an Adapter. */
export async function loadProjectAdapters(root: string): Promise<{ adapters: Adapter[]; problems: string[] }> {
  const dir = join(root, '.tandem', 'adapters');
  const adapters: Adapter[] = [];
  const problems: string[] = [];
  if (!existsSync(dir)) return { adapters, problems };
  for (const name of readdirSync(dir).sort()) {
    let file = join(dir, name);
    if (statSync(file).isDirectory()) file = join(file, 'index.mjs');
    else if (!/\.m?js$/.test(name)) continue;
    if (!existsSync(file)) continue;
    try {
      const mod = await import(pathToFileURL(file).href + `?t=${statSync(file).mtimeMs}`);
      const adapter = mod.default ?? mod.adapter;
      if (isAdapter(adapter)) adapters.push(adapter);
      else problems.push(`${relative(root, file)} does not export an adapter (name, detect, locate, canApply, apply).`);
    } catch (err) {
      problems.push(`${relative(root, file)} failed to load: ${(err as Error).message}`);
    }
  }
  return { adapters, problems };
}

/** The adapter most sure about this project. Project-local adapters win ties. */
export async function pickAdapter(root: string): Promise<Adapter | null> {
  const info = readProjectInfo(root);
  const local = (await loadProjectAdapters(root)).adapters;
  const rank = { none: 0, low: 1, high: 2 } as const;
  let best: Adapter | null = null;
  let bestRank = 0;
  for (const adapter of [...local, ...BUILT_IN]) {
    try {
      const r = rank[await adapter.detect(info)] ?? 0;
      if (r > bestRank) {
        best = adapter;
        bestRank = r;
      }
    } catch {
      // An adapter that fails to detect is not used.
    }
  }
  return best;
}
