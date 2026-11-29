/**
 * The xerj sidecar: download, verify, start, stop, and the memory mirror.
 *
 * Every fact used here is recorded with its source in docs/PHASE-0-FINDINGS.md.
 * The sidecar is best effort: when it cannot start, Tandem keeps working from the
 * files in `.tandem/state/` and says so.
 */
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const XERJ_VERSION = '1.0.0-rc.105';

/** SHA-256 of each release archive, copied from the `.sha256` files published beside them. */
export const XERJ_ASSETS: Record<string, { target: string; ext: 'tar.gz' | 'zip'; sha256: string }> = {
  'linux-x64': { target: 'x86_64-unknown-linux-musl', ext: 'tar.gz', sha256: '52917124e506d9d25eaa0d8386c094f18a599fdd29a17b8c7c0bb2dd9ba21144' },
  'linux-arm64': { target: 'aarch64-unknown-linux-musl', ext: 'tar.gz', sha256: '691f1bab98cf35ecca1ccc658cec81ffc195e6bb7c363c92c38c11d0bea6c027' },
  'darwin-x64': { target: 'x86_64-apple-darwin', ext: 'tar.gz', sha256: '333563556786272f14763255f2db70f6cac19763205e362397ae2e688ecec1e9' },
  'darwin-arm64': { target: 'aarch64-apple-darwin', ext: 'tar.gz', sha256: '2eb5834b859bdbeef39122f53a260007ec60f444927deddfd0dd7f6451d4ce15' },
  'win32-x64': { target: 'x86_64-pc-windows-msvc', ext: 'zip', sha256: 'f478ac4d7b2f10602445d987ddd20ab1451edb80d36e732068dc533f5e3b86ca' },
  'win32-arm64': { target: 'aarch64-pc-windows-msvc', ext: 'zip', sha256: '549b5b6d268c12f595c0b7fda65f291e2500144382e8dc508b33bc51f25ea46d' },
};

export function tandemHome(): string {
  return process.env.TANDEM_HOME || join(homedir(), '.tandem');
}

export function assetFor(platform = process.platform, arch = process.arch) {
  const asset = XERJ_ASSETS[`${platform}-${arch}`];
  if (!asset) return null;
  const name = `xerj-${XERJ_VERSION}-${asset.target}.${asset.ext}`;
  return {
    ...asset,
    name,
    url: `https://github.com/xerj-org/xerj/releases/download/v${XERJ_VERSION}/${name}`,
  };
}

export function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Refuse an archive whose digest is not the pinned one. */
export function verifyArchive(data: Uint8Array, expected: string): void {
  const actual = sha256(data);
  if (actual !== expected) {
    throw new Error(`The xerj download does not match its pinned checksum (expected ${expected}, got ${actual}). Nothing was installed.`);
  }
}

function findBinary(dir: string): string | null {
  const want = process.platform === 'win32' ? 'xerj.exe' : 'xerj';
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, name.name);
    if (name.isDirectory()) {
      const inner = findBinary(abs);
      if (inner) return inner;
    } else if (name.name === want) {
      return abs;
    }
  }
  return null;
}

/**
 * Make sure the pinned xerj binary is on this machine and return its path.
 * `TANDEM_XERJ_BIN` points at an existing binary and skips the download.
 */
export async function ensureXerjBinary(log: (line: string) => void = () => {}): Promise<string> {
  if (process.env.TANDEM_XERJ_BIN) return process.env.TANDEM_XERJ_BIN;
  const asset = assetFor();
  if (!asset) throw new Error(`xerj has no release for ${process.platform} ${process.arch}.`);
  const dir = join(tandemHome(), 'xerj', XERJ_VERSION);
  if (existsSync(dir)) {
    const found = findBinary(dir);
    if (found) return found;
  }
  log(`Downloading xerj ${XERJ_VERSION} (first run only).`);
  const res = await fetch(asset.url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Downloading xerj failed with HTTP ${res.status}.`);
  const data = new Uint8Array(await res.arrayBuffer());
  verifyArchive(data, asset.sha256);
  const tmp = `${dir}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const archive = join(tmp, asset.name);
  writeFileSync(archive, data);
  // bsdtar (Windows 10 and later, macOS) and GNU tar both unpack these archives.
  const untar = spawnSync('tar', ['-xf', archive, '-C', tmp], { stdio: 'ignore' });
  if (untar.status !== 0) throw new Error('Unpacking xerj failed. The `tar` command is needed.');
  rmSync(archive);
  rmSync(dir, { recursive: true, force: true });
  renameSync(tmp, dir);
  const bin = findBinary(dir);
  if (!bin) throw new Error('The xerj archive did not contain the xerj binary.');
  if (process.platform !== 'win32') chmodSync(bin, 0o755);
  return bin;
}

export function projectSlug(root: string): string {
  const name = root.replace(/\\/g, '/').replace(/\/$/, '').split('/').pop() || 'project';
  const clean = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
  return `${clean}-${createHash('sha256').update(root).digest('hex').slice(0, 8)}`;
}

export interface XerjHandle {
  url: string;
  namespace: string;
  stop(): Promise<void>;
}

async function waitForHttp(url: string, ms: number, alive: () => boolean): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive()) return false;
    try {
      await fetch(url, { signal: AbortSignal.timeout(1000) });
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return false;
}

