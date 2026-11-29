// Builds the Claude Desktop extension: build/tandem.mcpb (run `npm run build` first, or use `npm run pack:extension`).
// A .mcpb file is a zip with manifest.json at its root, the server code, and its node_modules.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const stage = join(root, 'build', 'extension');
const out = join(root, 'build', 'tandem.mcpb');
if (!existsSync(join(root, 'dist/packages/extension/src/server.js'))) throw new Error('Run `npm run build` first.');

rmSync(stage, { recursive: true, force: true });
rmSync(out, { force: true });
mkdirSync(stage, { recursive: true });

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(root, 'packages/extension/manifest.json'), 'utf8'));
manifest.version = pkg.version;
writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'tandem-extension', version: pkg.version, private: true, type: 'module' }, null, 2) + '\n');
cpSync(join(root, 'dist'), join(stage, 'dist'), { recursive: true });
for (const f of ['README.md', 'LICENSE', 'NOTICE']) if (existsSync(join(root, f))) cpSync(join(root, f), join(stage, f));

// Runtime dependencies. From typescript only the compiler API is used, so the command-line tools and translations stay out.
cpSync(join(root, 'node_modules/yaml'), join(stage, 'node_modules/yaml'), {
  recursive: true,
  filter: (src) => !src.includes(`${join('yaml', 'browser')}`),
});
const ts = join(root, 'node_modules/typescript');
mkdirSync(join(stage, 'node_modules/typescript/lib'), { recursive: true });
for (const f of ['package.json', 'LICENSE.txt', 'ThirdPartyNoticeText.txt', 'lib/typescript.js']) {
  if (existsSync(join(ts, f))) cpSync(join(ts, f), join(stage, 'node_modules/typescript', f));
}

// The server must start from the staged copy alone, with nothing resolved from the repo.
const hello = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n';
const answer = execFileSync(process.execPath, [join(stage, manifest.server.entry_point)], { input: hello, encoding: 'utf8', cwd: stage });
const tools = JSON.parse(answer.trim().split('\n')[0]).result.tools.map((t) => t.name);
const declared = manifest.tools.map((t) => t.name);
if (JSON.stringify(tools) !== JSON.stringify(declared)) throw new Error(`manifest.json lists ${declared} but the server offers ${tools}.`);

execFileSync('zip', ['-q', '-r', '-X', out, '.'], { cwd: stage, stdio: 'inherit' });
console.log(`Wrote ${out} (${(statSync(out).size / 1e6).toFixed(1)} MB) with ${tools.length} tools.`);
