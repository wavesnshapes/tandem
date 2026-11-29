/**
 * Registers Tandem's MCP server in the agent harnesses found on this machine.
 * Where each harness keeps its config is recorded in docs/PHASE-0-FINDINGS.md.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { projectSlug } from '../../daemon/src/xerj.ts';

export interface McpEntry {
  command: string;
  args: string[];
}

export function claudeDesktopConfigPath(home = homedir(), platform = process.platform, env = process.env): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  return join(home, '.config', 'Claude', 'claude_desktop_config.json');
}

/** Add or update one server in a JSON config with an `mcpServers` map. Other content is kept. */
export function mergeJsonServer(path: string, name: string, entry: McpEntry): 'added' | 'updated' | 'unchanged' {
  let data: any = {};
  if (existsSync(path)) {
    const text = readFileSync(path, 'utf8');
    if (text.trim()) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(`${path} is not valid JSON, so Tandem left it alone.`);
      }
    }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error(`${path} has an unexpected shape.`);
  data.mcpServers ??= {};
  const before = JSON.stringify(data.mcpServers[name]);
  const after = JSON.stringify(entry);
  if (before === after) return 'unchanged';
  if (existsSync(path)) copyFileSync(path, `${path}.tandem-backup`);
  data.mcpServers[name] = entry;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
  return before === undefined ? 'added' : 'updated';
}

/** Codex reads TOML. Tandem appends its own table and never rewrites the rest of the file. */
export function mergeCodexServer(path: string, name: string, entry: McpEntry): 'added' | 'unchanged' | 'exists' {
  const header = `[mcp_servers.${name}]`;
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const block = `${header}\ncommand = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(entry.args)}\n`;
  if (text.includes(block)) return 'unchanged';
  if (text.includes(header)) return 'exists';
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text + (text && !text.endsWith('\n') ? '\n' : '') + (text ? '\n' : '') + block);
  return 'added';
}

export interface Registration {
  harness: string;
  path: string;
  result: string;
}

export function mcpEntry(root: string, cliPath: string): McpEntry {
  return { command: process.execPath, args: [cliPath, 'mcp', '--project', root] };
}

/**
 * Register in every harness that is present. Project-scoped files (`.mcp.json` for
 * Claude Code) are always written. Global configs are touched only when the harness
 * is installed, which is judged by its config folder existing.
 */
export function registerHarnesses(root: string, cliPath: string, home = homedir()): Registration[] {
  const entry = mcpEntry(root, cliPath);
  const out: Registration[] = [];
  const attempt = (harness: string, path: string, run: () => string) => {
    try {
      out.push({ harness, path, result: run() });
    } catch (err) {
      out.push({ harness, path, result: `skipped: ${(err as Error).message}` });
    }
  };

  // Claude Desktop has one global config, so the server name carries the project.
  const desktop = claudeDesktopConfigPath(home);
  if (existsSync(dirname(desktop))) {
    attempt('Claude Desktop', desktop, () => mergeJsonServer(desktop, `tandem-${projectSlug(root)}`, entry));
  } else {
    out.push({ harness: 'Claude Desktop', path: desktop, result: 'not installed' });
  }

  const claudeCode = join(root, '.mcp.json');
  attempt('Claude Code', claudeCode, () => mergeJsonServer(claudeCode, 'tandem', entry));

  if (existsSync(join(root, '.cursor')) || existsSync(join(home, '.cursor'))) {
    const cursor = join(root, '.cursor', 'mcp.json');
    attempt('Cursor', cursor, () => mergeJsonServer(cursor, 'tandem', entry));
  } else {
    out.push({ harness: 'Cursor', path: join(root, '.cursor', 'mcp.json'), result: 'not installed' });
  }

  const codexDir = join(home, '.codex');
  if (existsSync(codexDir)) {
    const codex = join(codexDir, 'config.toml');
    attempt('Codex', codex, () => mergeCodexServer(codex, `tandem-${projectSlug(root)}`.replace(/-/g, '_'), entry));
  } else {
    out.push({ harness: 'Codex', path: join(codexDir, 'config.toml'), result: 'not installed' });
  }
  return out;
}
