/**
 * Which project adapters the user has turned on, and how far each is through its trial.
 *
 * An adapter is code that runs on the user's computer. A project can arrive with one
 * already in it (a cloned repository), so nothing in `.tandem/adapters/` runs until the
 * user says so, and it is asked again whenever the adapter's files change. The record
 * lives in the user's home folder, never in the project, so a repository cannot ship
 * its own approval.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { tandemHome } from './xerj.ts';

/** A new or changed adapter shows its first writes for approval before they happen. */
export const TRIAL_WRITES = 5;

export interface TrustRecord {
  hash: string;
  trustedAt: string;
  /** Writes the user approved that then showed correctly on the page. */
  goodWrites: number;
}

type Store = Record<string, Record<string, TrustRecord>>;

function storePath(): string {
  return join(tandemHome(), 'adapters.json');
}

function readStore(): Store {
  try {
    const data = JSON.parse(readFileSync(storePath(), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function writeStore(store: Store): void {
  mkdirSync(tandemHome(), { recursive: true });
  writeFileSync(storePath(), JSON.stringify(store, null, 2) + '\n');
}

/** A fingerprint of every file of an adapter. Any change to its code or its tests changes it. */
export function adapterHash(dir: string): string {
  const hash = createHash('sha256');
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      if (name === 'node_modules' || name === '.DS_Store') continue;
      const abs = join(d, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else {
        hash.update(relative(dir, abs).split(sep).join('/') + '\0');
        hash.update(readFileSync(abs));
        hash.update('\0');
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return hash.digest('hex');
}

export function trustRecord(root: string, id: string): TrustRecord | null {
  return readStore()[root]?.[id] ?? null;
}

export function isTrusted(root: string, id: string, hash: string): boolean {
  return trustRecord(root, id)?.hash === hash;
}

/** The user turned this exact version of the adapter on. Its trial starts over. */
export function trustAdapter(root: string, id: string, hash: string): TrustRecord {
  const store = readStore();
  const record: TrustRecord = { hash, trustedAt: new Date().toISOString(), goodWrites: 0 };
  (store[root] ??= {})[id] = record;
  writeStore(store);
  return record;
}

export function trialRemaining(root: string, id: string): number {
  const r = trustRecord(root, id);
  return r ? Math.max(0, TRIAL_WRITES - r.goodWrites) : TRIAL_WRITES;
}

/** A write showed correctly on the page (`good`), or had to be undone. A bad write starts the trial over. */
export function recordWrite(root: string, id: string, good: boolean): void {
  const store = readStore();
  const r = store[root]?.[id];
  if (!r) return;
  r.goodWrites = good ? r.goodWrites + 1 : 0;
  writeStore(store);
}
