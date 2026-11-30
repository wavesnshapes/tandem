import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ElementSnapshot } from '../packages/adapter-kit/src/index.ts';

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
export const cliPath = join(repoRoot, 'packages/cli/src/main.ts');

const made: string[] = [];

// Adapter approvals are kept in the user's home folder. Tests get their own.
process.env.TANDEM_HOME ??= mkdtempSync(join(tmpdir(), 'tandem-home-'));

export function tempDir(prefix = 'tandem-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

/** A private copy of a sample app, so tests never change the repo. */
export function copyExample(name: string): string {
  const dir = tempDir(`tandem-${name}-`);
  cpSync(join(repoRoot, 'examples', name), dir, {
    recursive: true,
    filter: (src) => !src.includes('node_modules') && !src.includes(`${name}/.tandem`),
  });
  return dir;
}

export function cleanup(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function el(partial: Partial<ElementSnapshot> & { tag: string }): ElementSnapshot {
  return {
    selector: partial.selector ?? partial.tag,
    classes: [],
    text: null,
    html: `<${partial.tag}>`,
    ...partial,
  };
}
