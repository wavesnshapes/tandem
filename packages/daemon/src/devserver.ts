/** Starts the project's own dev server (or a small static server) and finds where it listens. */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { extname, join, normalize } from 'node:path';

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

function canConnect(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(500, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** Wait until something listens on the port. Dev servers bind IPv4 or IPv6 loopback, so both are tried. */
export async function waitForPort(port: number, ms: number, alive: () => boolean = () => true): Promise<string | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    for (const host of ['127.0.0.1', '::1']) {
      if (await canConnect(host, port)) return host;
    }
    if (!alive()) return null;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

/** The flags that make a known dev tool listen on a chosen port. */
export function portArgs(devTool: string, port: number): string[] {
  switch (devTool) {
    case 'vite':
      return ['--port', String(port), '--strictPort'];
    case 'astro':
      return ['--port', String(port)];
    case 'next':
      return ['-p', String(port)];
    default:
      return [];
  }
}

export interface DevServer {
  host: string;
  port: number;
  stop(): Promise<void>;
}

export interface DevCommand {
  command: string;
  devTool: string;
  packageManager: string;
  /** A fixed port from the config, when the project cannot be told which port to use. */
  port: number | null;
}

/** Build the full command line. `npm run dev` needs "--" before extra flags. */
export function buildCommand(dev: DevCommand, port: number): string {
  const extra = portArgs(dev.devTool, port);
  if (extra.length === 0) return dev.command;
  const viaScript = /^(npm|pnpm|yarn|bun) run /.test(dev.command);
  const needsDashes = viaScript && dev.command.startsWith('npm ');
  return `${dev.command}${needsDashes ? ' --' : ''} ${extra.join(' ')}`;
}

export async function startDevCommand(root: string, dev: DevCommand, log: (line: string) => void): Promise<DevServer> {
  const port = dev.port ?? (await freePort());
  const command = buildCommand(dev, port);
  log(`Starting the dev server: ${command}`);
  const child: ChildProcess = spawn(command, {
    cwd: root,
    shell: true,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), BROWSER: 'none', FORCE_COLOR: '0' },
  });
  let alive = true;
  let tail = '';
  const keep = (chunk: Buffer) => {
    tail = (tail + chunk.toString()).slice(-2000);
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  child.on('exit', () => (alive = false));
  child.on('error', () => (alive = false));

  const stop = () =>
    new Promise<void>((resolve) => {
      if (!alive || child.pid === undefined) return resolve();
      const kill = (signal: NodeJS.Signals) => {
        try {
          if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']);
          else process.kill(-child.pid!, signal);
        } catch {
          // Already gone.
        }
      };
      const timer = setTimeout(() => kill('SIGKILL'), 4000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      kill('SIGTERM');
    });

  const host = await waitForPort(port, 90_000, () => alive);
  if (!host) {
    await stop();
    throw new Error(
      `The dev server did not start listening on port ${port}.\n` +
        (tail.trim() ? `Its last output:\n${tail.trim()}` : 'It printed nothing.') +
        '\nIf it uses a fixed port, set "dev.port" in .tandem/config.json.',
    );
  }
  return { host, port, stop };
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

/** A plain file server for projects that have no dev server of their own. */
export async function startStaticServer(root: string): Promise<DevServer> {
  const server = http.createServer((req, res) => {
    let path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    let file = normalize(join(root, path));
    if (!file.startsWith(root) || path.split('/').some((part) => part.startsWith('.') && part.length > 1)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file)) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    host: '127.0.0.1',
    port,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