/**
 * Start xerj for one project: its own port and its own data directory, bound to
 * loopback (xerj's default), with no reranking key so no text leaves the machine.
 */
export async function startXerj(opts: { root: string; port: number; log?: (line: string) => void; startTimeoutMs?: number }): Promise<XerjHandle> {
  const log = opts.log ?? (() => {});
  const bin = await ensureXerjBinary(log);
  const slug = projectSlug(opts.root);
  const dataDir = join(tandemHome(), 'xerj-data', slug);
  mkdirSync(dataDir, { recursive: true });
  // Reranking is the one xerj feature that sends text to another service. It needs a
  // provider key, so the key is kept out of the sidecar's environment.
  const env: NodeJS.ProcessEnv = { ...process.env, XERJ_DISABLE_FEEDBACK: 'true' };
  delete env.TYPESAFE_API_KEY;
  delete env.TYPESAFE_ENDPOINT;
  const child: ChildProcess = spawn(bin, ['--insecure', '--port', String(opts.port), '--data-dir', dataDir], {
    stdio: ['ignore', 'ignore', 'ignore'],
    env,
  });
  let alive = true;
  child.on('exit', () => (alive = false));
  child.on('error', () => (alive = false));
  const url = `http://127.0.0.1:${opts.port}`;
  const up = await waitForHttp(url, opts.startTimeoutMs ?? 20000, () => alive);
  if (!up) {
    if (alive) child.kill();
    throw new Error('xerj did not start.');
  }
  return {
    url,
    namespace: `tandem-${slug}`,
    stop: () =>
      new Promise<void>((resolve) => {
        if (!alive) return resolve();
        const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill('SIGTERM');
      }),
  };
}

/** Writes Tandem records into xerj's agent memory (`POST /_memory/{namespace}`). */
export class XerjMemory {
  url: string;
  namespace: string;
  constructor(url: string, namespace: string) {
    this.url = url;
    this.namespace = namespace;
  }

  async store(id: string, text: string, metadata: Record<string, unknown>): Promise<boolean> {
    try {
      const res = await fetch(`${this.url}/_memory/${encodeURIComponent(this.namespace)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, text, metadata }),
        signal: AbortSignal.timeout(3000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async list(): Promise<any | null> {
    try {
      const res = await fetch(`${this.url}/_memory/${encodeURIComponent(this.namespace)}`, { signal: AbortSignal.timeout(3000) });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }
}

/** One readable line per record, so recall by text finds it. */
export function describeRecord(kind: string, record: any): string {
  if (kind === 'edit') {
    const where = record.target?.source ? ` in ${record.target.source.file}:${record.target.source.line}` : '';
    const shared = record.change.shared ? ` for the whole site (${record.change.shared.name ?? record.change.shared.selector})` : '';
    return `Tandem edit ${record.id}: the user changed ${record.change.property} from "${record.change.from}" to "${record.change.to}"${shared} on ${record.target.selector}${where}. Status: ${record.status}.`;
  }
  if (kind === 'request') {
    const what = record.change ? `${record.change.property} from "${record.change.from}" to "${record.change.to}"` : record.type;
    return `Tandem request ${record.id} (${record.type}): ${what} on ${record.target?.selector ?? 'the project'}. Status: ${record.status}.`;
  }
  if (kind === 'selection') {
    const where = record?.source ? ` (${record.source.file}:${record.source.line})` : '';
    return record ? `Tandem selection: the user selected ${record.element.selector}${where}.` : 'Tandem selection: nothing is selected.';
  }
  return `Tandem ${kind}.`;
}

export function readLicenseNotice(): string {
  return [
    `Tandem's shared memory and search are powered by xerj (https://github.com/xerj-org/xerj), by the XERJ Authors.`,
    `Tandem downloads the unmodified xerj ${XERJ_VERSION} release from the xerj project's GitHub releases and checks its checksum.`,
    'The xerj engine source is licensed under the Apache License 2.0. Its LICENSE file ships inside the downloaded archive,',
    'and its NOTICE file is at https://github.com/xerj-org/xerj/blob/main/NOTICE.',
    'xerj release binaries also contain proprietary model code (XERJ Query-1) from the xerj project.',
    'It is off unless xerj is started with --facts-model-dir, and Tandem does not start it that way.',
  ].join('\n');
}
