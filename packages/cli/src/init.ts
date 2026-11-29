/** `tandem init`: detect the stack, create `.tandem/`, connect the agent, install instructions and skills. */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TandemConfig } from '../../daemon/src/state.ts';
import { detectStack } from './detect.ts';
import { registerHarnesses } from './harness.ts';
import type { Registration } from './harness.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const SKILLS_DIR = join(here, '..', '..', '..', 'skills');
const START = '<!-- tandem:start -->';
const END = '<!-- tandem:end -->';

/** Insert or refresh the Tandem block in an instructions file. Everything else is kept. */
export function upsertBlock(existing: string, block: string): string {
  const wrapped = `${START}\n${block.trim()}\n${END}`;
  const s = existing.indexOf(START);
  const e = existing.indexOf(END);
  if (s !== -1 && e > s) return existing.slice(0, s) + wrapped + existing.slice(e + END.length);
  if (!existing.trim()) return wrapped + '\n';
  return existing.replace(/\s*$/, '') + '\n\n' + wrapped + '\n';
}

export interface InitResult {
  config: TandemConfig;
  findings: string[];
  registrations: Registration[];
  written: string[];
  /** True when `.tandem/` already held files Tandem did not create. */
  foreignFolder: boolean;
}

export interface InitOptions {
  root: string;
  cliPath: string;
  home?: string;
  /** Skip registering in harness configs (used by tests). */
  register?: boolean;
}

export async function init(opts: InitOptions): Promise<InitResult> {
  const { root } = opts;
  const written: string[] = [];
  const dir = join(root, '.tandem');
  const configPath = join(dir, 'config.json');

  // Another tool also uses a `.tandem/` folder (see docs/PRIOR-ART.md). Do not write into it.
  const foreignFolder = existsSync(dir) && !existsSync(configPath) && readdirSync(dir).length > 0;
  if (foreignFolder) {
    throw new Error(
      'This project already has a .tandem/ folder that Tandem did not create (another tool uses the same name). ' +
        'Nothing was changed. Move or rename that folder, then run `tandem init` again.',
    );
  }

  const detection = await detectStack(root);
  let previous: Partial<TandemConfig> = {};
  try {
    previous = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    previous = {};
  }
  const config: TandemConfig = {
    version: 1,
    stack: detection.stack,
    adapter: detection.adapter,
    dev: { command: detection.dev.command, port: previous.dev?.port ?? detection.dev.port },
    ports: previous.ports ?? { proxy: 4400, xerj: 9460 },
    xerj: previous.xerj ?? { enabled: true },
  };
  for (const sub of ['editors', 'adapters', 'dictionary', 'skills']) mkdirSync(join(dir, sub), { recursive: true });
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
  written.push('.tandem/config.json');
  // Live state is per machine. Generated editors, adapters and dictionary entries are meant to be committed.
  writeFileSync(join(dir, '.gitignore'), 'state/\n');
  written.push('.tandem/.gitignore');

  // Skills: one copy for AGENTS.md-based harnesses, one where Claude looks for skills.
  for (const name of readdirSync(SKILLS_DIR)) {
    const from = join(SKILLS_DIR, name);
    if (!existsSync(join(from, 'SKILL.md'))) continue;
    cpSync(from, join(dir, 'skills', name), { recursive: true });
    cpSync(from, join(root, '.claude', 'skills', name), { recursive: true });
    written.push(`.tandem/skills/${name}/SKILL.md`, `.claude/skills/${name}/SKILL.md`);
  }

  // Instructions for the agent.
  const block = readFileSync(join(SKILLS_DIR, 'instructions.md'), 'utf8');
  const agentsPath = join(root, 'AGENTS.md');
  writeFileSync(agentsPath, upsertBlock(existsSync(agentsPath) ? readFileSync(agentsPath, 'utf8') : '', block));
  written.push('AGENTS.md');
  const claudePath = join(root, 'CLAUDE.md');
  if (!existsSync(claudePath)) {
    writeFileSync(claudePath, '@AGENTS.md\n');
    written.push('CLAUDE.md');
  } else {
    const text = readFileSync(claudePath, 'utf8');
    if (!/^@AGENTS\.md\s*$/m.test(text)) {
      writeFileSync(claudePath, upsertBlock(text, block));
      written.push('CLAUDE.md');
    }
  }

  const registrations = opts.register === false ? [] : registerHarnesses(root, opts.cliPath, opts.home ?? homedir());
  return { config, findings: detection.findings, registrations, written, foreignFolder };
}
