/** Stack detection for `tandem init`. It reads the project and asks nothing. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pickAdapter, readProjectInfo } from '../../daemon/src/adapters.ts';
import type { TandemConfig } from '../../daemon/src/state.ts';

export interface Detection {
  stack: TandemConfig['stack'];
  adapter: string | null;
  dev: TandemConfig['dev'];
  /** What was found, in plain sentences, for the init report. */
  findings: string[];
}

function has(deps: Set<string>, ...names: string[]): boolean {
  return names.some((n) => deps.has(n));
}

export async function detectStack(root: string): Promise<Detection> {
  const info = readProjectInfo(root);
  const deps = new Set(info.dependencies);
  const findings: string[] = [];
  const scripts: Record<string, string> = info.packageJson?.scripts ?? {};

  let framework = 'unknown';
  if (has(deps, 'next')) framework = 'next';
  else if (has(deps, 'astro')) framework = 'astro';
  else if (has(deps, '@remix-run/react', '@react-router/dev')) framework = 'remix';
  else if (has(deps, 'nuxt')) framework = 'nuxt';
  else if (has(deps, '@sveltejs/kit')) framework = 'sveltekit';
  else if (has(deps, 'svelte')) framework = 'svelte';
  else if (has(deps, 'vue')) framework = 'vue';
  else if (has(deps, 'solid-js')) framework = 'solid';
  else if (has(deps, 'react')) framework = 'react';
  else if (!info.packageJson && info.files.some((f) => /(^|\/)index\.html$/.test(f))) framework = 'static-html';
  else if (info.files.some((f) => f === 'index.html')) framework = 'static-html';

  let styling = 'css';
  if (has(deps, 'tailwindcss', '@tailwindcss/vite', '@tailwindcss/postcss')) styling = 'tailwind';
  else if (has(deps, 'styled-components')) styling = 'styled-components';
  else if (has(deps, '@emotion/react', '@emotion/styled')) styling = 'emotion';
  else if (has(deps, 'sass', 'sass-embedded')) styling = 'sass';

  const language = has(deps, 'typescript') || existsSync(join(root, 'tsconfig.json')) ? 'typescript' : 'javascript';

  let packageManager = 'none';
  if (info.packageJson) {
    packageManager = 'npm';
    if (existsSync(join(root, 'pnpm-lock.yaml'))) packageManager = 'pnpm';
    else if (existsSync(join(root, 'yarn.lock'))) packageManager = 'yarn';
    else if (existsSync(join(root, 'bun.lock')) || existsSync(join(root, 'bun.lockb'))) packageManager = 'bun';
  }

  const devScript = scripts.dev ? 'dev' : scripts.start ? 'start' : scripts.serve ? 'serve' : null;
  const scriptText = devScript ? scripts[devScript] : '';
  let devTool = 'unknown';
  if (/\bnext\b/.test(scriptText) || framework === 'next') devTool = 'next';
  else if (/\bastro\b/.test(scriptText) || framework === 'astro') devTool = 'astro';
  else if (/\bvite\b/.test(scriptText) || has(deps, 'vite')) devTool = 'vite';
  else if (!devScript) devTool = 'static';

  const command = devScript ? `${packageManager} run ${devScript}` : null;
  // A port written into the script is kept, because Tandem cannot override it reliably.
  const fixed = /(?:--port[= ]|-p )(\d{2,5})/.exec(scriptText);
  const dev = { command, port: fixed && devTool === 'unknown' ? Number(fixed[1]) : null };

  const adapter = (await pickAdapter(root))?.name ?? null;

  findings.push(`Framework: ${framework}. Styling: ${styling}. Language: ${language}.`);
  findings.push(command ? `Dev server: ${command} (${devTool}).` : 'No dev script found, so Tandem serves the folder itself.');
  findings.push(
    adapter
      ? `Adapter: ${adapter}. Edits it is sure about are written straight to your source.`
      : 'No adapter for this stack yet. Every edit still lands: it goes to your agent as an exact change request.',
  );
  return { stack: { framework, styling, language, packageManager, devTool }, adapter, dev, findings };
}
