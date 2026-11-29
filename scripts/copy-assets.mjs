// Copies the files tsc does not emit (browser scripts, dictionary data, skills) into dist/.
import { cpSync, chmodSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const copies = [
  ['packages/overlay/src', 'dist/packages/overlay/src'],
  ['packages/editor/src', 'dist/packages/editor/src'],
  ['packages/dictionary/data', 'dist/packages/dictionary/data'],
  ['skills', 'dist/skills'],
];
for (const [from, to] of copies) {
  cpSync(join(root, from), join(root, to), { recursive: true });
}
const bin = join(root, 'dist/packages/cli/src/main.js');
if (existsSync(bin)) chmodSync(bin, 0o755);
