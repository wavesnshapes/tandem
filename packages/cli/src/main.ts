#!/usr/bin/env node
/** The `tandem` command. */
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveMcp } from '../../daemon/src/mcp.ts';
import { runDaemon } from '../../daemon/src/run.ts';
import { ProjectState, readConfig } from '../../daemon/src/state.ts';
import { readLicenseNotice } from '../../daemon/src/xerj.ts';
import { check } from './check.ts';
import { init } from './init.ts';

const HELP = `tandem: a visual editing layer for AI-coded projects

Usage:
  tandem init      Detect the stack, create .tandem/, connect your agent
  tandem dev       Start your dev server behind the Tandem proxy
  tandem open      Open the editor window
  tandem check     Verify tooltips, docs links, generated editors and adapters
  tandem status    Show the detected stack, adapter, support level and pending requests
  tandem mcp       Run Tandem's MCP server on stdio (your agent harness starts this)
  tandem notice    Show the credit and license notice for xerj

Options:
  --project <dir>  The project folder (default: the current folder)
  --no-xerj        (dev) Do not start the xerj sidecar
  --port <n>       (dev) Port for the Tandem proxy
  --offline        (check) Skip resolving docs links
  --print          (open) Print the editor address and do not open a browser
`;

interface Args {
  command: string;
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: string[]): Args {
  const flags: Record<string, string | boolean> = {};
  let command = '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if ((key === 'project' || key === 'port') && argv[i + 1] !== undefined) flags[key] = argv[++i];
      else flags[key] = true;
    } else if (!command) {
      command = a;
    }
  }
  return { command, flags };
}

function openInBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true });
  child.on('error', () => console.log(`Could not open a browser. Open this address yourself: ${url}`));
  child.unref();
}

const LEVELS: Record<number, string> = {
  1: 'Level 1, select and inspect',
  2: 'Level 2, edits land through your agent',
  3: 'Level 3, instant writeback',
};

export async function main(argv: string[]): Promise<number> {
  const { command, flags } = parseArgs(argv);
  const root = resolve(typeof flags.project === 'string' ? flags.project : process.cwd());
  const cliPath = realpathSync(fileURLToPath(import.meta.url));

  switch (command) {
    case 'init': {
      const result = await init({ root, cliPath });
      console.log('Tandem looked at this project and found:');
      for (const f of result.findings) console.log(`  ${f}`);
      console.log('\nAgent connections:');
      for (const r of result.registrations) console.log(`  ${r.harness}: ${r.result} (${r.path})`);
      console.log('\nFiles written:');
      for (const w of result.written) console.log(`  ${w}`);
      console.log('\nNext: run `tandem dev`, then `tandem open`. Restart your agent app so it picks up the new connection.');
      return 0;
    }
    case 'dev': {
      const running = await runDaemon({
        root,
        log: (line) => console.log(line),
        xerj: flags['no-xerj'] ? false : undefined,
        proxyPort: typeof flags.port === 'string' ? Number(flags.port) : undefined,
      });
      console.log(`\nTandem is running.`);
      console.log(`  Preview: ${running.url}`);
      console.log(`  Editor:  ${running.editorUrl}  (or run \`tandem open\`)`);
      console.log(`  Adapter: ${running.adapter ?? 'none, edits go to your agent as change requests'}`);
      console.log('Press Ctrl+C to stop.');
      await new Promise<void>((done) => {
        const stop = () => {
          console.log('\nStopping.');
          running.stop().then(done, done);
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
      return 0;
    }
    case 'open': {
      const info = new ProjectState(root).readDaemonInfo();
      if (!info?.editorUrl) {
        console.error('Tandem is not running for this project. Start it with `tandem dev` first.');
        return 1;
      }
      if (flags.print) console.log(info.editorUrl);
      else {
        console.log(`Opening ${info.editorUrl}`);
        openInBrowser(info.editorUrl);
      }
      return 0;
    }
    case 'check': {
      const inProject = existsSync(resolve(root, '.tandem'));
      const result = await check({ root: inProject ? root : undefined, links: !flags.offline });
      for (const p of result.problems) console.log(`  problem  ${p.where}: ${p.problem}`);
      const c = result.checked;
      console.log(
        `Checked ${c.settings} settings, ${c.editors} generated editors and ${c.adapters} project adapters. ` +
          (result.linksSkipped ? 'Docs links were not resolved (--offline).' : `${c.links} docs links resolved.`),
      );
      console.log('Not checked yet: component schemas and fixtures (Phase 6 of the build plan).');
      if (result.problems.length) {
        console.log(`${result.problems.length} problem(s) found.`);
        return 1;
      }
      console.log('No problems found.');
      return 0;
    }
    case 'status': {
      const config = readConfig(root);
      if (!config) {
        console.log('This project is not set up for Tandem yet. Run `tandem init`.');
        return 1;
      }
      const state = new ProjectState(root);
      const daemon = state.readDaemonInfo();
      const agent = state.agentConnected();
      const adapter = daemon?.adapter ?? config.adapter;
      const level = adapter ? 3 : agent ? 2 : 1;
      const requests = state.readRequests();
      console.log(`Stack:    ${config.stack.framework}, ${config.stack.styling}, ${config.stack.language}`);
      console.log(`Adapter:  ${adapter ?? 'none'}`);
      console.log(`Support:  ${LEVELS[level]}`);
      console.log(`Agent:    ${agent ? 'connected' : 'not seen in the last ten minutes'}`);
      console.log(`Daemon:   ${daemon ? `running at ${daemon.url}` : 'not running'}`);
      console.log(`xerj:     ${daemon ? (daemon.xerj ? `running at ${daemon.xerj.url}` : 'not running') : 'starts with tandem dev'}`);
      console.log(
        `Requests: ${requests.filter((r) => r.status === 'pending').length} pending, ${requests.filter((r) => r.status === 'claimed').length} claimed`,
      );
      return 0;
    }
    case 'mcp': {
      await serveMcp(root);
      return 0;
    }
    case 'notice': {
      console.log(readLicenseNotice());
      return 0;
    }
    case '':
    case 'help':
      console.log(HELP);
      return 0;
    default:
      console.error(`Unknown command: ${command}\n`);
      console.log(HELP);
      return 1;
  }
}

const invoked = process.argv[1] ? realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) : false;
if (invoked) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
