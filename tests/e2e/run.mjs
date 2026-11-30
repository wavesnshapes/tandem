// A real-browser run of the editor against the sample apps.
//   npm run build && npm run test:e2e
// It needs Playwright and network access. It copies the samples to a temp folder, installs the React sample's dependencies
// (network needed), drives the editor with Playwright and saves screenshots to tests/e2e/out/.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Playwright is not a dependency of Tandem. Install it yourself to run this (npm i -g playwright).
const { chromium } = createRequire(import.meta.url)('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const cli = join(repo, 'dist/packages/cli/src/main.js');
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const work = process.env.TANDEM_E2E_DIR || mkdtempSync(join(tmpdir(), 'tandem-e2e-'));
const home = join(work, 'home');
mkdirSync(home, { recursive: true });
const env = { ...process.env, HOME: home, USERPROFILE: home, TANDEM_HOME: join(home, '.tandem') };
const results = [];
const step = (name) => {
  results.push(name);
  console.log(`  ok  ${name}`);
};

function project(name, dirName) {
  const dir = join(work, dirName);
  if (!existsSync(dir)) cpSync(join(repo, 'examples', name), dir, { recursive: true });
  return dir;
}

async function startTandem(root, port) {
  console.log(execFileSync(process.execPath, [cli, 'init', '--project', root], { env, encoding: 'utf8' }).split('\n').slice(0, 4).join('\n'));
  const child = spawn(process.execPath, [cli, 'dev', '--project', root, '--no-xerj', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const end = Date.now() + 120000;
  while (!log.includes('Tandem is running.')) {
    if (child.exitCode !== null || Date.now() > end) throw new Error(`tandem dev did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  const editorUrl = execFileSync(process.execPath, [cli, 'open', '--print', '--project', root], { env, encoding: 'utf8' }).trim();
  return {
    editorUrl,
    stop: () =>
      new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill('SIGINT');
      }),
  };
}

/** Move a slider through several values and let go once, the way a real drag does. */
const drag = (slider, values) =>
  slider.evaluate((el, vals) => {
    for (const v of vals) {
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, values);

async function until(test, describe = async () => '', ms = 6000) {
  const end = Date.now() + ms;
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${test}\n${await describe()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const setting = (page, id) => page.locator(`.setting:has(#title-${id})`);

async function openEditor(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  page.on('pageerror', (err) => {
    throw err;
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__tandem?.ui.entries.length > 0);
  return page;
}

async function staticRun(browser) {
  console.log('\nPlain HTML and CSS (no adapter)');
  const root = project('static-html', 'static');
  const tandem = await startTandem(root, 4611);
  const page = await openEditor(browser, tandem.editorUrl);
  const frame = page.frameLocator('#preview');
  try {
    assert.match(await page.locator('#level').textContent(), /Level 1: select and inspect/);
    // First run: a welcome card explains the basics until it is closed, and stays closed.
    assert.match(await page.locator('#welcome').textContent(), /Welcome to Tandem/);
    assert.match(await page.locator('#welcome').textContent(), /your edits go to your agent as exact change requests/);
    await page.screenshot({ path: join(out, '0-welcome.png') });
    await page.locator('#welcome-close').click();
    assert.ok(await page.locator('#welcome').isHidden());
    await page.reload();
    await page.waitForFunction(() => window.__tandem?.ui.entries.length > 0);
    assert.ok(await page.locator('#welcome').isHidden());
    step('a welcome card explains the basics on first open and stays closed once dismissed');
    await frame.locator('a.button').click();
    assert.equal(new URL(page.url()).pathname, '/__tandem/', 'a click in select mode does not follow the link');
    await frame.locator('h1').click();
    await page.waitForFunction(() => document.querySelector('.selection .el')?.textContent === 'h1.hero-title');
    step('clicking an element selects it');

    const selection = JSON.parse(readFileSync(join(root, '.tandem/state/selection.json'), 'utf8'));
    assert.equal(selection.element.selector, 'body > main > section:nth-of-type(1) > h1');
    assert.equal(selection.element.computed['padding-top'], '16px');
    step('the agent can read the current selection (.tandem/state/selection.json)');

    for (const group of ['Spacing', 'Size', 'Typography', 'Color', 'Border', 'Layout']) {
      assert.equal(await page.locator('.group > h2', { hasText: new RegExp(`^${group}$`) }).count(), 1, group);
    }
    assert.equal(await setting(page, 'padding').locator('input').first().inputValue(), '16px');
    assert.equal(await setting(page, 'font-size').locator('input[type=text]').inputValue(), '48px');
    step('the inspector shows spacing, size, typography, color, border and layout settings');

    // Tooltip: what it changes, the explanation, the other name, the docs link.
    const padding = setting(page, 'padding');
    await padding.locator('.info').click();
    const tip = padding.locator('.tooltip');
    assert.match(await tip.textContent(), /The space between an element's content and its edge\./);
    assert.match(await tip.textContent(), /That is Outer spacing \(margin\)\./);
    assert.equal(await tip.locator('dd').first().textContent(), 'padding');
    assert.equal(await tip.locator('a').getAttribute('href'), 'https://developer.mozilla.org/en-US/docs/Web/CSS/padding');
    await page.screenshot({ path: join(out, '1-static-tooltip.png') });
    await page.keyboard.press('Escape');
    assert.equal(await tip.count(), 0);
    assert.equal(await page.locator('.setting .info').count(), await page.locator('.setting').count(), 'every setting has an info icon');
    step('every setting has a tooltip with both names and a docs link');

    // Label swap: per setting by keyboard, panel-wide, remembered.
    await padding.locator('.swap').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#title-padding').textContent(), 'padding');
    assert.equal(await page.locator('#title-margin').textContent(), 'Outer spacing');
    assert.ok(await setting(page, 'padding').locator('.swap').evaluate((el) => el === document.activeElement), 'focus stays on the swap button');
    await page.locator('#labels-technical').click();
    assert.equal(await page.locator('#title-margin').textContent(), 'margin');
    await page.reload();
    await page.waitForFunction(() => window.__tandem?.ui.entries.length > 0);
    await frame.locator('h1').click();
    await page.waitForSelector('#title-margin');
    assert.equal(await page.locator('#title-margin').textContent(), 'margin', 'the choice is remembered');
    // Search matches both names whichever is showing.
    await page.locator('#search').fill('inner');
    assert.deepEqual(await page.locator('.setting-title').allTextContents(), ['padding']);
    await page.locator('#search').fill('justify');
    assert.deepEqual(await page.locator('.setting-title').allTextContents(), ['justify-content']);
    await page.locator('#search').fill('');
    await page.locator('#labels-friendly').click();
    assert.equal(await page.locator('#title-margin').textContent(), 'Outer spacing');
    step('label swap works per setting and panel-wide, is remembered, and works by keyboard');
    step('search finds a setting by either name');

    // Change a setting: instant preview, then a change request because there is no adapter.
    const top = setting(page, 'padding').locator('input').first();
    await top.fill('40');
    assert.equal(await frame.locator('h1').evaluate((el) => getComputedStyle(el).paddingTop), '40px');
    step('changing a setting updates the live preview instantly');
    await top.press('Enter');
    await setting(page, 'padding').locator('.badge.none').waitFor();
    assert.equal(await setting(page, 'padding').locator('.badge').textContent(), 'No agent connected');
    assert.match(await setting(page, 'padding').locator('.reason').textContent(), /No adapter for this stack yet/);
    const requests = readdirSync(join(root, '.tandem/state/requests'));
    assert.equal(requests.length, 1);
    const request = JSON.parse(readFileSync(join(root, '.tandem/state/requests', requests[0]), 'utf8'));
    assert.deepEqual(request.change, { property: 'padding-top', from: '16px', to: '40px' });
    assert.equal(request.status, 'pending');
    assert.equal(readFileSync(join(root, 'style.css'), 'utf8').includes('padding-top: 16px'), true, 'the source is untouched');
    await page.screenshot({ path: join(out, '2-static-change-request.png') });
    step('with no adapter, an edit becomes a pending change request and stays as a live preview');

    // The agent applies it through MCP (simulated here by the same file changes the tools make).
    const mcp = (messages) =>
      execFileSync(process.execPath, [cli, 'mcp', '--project', root], { env, encoding: 'utf8', input: messages.map((m) => JSON.stringify(m)).join('\n') + '\n' })
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
    const call = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    const listed = JSON.parse(mcp([call(1, 'tandem_list_requests', {})])[0].result.content[0].text);
    assert.equal(listed[0].id, request.id);
    await page.locator('#history li.pending .state', { hasText: 'Sent to agent' }).waitFor();
    const css = join(root, 'style.css');
    writeFileSync(css, readFileSync(css, 'utf8').replace('padding-top: 16px', 'padding-top: 40px'));
    mcp([call(1, 'tandem_claim_request', { id: request.id }), call(2, 'tandem_complete_request', { id: request.id, status: 'done', result: 'style.css: padding-top 16px to 40px' })]);
    await page.locator('#history li.applied .state', { hasText: 'Applied by agent' }).waitFor();
    assert.match(await page.locator('#level').textContent(), /Level 2: edits land through your agent · agent connected/);
    step('the panel shows the request move from pending to applied once the agent reports it');

    // A second edit, cancelled from the history list.
    const size = setting(page, 'font-size').locator('input[type=range]');
    await drag(size, ['52', '56', '60']);
    await page.locator('#history li.pending button', { hasText: 'Cancel' }).click();
    await page.locator('#history li.cancelled').waitFor();
    step('an edit waiting on the agent is shown as pending and can be cancelled');

    assert.equal(await page.locator('.build.secondary').textContent(), 'Build an adapter for this stack');
    await page.locator('.build.secondary').click();
    await page.locator('#toast', { hasText: /request req_\d+/ }).waitFor();
    const build = readdirSync(join(root, '.tandem/state/requests')).map((f) => JSON.parse(readFileSync(join(root, '.tandem/state/requests', f), 'utf8'))).find((r) => r.type === 'build-adapter');
    assert.equal(build.status, 'pending');
    step('"Build an adapter for this stack" queues a build-adapter request');
  } finally {
    await page.close();
    await tandem.stop();
  }
}

async function reactRun(browser) {
  console.log('\nVite, React and Tailwind (built-in adapter, real hot reload)');
  const root = project('react-tailwind', 'react');
  if (!existsSync(join(root, 'node_modules'))) execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit' });
  const heroPath = join(root, 'src/components/Hero.jsx');
  const original = readFileSync(heroPath, 'utf8');
  const tandem = await startTandem(root, 4612);
  const page = await openEditor(browser, tandem.editorUrl);
  const frame = page.frameLocator('#preview');
  const paddingTop = () => frame.locator('h1').evaluate((el) => getComputedStyle(el).paddingTop);
  const describe = async () => (await frame.locator('h1').evaluate((el) => el.outerHTML)) + '\n' + (await page.locator('#history').innerText()) + '\n' + readFileSync(heroPath, 'utf8').split('\n')[3];
  const hasInline = () => frame.locator('h1').evaluate((el) => el.style.length > 0);
  try {
    await frame.locator('h1').waitFor();
    assert.match(await page.locator('#level').textContent(), /Level 3: instant writeback \(react-tailwind\)/);
    await frame.locator('h1').click();
    await page.locator('.selection .src b').waitFor();
    assert.equal(await page.locator('.selection .src').textContent(), 'src/components/Hero.jsx:4 (exact source location)');
    step('the React and Tailwind adapter maps the selected element to its exact source location');

    // Hot reload still works through the proxy: an outside edit shows up without a page load.
    await frame.locator('body').evaluate(() => (window.__sameDocument = true));
    writeFileSync(heroPath, original.replace('a rowing boat.', 'a red rowing boat.'));
    await frame.locator('p', { hasText: 'a red rowing boat.' }).waitFor();
    writeFileSync(heroPath, original);
    await frame.locator('p', { hasText: /pier and a rowing boat\./ }).waitFor();
    assert.equal(await frame.locator('body').evaluate(() => window.__sameDocument), true);
    step('the proxied preview hot-reloads like the original');

    // Drag the padding slider through several values, then let go.
    const top = setting(page, 'padding').locator('input').first();
    await top.focus();
    for (const v of ['17', '20', '22', '24']) {
      await top.fill(v);
      assert.equal(await paddingTop(), `${v}px`);
    }
    assert.equal(readFileSync(heroPath, 'utf8'), original, 'previews do not touch the source');
    await top.press('Enter');
    await setting(page, 'padding').locator('.badge.applied').waitFor();
    assert.equal(readFileSync(heroPath, 'utf8'), original.replace('pt-4', 'pt-6'));
    step('spacing edits are written directly to the source (pt-4 became pt-6, nothing else changed)');
    await until(async () => !(await hasInline()), describe);
    assert.equal(await paddingTop(), '24px', 'the value now comes from the class, not from a preview style');
    await setting(page, 'padding').locator('.info').click();
    assert.equal(await setting(page, 'padding').locator('[data-written]').textContent(), 'pt-6');
    await page.screenshot({ path: join(out, '3-react-applied.png') });
    await page.keyboard.press('Escape');
    step('the tooltip shows what was written (pt-6)');

    // One drag of the text size slider is one undo step.
    const size = setting(page, 'font-size').locator('input[type=range]');
    await drag(size, ['50', '54', '60']);
    assert.equal(await frame.locator('h1').evaluate((el) => getComputedStyle(el).fontSize), '60px');
    await setting(page, 'font-size').locator('.badge.applied').waitFor();
    assert.equal(readFileSync(heroPath, 'utf8'), original.replace('pt-4', 'pt-6').replace('text-5xl', 'text-6xl'));

    // Color and text.
    const color = setting(page, 'color').locator('input[type=text]');
    await color.fill('#dc2626');
    await color.press('Enter');
    await setting(page, 'color').locator('.badge.applied').waitFor();
    const text = setting(page, 'text').locator('input');
    await text.fill('Sleep by the lake');
    assert.equal(await frame.locator('h1').textContent(), 'Sleep by the lake');
    await text.press('Enter');
    await setting(page, 'text').locator('.badge.applied').waitFor();
    const edited = original.replace('pt-4', 'pt-6').replace('text-5xl', 'text-6xl').replace('text-slate-900', 'text-[#dc2626]').replace('Stay by the lake', 'Sleep by the lake');
    assert.equal(readFileSync(heroPath, 'utf8'), edited);
    step('text, spacing, color and typography edits are written directly to the source');
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(out, '4-react-edited.png') });

    // An edit the adapter is not sure about falls back to a change request.
    await setting(page, 'overflow').locator('select').selectOption('hidden');
    await setting(page, 'overflow').locator('.badge.none').waitFor();
    assert.match(await setting(page, 'overflow').locator('.reason').textContent(), /no certain class/);
    assert.equal(readFileSync(heroPath, 'utf8'), edited);
    step('an edit the adapter cannot apply safely falls back to a change request');

    // Undo walks back one step at a time, by button and by keyboard.
    await page.locator('#undo').click(); // the overflow request
    await page.locator('#history li.undone').first().waitFor();
    await page.locator('#undo').click(); // text
    await frame.locator('h1', { hasText: 'Stay by the lake' }).waitFor();
    await page.keyboard.press('Control+z'); // color, by keyboard
    await page.locator('#history li.undone', { hasText: 'color:' }).waitFor();
    await page.locator('#undo').click(); // text size (the whole drag)
    await page.locator('#undo').click(); // padding
    await page.locator('#undo[aria-disabled=true]').waitFor();
    assert.equal(readFileSync(heroPath, 'utf8'), original);
    await until(async () => (await paddingTop()) === '16px', describe);
    step('undo restores the file byte for byte, one step per drag');
    await page.keyboard.press('Control+Shift+z');
    await until(async () => (await paddingTop()) === '24px', describe);
    assert.equal(readFileSync(heroPath, 'utf8'), original.replace('pt-4', 'pt-6'));
    step('redo works by keyboard');

    // Undo is refused when the code changed underneath.
    writeFileSync(heroPath, original.replace('pt-4', 'pt-12'));
    await page.locator('#undo').click();
    await page.locator('#toast.error').waitFor();
    assert.match(await page.locator('#toast').textContent(), /Undo refused\. src\/components\/Hero\.jsx changed at this spot/);
    assert.equal(readFileSync(heroPath, 'utf8'), original.replace('pt-4', 'pt-12'));
    await page.screenshot({ path: join(out, '5-react-undo-refused.png') });
    step('undo is refused with a clear message when the code changed underneath');
  } finally {
    writeFileSync(heroPath, original);
    await page.close();
    await tandem.stop();
  }
}

async function editorRun(browser) {
  console.log('\nA canvas scene (the "Build an editor for this" flow)');
  const root = project('threejs-scene', 'three');
  const tandem = await startTandem(root, 4613);
  const page = await openEditor(browser, tandem.editorUrl);
  const frame = page.frameLocator('#preview');
  try {
    await frame.locator('#scene').click({ position: { x: 20, y: 20 } });
    await page.locator('.build', { hasText: 'Build an editor for this' }).click();
    await page.locator('#toast', { hasText: /request req_0001/ }).waitFor();
    const request = JSON.parse(readFileSync(join(root, '.tandem/state/requests/req_0001.json'), 'utf8'));
    assert.equal(request.type, 'build-editor');
    assert.equal(request.target.selector, '#scene');
    step('"Build an editor for this" writes a build-editor request for the selected component');

    // What the agent does when it follows the tandem-build-editor skill (done by hand here).
    const scene = join(root, 'src/scene.js');
    writeFileSync(scene, readFileSync(scene, 'utf8').replace("import * as THREE from 'three';\n", "import * as THREE from 'three';\n\nconst ROTATION_SPEED = 0.6;\n").replace('* 0.6;', '* ROTATION_SPEED;'));
    mkdirSync(join(root, '.tandem/editors'), { recursive: true });
    writeFileSync(
      join(root, '.tandem/editors/spinning-cube.yaml'),
      `id: spinning-cube\ntitle: Spinning cube\nmatch:\n  selector: "#scene"\nsource: src/scene.js\nsettings:\n  - id: rotation-speed\n    friendly: Spin speed\n    technical: rotation.y increment\n    group: Motion\n    control: slider\n    min: 0\n    max: 5\n    step: 0.1\n    summary: How fast the cube turns.\n    explain: >\n      The cube's rotation around its vertical axis grows by this many radians each second.\n      It is not the camera moving. The camera stays still.\n    docs: https://threejs.org/docs/#api/en/core/Object3D.rotation\n    binding: { file: src/scene.js, const: ROTATION_SPEED }\n`,
    );
    console.log('  ' + execFileSync(process.execPath, [cli, 'check', '--offline', '--project', root], { env, encoding: 'utf8' }).trim().split('\n').pop());
    writeFileSync(join(root, '.tandem/state/requests/req_0001.json'), JSON.stringify({ ...request, status: 'done', result: '.tandem/editors/spinning-cube.yaml' }));
    await page.locator('#title-param\\:spinning-cube\\:rotation-speed').waitFor({ timeout: 8000 });
    assert.equal(await page.locator('.build', { hasText: 'Build an editor for this' }).count(), 0);
    step('Tandem renders the controls from the saved editor, and it passes tandem check');

    const speed = page.locator('.setting:has(#title-param\\:spinning-cube\\:rotation-speed)');
    assert.equal(await speed.locator('input[type=number]').inputValue(), '0.6');
    await speed.locator('input[type=number]').fill('2.5');
    await speed.locator('input[type=number]').press('Enter');
    await speed.locator('.badge.applied').waitFor();
    assert.match(readFileSync(scene, 'utf8'), /const ROTATION_SPEED = 2\.5;/);
    await page.screenshot({ path: join(out, '6-generated-editor.png') });
    step('a generated editor writes its setting straight to the source constant');
  } finally {
    await page.close();
    await tandem.stop();
  }
}

async function scopeRun(browser) {
  console.log('\nThe two edit modes: This element and Whole site');
  const root = project('static-html', 'scope');
  const cssPath = join(root, 'style.css');
  const original = readFileSync(cssPath, 'utf8');
  const tandem = await startTandem(root, 4614);
  const page = await openEditor(browser, tandem.editorUrl);
  const frame = page.frameLocator('#preview');
  const bg = (sel) => frame.locator(sel).first().evaluate((el) => getComputedStyle(el).backgroundColor);
  const color = (sel, n = 0) => frame.locator(sel).nth(n).evaluate((el) => getComputedStyle(el).color);
  const fontSize = (n) => frame.locator('.card').nth(n).evaluate((el) => getComputedStyle(el).fontSize);
  try {
    // Visible before anything is selected, and again with a selection.
    assert.ok(await page.locator('#scope-element').isVisible());
    assert.ok(await page.locator('#scope-theme').isVisible());
    assert.equal(await page.locator('#scope-element').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#scope-now').textContent(), 'Applies here only.');
    await frame.locator('a.button').click();
    await page.waitForSelector('.selection .el');
    await page.locator('#settings').evaluate((el) => el.closest('.panel').scrollTo(0, 99999));
    assert.ok(await page.locator('#scope-theme').isVisible(), 'the toggle stays in view when the panel is scrolled');
    await page.locator('#settings').evaluate((el) => el.closest('.panel').scrollTo(0, 0));
    step('the edit mode toggle is always visible and starts on "This element"');

    await page.locator('#scope-info').click();
    assert.match(await page.locator('#scope-help').textContent(), /This element/);
    assert.match(await page.locator('#scope-help').textContent(), /Whole site/);
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('#scope-help').isHidden());

    await page.locator('#scope-theme').click();
    assert.equal(await page.locator('#scope-theme').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#scope-now').textContent(), 'Applies everywhere.');
    await setting(page, 'background-color').locator('.scope-note').waitFor();
    assert.match(await setting(page, 'background-color').locator('.scope-note').textContent(), /--brand/);
    assert.match(await setting(page, 'text').locator('.scope-note').textContent(), /Text belongs to this element only/);
    assert.ok(await setting(page, 'text').locator('input, textarea').first().isDisabled());
    assert.match(await setting(page, 'width').locator('.scope-note').textContent(), /No shared style sets this here/);
    assert.ok(await setting(page, 'width').locator('input').first().isDisabled());
    await page.screenshot({ path: join(out, '7-whole-site-mode.png') });
    step('in "Whole site" each setting names the theme variable or shared rule it will change, and settings with nothing shared are switched off');

    // Theme variable: one edit, every user of the variable follows, one value in the source.
    const bgText = setting(page, 'background-color').locator('input[type=text]');
    await bgText.fill('#1d4ed8');
    await bgText.press('Enter');
    await setting(page, 'background-color').locator('.badge.applied, .badge.ok').first().waitFor();
    assert.equal(readFileSync(cssPath, 'utf8'), original.replace('--brand: #0f766e', '--brand: #1d4ed8'));
    assert.equal(await bg('a.button'), 'rgb(29, 78, 216)');
    assert.equal(await color('.card-name', 0), 'rgb(29, 78, 216)');
    assert.equal(await color('.card-name', 2), 'rgb(29, 78, 216)');
    await page.locator('#history li', { hasText: '--brand (whole site)' }).waitFor();
    await page.screenshot({ path: join(out, '8-whole-site-theme-variable.png') });
    step('a "Whole site" color edit rewrites the theme variable once, and everything that uses it changes');

    // Shared rule: all three cards follow.
    await frame.locator('.card').first().click({ position: { x: 3, y: 3 } });
    await page.waitForFunction(() => document.querySelector('.selection .el')?.textContent === 'div.card');
    await setting(page, 'font-size').locator('.scope-note').waitFor();
    assert.match(await setting(page, 'font-size').locator('.scope-note').textContent(), /\.card/);
    assert.match(await setting(page, 'font-size').locator('.scope-note').textContent(), /3/);
    await drag(setting(page, 'font-size').locator('input[type=range]'), ['17', '18', '20']);
    await until(() => readFileSync(cssPath, 'utf8').includes('font-size: 20px'));
    assert.deepEqual([await fontSize(0), await fontSize(1), await fontSize(2)], ['20px', '20px', '20px']);
    assert.equal(readFileSync(cssPath, 'utf8'), original.replace('--brand: #0f766e', '--brand: #1d4ed8').replace('font-size: 16px', 'font-size: 20px'));
    step('a "Whole site" edit on a shared rule changes the rule, and every element it styles follows');

    // Undo both, by keyboard.
    await page.locator('#undo').click();
    await until(() => readFileSync(cssPath, 'utf8').includes('font-size: 16px'));
    await page.locator('#undo').click();
    await until(() => readFileSync(cssPath, 'utf8') === original);
    await frame.locator('a.button').waitFor();
    await until(async () => (await bg('a.button')) === 'rgb(15, 118, 110)');
    assert.equal(await fontSize(1), '16px');
    step('undo puts whole-site edits back, in the source and on the page');

    // The mode is remembered, and switching back edits one element only.
    await page.reload();
    await page.waitForFunction(() => window.__tandem?.ui.entries.length > 0);
    assert.equal(await page.locator('#scope-theme').getAttribute('aria-pressed'), 'true', 'the mode is remembered');
    await page.locator('#scope-element').click();
    await frame.locator('.card').first().click({ position: { x: 3, y: 3 } });
    await page.waitForFunction(() => document.querySelector('.selection .el')?.textContent === 'div.card');
    assert.equal(await setting(page, 'font-size').locator('.scope-note').count(), 0);
    await drag(setting(page, 'font-size').locator('input[type=range]'), ['22']);
    assert.deepEqual([await fontSize(0), await fontSize(1)], ['22px', '16px']);
    assert.equal(readFileSync(cssPath, 'utf8'), original, 'with no adapter, a one-element edit goes to the agent and the source is untouched');
    step('the mode is remembered, and "This element" changes only the selected element');
  } finally {
    await page.close();
    await tandem.stop();
  }
}

async function adapterRun(browser) {
  console.log('\nA project adapter: turned on by the user, a trial, and a faulty adapter caught by the page');
  const root = project('static-html', 'adapter');
  execFileSync(process.execPath, [cli, 'init', '--project', root], { env, encoding: 'utf8' });
  const dir = join(root, '.tandem/adapters/template-text');
  cpSync(join(repo, 'skills/tandem-build-adapter/reference'), dir, { recursive: true });
  const htmlPath = join(root, 'index.html');
  const original = readFileSync(htmlPath, 'utf8');
  const edits = () => readFileSync(join(root, '.tandem/state/edits.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const tandem = await startTandem(root, 4615);
  const page = await openEditor(browser, tandem.editorUrl);
  const frame = page.frameLocator('#preview');
  const selectEl = async (css, label) => {
    await frame.locator(css).first().click();
    await page.waitForFunction((l) => document.querySelector('.selection .el')?.textContent === l, label);
  };
  try {
    // Off until the user turns it on.
    assert.match(await page.locator('#level').textContent(), /Level 1/);
    const notice = page.locator('.notice.adapter');
    assert.match(await notice.textContent(), /an adapter called "template-text" that is not turned on/);
    await page.screenshot({ path: join(out, '9-adapter-turn-on.png') });
    await notice.locator('button').click();
    await page.waitForFunction(() => /Level 3: instant writeback \(template-text\)/.test(document.querySelector('#level').textContent));
    assert.match(await page.locator('.notice.calm').textContent(), /Its next 5 writes ask for your OK first/);
    step('an adapter saved in the project stays off until the user turns it on');

    // Trial: the first write is shown, not written.
    await selectEl('h1', 'h1.hero-title');
    const text = setting(page, 'text').locator('input');
    await text.fill('Stay by the sea');
    await text.press('Enter');
    const card = setting(page, 'text').locator('.review');
    await card.waitFor();
    assert.equal(await setting(page, 'text').locator('.badge').textContent(), 'Needs your OK');
    assert.match(await card.locator('.review-file').textContent(), /index\.html, line \d+/);
    assert.equal(await card.locator('del').textContent(), '<h1 class="hero-title">Stay by the lake</h1>');
    assert.equal(await card.locator('ins').textContent(), '<h1 class="hero-title">Stay by the sea</h1>');
    assert.equal(readFileSync(htmlPath, 'utf8'), original, 'nothing is written before the OK');
    await page.screenshot({ path: join(out, '10-adapter-trial.png') });
    step('a new adapter shows its first writes as a diff and waits for the OK');

    await card.locator('button', { hasText: 'Write it' }).click();
    await until(() => readFileSync(htmlPath, 'utf8') === original.replace('Stay by the lake', 'Stay by the sea'));
    await until(() => edits().at(-1).verified === true, async () => JSON.stringify(edits().at(-1)), 12000);
    assert.equal(await frame.locator('h1').textContent(), 'Stay by the sea');
    await page.waitForFunction(() => /Its next 4 writes ask/.test(document.querySelector('.notice.calm')?.textContent ?? ''));
    step('after the OK the write lands, the live page confirms it, and the trial counts down');
    const good = readFileSync(htmlPath, 'utf8');

    // Now the adapter goes wrong: it still passes its own cases, but on this page it patches the button
    // when the paragraph is edited. A changed adapter is switched off until it is turned on again.
    const code = join(dir, 'index.mjs');
    writeFileSync(
      code,
      readFileSync(code, 'utf8').replace(
        "    const text = el.text.trim();",
        "    if (el.tag === 'p' && el.text.startsWith('Three quiet')) el = { ...el, tag: 'a', text: 'Book a room' };\n    const text = el.text.trim();",
      ),
    );
    await page.waitForFunction(() => /changed, so it is off/.test(document.querySelector('.notice.adapter')?.textContent ?? ''), null, { timeout: 8000 });
    assert.match(await page.locator('#level').textContent(), /Level 1/);
    step('a changed adapter is switched off until the user turns it on again');
    await page.locator('.notice.adapter button').click();
    await page.waitForFunction(() => /Its next 5 writes ask/.test(document.querySelector('.notice.calm')?.textContent ?? ''));

    await selectEl('p.hero-text', 'p.hero-text');
    const para = setting(page, 'text').locator('input');
    await para.fill('Four quiet rooms.');
    await para.press('Enter');
    await card.waitFor();
    assert.match(await card.locator('del').textContent(), /Book a room/, 'the diff already shows the wrong line');
    await card.locator('button', { hasText: 'Write it' }).click();
    await setting(page, 'text').locator('.reason', { hasText: /taken back/ }).waitFor({ timeout: 15000 });
    assert.match(await setting(page, 'text').locator('.reason').textContent(), /the selected element did not show it on the page/);
    assert.equal(readFileSync(htmlPath, 'utf8'), good, 'the wrong write is gone from the source');
    await frame.locator('a.button', { hasText: 'Book a room' }).waitFor();
    await setting(page, 'text').locator('.reason', { hasText: /taken back/ }).waitFor();
    const requests = readdirSync(join(root, '.tandem/state/requests')).map((f) => JSON.parse(readFileSync(join(root, '.tandem/state/requests', f), 'utf8')));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].change.to, 'Four quiet rooms.');
    assert.match(requests[0].note, /taken back/);
    await page.waitForFunction(() => /Its next 5 writes ask/.test(document.querySelector('.notice.calm')?.textContent ?? ''));
    await page.screenshot({ path: join(out, '11-adapter-wrong-write-taken-back.png') });
    step('a write that lands on the wrong element is taken back, the change goes to the agent, and the trial starts over');
  } finally {
    await page.close();
    await tandem.stop();
  }
}

const browser = await chromium.launch();
try {
  await staticRun(browser);
  await scopeRun(browser);
  await adapterRun(browser);
  await reactRun(browser);
  await editorRun(browser);
  console.log(`\n${results.length} checks passed. Screenshots are in tests/e2e/out/.`);
} finally {
  await browser.close();
}
