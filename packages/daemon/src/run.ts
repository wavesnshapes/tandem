/** `tandem dev`: start the xerj sidecar, the project's dev server and the proxy, and stop all three cleanly. */
import { pickAdapterDetailed } from './adapters.ts';
import { startDevCommand, startStaticServer } from './devserver.ts';
import type { DevServer } from './devserver.ts';
import { createDaemon, PREFIX } from './server.ts';
import { readConfig } from './state.ts';
import { startXerj, XerjMemory } from './xerj.ts';
import type { XerjHandle } from './xerj.ts';

export interface RunOptions {
  root: string;
  log?: (line: string) => void;
  /** Overrides the config, used by tests and by `tandem dev --no-xerj`. */
  xerj?: boolean;
  proxyPort?: number;
}

export interface Running {
  url: string;
  editorUrl: string;
  port: number;
  adapter: string | null;
  xerj: boolean;
  notices: string[];
  stop(): Promise<void>;
}

export async function runDaemon(opts: RunOptions): Promise<Running> {
  const log = opts.log ?? (() => {});
  const config = readConfig(opts.root);
  if (!config) throw new Error('This project has no .tandem/config.json yet. Run `tandem init` first.');
  const notices: string[] = [];

  // 1. The xerj sidecar. Tandem keeps working from its own files when it is unavailable.
  let xerj: XerjHandle | null = null;
  const wantXerj = opts.xerj ?? (config.xerj?.enabled !== false && process.env.TANDEM_XERJ !== 'off');
  if (wantXerj) {
    try {
      xerj = await startXerj({ root: opts.root, port: config.ports.xerj, log });
      log(`Shared memory is powered by xerj (https://github.com/xerj-org/xerj), running on ${xerj.url}.`);
    } catch (err) {
      const notice = `xerj is not running (${(err as Error).message}) Shared state stays in .tandem/state/ files.`;
      notices.push(notice);
      log(notice);
    }
  }

  // 2. The project's dev server.
  let dev: DevServer;
  try {
    dev = config.dev.command
      ? await startDevCommand(
          opts.root,
          { command: config.dev.command, devTool: config.stack.devTool, packageManager: config.stack.packageManager, port: config.dev.port },
          log,
        )
      : await startStaticServer(opts.root);
  } catch (err) {
    if (xerj) await xerj.stop();
    throw err;
  }

  // 3. The proxy, with the editor and the local API.
  const picked = await pickAdapterDetailed(opts.root);
  const adapter = picked.adapter;
  const daemon = createDaemon({
    root: opts.root,
    target: { host: dev.host, port: dev.port },
    adapter,
    adapters: picked,
    repick: () => pickAdapterDetailed(opts.root),
    xerj: xerj ? new XerjMemory(xerj.url, xerj.namespace) : null,
    notices,
  });
  let port: number;
  try {
    port = await daemon.listen(opts.proxyPort ?? config.ports.proxy);
  } catch (err) {
    await dev.stop();
    if (xerj) await xerj.stop();
    throw err;
  }
  const url = `http://localhost:${port}`;
  daemon.state.writeDaemonInfo({
    pid: process.pid,
    url,
    editorUrl: `${url}${PREFIX}/`,
    port,
    devServerPort: dev.port,
    xerj: xerj ? { url: xerj.url, namespace: xerj.namespace } : null,
    adapter: adapter?.name ?? null,
    started: new Date().toISOString(),
  });

  let stopped = false;
  return {
    url,
    editorUrl: `${url}${PREFIX}/`,
    port,
    adapter: adapter?.name ?? null,
    xerj: !!xerj,
    notices,
    async stop() {
      if (stopped) return;
      stopped = true;
      daemon.state.writeDaemonInfo(null);
      await daemon.close();
      await dev.stop();
      if (xerj) await xerj.stop();
    },
  };
}
