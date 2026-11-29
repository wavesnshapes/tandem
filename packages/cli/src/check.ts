/** `tandem check`: every setting needs both names, a tooltip and a docs link that resolves. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadProjectAdapters } from '../../daemon/src/adapters.ts';
import { findConstLiteral } from '../../daemon/src/editors.ts';
import { loadDictionary, validateEntries } from '../../dictionary/src/index.ts';

export interface CheckProblem {
  where: string;
  problem: string;
}

export interface CheckResult {
  problems: CheckProblem[];
  checked: { settings: number; editors: number; adapters: number; links: number };
  linksSkipped: boolean;
}

export async function linkResolves(url: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  for (const method of ['HEAD', 'GET']) {
    try {
      const res = await fetcher(url, { method, redirect: 'follow', signal: AbortSignal.timeout(10_000) });
      if (res.ok) return true;
      if (res.status === 404 || res.status === 410) return false;
    } catch {
      // Try the next method.
    }
  }
  return false;
}

export async function check(opts: { root?: string; links?: boolean; fetcher?: typeof fetch }): Promise<CheckResult> {
  const problems: CheckProblem[] = [];
  const docs = new Map<string, string>();
  let settings = 0;
  let editors = 0;
  let adapters = 0;

  // The built-in dictionary plus the project's own entries.
  let entries: any[] = [];
  try {
    entries = loadDictionary(opts.root);
  } catch (err) {
    problems.push({ where: 'dictionary', problem: `could not be read: ${(err as Error).message}` });
  }
  settings += entries.length;
  for (const p of validateEntries(entries)) problems.push({ where: `dictionary: ${p.id}`, problem: p.problem });
  for (const e of entries) if (typeof e.docs === 'string') docs.set(e.docs, `dictionary: ${e.id}`);

  if (opts.root) {
    // Generated editors.
    const dir = join(opts.root, '.tandem', 'editors');
    if (existsSync(dir)) {
      for (const name of readdirSync(dir).sort()) {
        if (!/\.(ya?ml|json)$/.test(name)) continue;
        editors++;
        const where = `.tandem/editors/${name}`;
        let raw: any;
        try {
          raw = parseYaml(readFileSync(join(dir, name), 'utf8'));
        } catch (err) {
          problems.push({ where, problem: `is not valid YAML or JSON: ${(err as Error).message}` });
          continue;
        }
        if (!raw || typeof raw.id !== 'string') problems.push({ where, problem: 'missing "id"' });
        if (!raw || typeof raw.title !== 'string') problems.push({ where, problem: 'missing "title"' });
        if (!raw?.match || (!raw.match.selector && !raw.match.tag)) problems.push({ where, problem: 'missing "match" (a selector or a tag)' });
        if (!raw || !Array.isArray(raw.settings) || raw.settings.length === 0) {
          problems.push({ where, problem: 'has no settings' });
          continue;
        }
        settings += raw.settings.length;
        for (const p of validateEntries(raw.settings)) problems.push({ where: `${where}: ${p.id}`, problem: p.problem });
        for (const s of raw.settings) {
          if (typeof s.docs === 'string') docs.set(s.docs, `${where}: ${s.id}`);
          if (s.binding) {
            if (typeof s.binding.file !== 'string' || typeof s.binding.const !== 'string') {
              problems.push({ where: `${where}: ${s.id}`, problem: 'binding needs "file" and "const"' });
            } else {
              const found = findConstLiteral(opts.root, s.binding.file, s.binding.const);
              if (!found.ok) problems.push({ where: `${where}: ${s.id}`, problem: `binding does not resolve: ${found.reason}` });
            }
          }
        }
      }
    }
    // Project-local adapters.
    const loaded = await loadProjectAdapters(opts.root);
    adapters = loaded.adapters.length + loaded.problems.length;
    for (const p of loaded.problems) problems.push({ where: '.tandem/adapters', problem: p });
  }

  let links = 0;
  if (opts.links !== false) {
    const results = await Promise.all(
      [...docs.entries()].map(async ([url, where]) => ({ url, where, ok: /^https:\/\//.test(url) ? await linkResolves(url, opts.fetcher) : true })),
    );
    for (const r of results) {
      links++;
      if (!r.ok) problems.push({ where: r.where, problem: `docs link does not resolve: ${r.url}` });
    }
  }
  return { problems, checked: { settings, editors, adapters, links }, linksSkipped: opts.links === false };
}
