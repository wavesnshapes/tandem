/*
 * The Tandem editor window: the preview beside the inspector panel.
 * Panel behavior is specified in docs/EDITOR-UX.md.
 */
const API = '/__tandem/api';
const SIDES = ['top', 'right', 'bottom', 'left'];
const NO_CONTROLS_TAGS = new Set(['canvas', 'svg', 'video', 'iframe', 'object', 'embed']);

const $ = (id) => document.getElementById(id);
const preview = $('preview');

const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem('tandem.' + key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem('tandem.' + key, JSON.stringify(value));
    } catch {
      // Private windows may refuse storage. The choice then lasts for this visit.
    }
  },
};

const ui = {
  entries: [],
  editors: [],
  groups: [],
  server: null,
  selection: null, // { element, source }
  selectMode: true,
  labelMode: store.get('labels', 'friendly'),
  /** 'element': change the selected element. 'theme': change the shared style behind the value, site-wide. */
  scope: store.get('scope', 'element') === 'theme' ? 'theme' : 'element',
  scopeHelpOpen: false,
  labelOverrides: store.get('labelOverrides', {}),
  search: '',
  openTooltip: null,
  /** What happened to the last edit of each setting on the selected element. */
  results: new Map(),
};

// ---------- talking to the daemon ----------

async function api(path, body) {
  const res = await fetch(API + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json', 'x-tandem': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && data.error) throw new Error(data.error);
  return data;
}

function toast(message, isError = false) {
  const el = $('toast');
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.hidden = true), isError ? 9000 : 3500);
}

// ---------- talking to the overlay ----------

function toOverlay(message) {
  preview.contentWindow?.postMessage({ source: 'tandem-editor', ...message }, location.origin);
}

function allProperties() {
  const props = [];
  for (const e of ui.entries) {
    if (e.id === 'text') continue;
    if (e.control === 'four-sides') for (const s of SIDES) props.push(sideProperty(e.id, s));
    else props.push(e.id);
  }
  return props;
}

function sideProperty(id, side) {
  // border-width is the one four-sided setting whose side name sits in the middle.
  return id === 'border-width' ? `border-${side}-width` : `${id}-${side}`;
}

function initOverlay() {
  toOverlay({ type: 'init', properties: allProperties(), selectMode: ui.selectMode, scope: ui.scope, selector: ui.selection?.element.selector });
}

window.addEventListener('message', async (e) => {
  if (e.origin !== location.origin || !e.data || e.data.source !== 'tandem-overlay') return;
  const msg = e.data;
  if (msg.type === 'hello') initOverlay();
  if (msg.type === 'probe') {
    probeWaiters.get(msg.id)?.(msg);
    probeWaiters.delete(msg.id);
    return;
  }
  if (msg.type === 'select') {
    previewBase.clear();
    // A page reload selects the same element again. What happened to its edits is still true.
    if (msg.element?.selector !== ui.selection?.element.selector) ui.results.clear();
    ui.openTooltip = null;
    if (!msg.element) {
      ui.selection = null;
      renderAll();
      api('/selection', { element: null }).catch(() => {});
      return;
    }
    ui.selection = { element: msg.element, source: null };
    renderAll();
    try {
      const { selection } = await api('/selection', { element: msg.element, url: msg.url });
      if (ui.selection && ui.selection.element.selector === selection.element.selector) {
        ui.selection.source = selection.source;
        renderSelection();
      }
    } catch (err) {
      toast(err.message, true);
    }
  }
  if (msg.type === 'refresh' && ui.selection && msg.element) {
    const before = ui.selection.element;
    const sharedChanged = JSON.stringify(before.shared ?? null) !== JSON.stringify(msg.element.shared ?? null);
    const pageChanged = before.classes.join(' ') !== msg.element.classes.join(' ') || before.text !== msg.element.text;
    ui.selection.element = msg.element;
    // What is shared behind a value decides which controls are on, so the list is drawn again when it changes.
    if (sharedChanged && ui.scope === 'theme' && !document.activeElement?.closest('#settings')) renderSettings();
    else updateControlValues();
    if (pageChanged && onRefresh) onRefresh();
  }
  if (msg.type === 'shortcut') history(msg.action);
});

preview.addEventListener('load', initOverlay);

// ---------- values ----------

function toHex(value) {
  const v = String(value || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(v);
  if (!m) return '#000000';
  return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
}

function isTransparent(value) {
  return /^rgba\(.*,\s*0\)$/.test(String(value)) || value === 'transparent';
}

function pxNumber(value) {
  const m = /^(-?\d+(?:\.\d+)?)px$/.exec(String(value).trim());
  return m ? Number(m[1]) : null;
}

function currentValue(property) {
  const sel = ui.selection;
  if (!sel) return '';
  if (property === 'text') return sel.element.text ?? '';
  if (property.startsWith('param:')) {
    const [, editorId, settingId] = property.split(':');
    const s = ui.editors.find((e) => e.id === editorId)?.settings.find((x) => x.id === settingId);
    return s?.value ?? '';
  }
  return sel.element.computed?.[property] ?? '';
}

function validFor(property, value) {
  if (property === 'text' || property.startsWith('param:')) return true;
  return CSS.supports(property, value);
}

/** A bare number means pixels for the settings that take a length. */
function normalizeLength(property, raw) {
  const v = raw.trim();
  if (/^-?\d+(\.\d+)?$/.test(v) && property !== 'line-height' && property !== 'opacity') return v + 'px';
  return v;
}

// ---------- the edit path ----------

/** The value each setting had before its preview started. That is the "from" of the edit. */
const previewBase = new Map();

function previewChange(property, value) {
  if (property.startsWith('param:')) return;
  if (!previewBase.has(property)) previewBase.set(property, currentValue(property));
  toOverlay({ type: 'preview', property, value, scope: scopeFor(property) });
}

/** Settings of a generated editor and the element's text are never site-wide. */
function scopeFor(property) {
  return ui.scope === 'theme' && property !== 'text' && !property.startsWith('param:') ? 'theme' : 'element';
}

/** The shared rule or theme value behind a property of the selected element, if there is one. */
function sharedFor(property) {
  return ui.selection?.element.shared?.[property] ?? null;
}

function sharedHint(property) {
  const shared = sharedFor(property);
  if (!shared) return null;
  const condition = shared.conditional ? ' It applies only under a condition (such as a screen size), so your agent makes this change.' : '';
  if (shared.kind === 'token') return `Changes the theme value ${shared.name}, everywhere it is used.${condition}`;
  const count = shared.count === 1 ? '1 element' : `${shared.count} elements`;
  return `Changes the shared rule ${shared.selector} (${count} on this page).${condition}`;
}

/**
 * Edits are sent one at a time. After Tandem writes the source, the next edit waits
 * for hot reload to bring the element's new classes or text to the page, because the
 * adapter matches the element against the source as it is now.
 */
let commitChain = Promise.resolve();
let settled = Promise.resolve();
let onRefresh = null;

function waitForRefresh(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      onRefresh = null;
      resolve();
    }
    onRefresh = done;
  });
}

function commit(property, to) {
  const selector = ui.selection?.element.selector;
  const scope = scopeFor(property);
  const shared = scope === 'theme' ? sharedFor(property) : null;
  commitChain = commitChain.then(async () => {
    await settled;
    // The selection may have changed while this edit waited its turn.
    if (!ui.selection || ui.selection.element.selector !== selector) return;
    await commitNow(property, to, scope, shared);
  });
  return commitChain;
}

async function commitNow(property, to, scope, shared) {
  const sel = ui.selection;
  const from = previewBase.get(property) ?? currentValue(property);
  previewBase.delete(property);
  if (to === from) {
    if (!property.startsWith('param:')) toOverlay({ type: 'clear-preview', property, restore: true });
    return;
  }
  try {
    const change = scope === 'theme' ? { property, from, to, scope, shared } : { property, from, to };
    const result = await api('/edits', { target: sel.element, change });
    ui.server = result.state;
    ui.results.set(property, {
      path: result.path,
      written: result.written,
      reason: result.reason,
      agentConnected: result.agentConnected,
    });
    if (property === 'text') sel.element.text = to;
    else if (property.startsWith('param:')) setEditorValue(property, to);
    else if (sel.element.computed) sel.element.computed[property] = to;
    if (result.path === 'review') {
      // A new adapter proposed this write. The preview stays while the user looks at it.
      Object.assign(ui.results.get(property), { proposal: result.entry.proposal, entryId: result.entry.id, trialRemaining: result.trialRemaining, to });
    }
    if (result.path === 'applied') await afterApplied(result, property, scope, to);
    renderChrome();
    renderSettingStatus(property);
  } catch (err) {
    toast(err.message, true);
  }
}

/** The source now carries the value. Bring the page in line with it, and check an adapter's write against the page. */
async function afterApplied(result, property, scope, to) {
  if (property.startsWith('param:')) setTimeout(() => preview.contentWindow?.location.reload(), 250);
  else if (scope === 'theme') {
    // The shared style now carries the value. The preview already shows it everywhere, so it stays.
    toOverlay({ type: 'clear-preview', property });
    setTimeout(() => toOverlay({ type: 'refresh' }), 400);
  } else {
    // While the preview is still showing, the page is exactly what this edit should look like. Remember it.
    const byAdapter = String(result.entry.appliedBy || '').startsWith('adapter:');
    const expected = byAdapter ? await probe(property) : null;
    const refreshed = waitForRefresh(2500);
    settled = (async () => {
      await refreshed;
      await sleep(150);
      // Hot reload brought the source to the page, so the preview style is dropped.
      toOverlay({ type: 'clear-preview', property });
      if (expected?.found) await verifyWrite(result, property, expected, to);
    })();
  }
}

// ---------- checking a write against the page ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let probeSeq = 0;
const probeWaiters = new Map();

/** Ask the overlay what the selected element (and elements like it) show for a property right now. */
function probe(property, ms = 800) {
  return new Promise((resolve) => {
    const id = ++probeSeq;
    const timer = setTimeout(() => {
      probeWaiters.delete(id);
      resolve(null);
    }, ms);
    probeWaiters.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    toOverlay({ type: 'probe', id, property });
  });
}

function sameValue(a, b) {
  if (a === b) return true;
  a = String(a);
  b = String(b);
  if (a.startsWith('c:') && b.startsWith('c:')) {
    const x = a.slice(2).split(',').map(Number);
    const y = b.slice(2).split(',').map(Number);
    return x.every((n, i) => Math.abs(n - y[i]) <= 3);
  }
  const p = pxNumber(a);
  const q = pxNumber(b);
  if (p !== null && q !== null) return Math.abs(p - q) <= 0.6;
  return a.trim() === b.trim();
}

/**
 * An adapter can be wrong. After its write, the selected element must show what the
 * preview showed. If it does not, Tandem takes the write back and sends the change to the agent.
 */
async function verifyWrite(result, property, expected, to) {
  const selector = ui.selection?.element.selector;
  const watch = async (ms) => {
    const end = Date.now() + ms;
    let last = null;
    do {
      last = await probe(property);
      if (last?.found && sameValue(last.value, expected.value)) return { ok: true, last };
      await sleep(200);
    } while (Date.now() < end);
    return { ok: false, last };
  };
  // Text is read from a page loaded fresh from the source, so a leftover preview cannot pass for the real thing.
  let seen = property === 'text' ? { ok: false, last: null } : await watch(2500);
  if (!seen.ok) {
    preview.contentWindow?.location.reload();
    await sleep(500);
    seen = await watch(5000);
  }
  if (!seen.last && !seen.ok) return; // The page is not answering, so nothing can be said either way.
  let others = 0;
  if (seen.ok) {
    for (const [sel, value] of Object.entries(expected.peers || {})) {
      if (sel in (seen.last.peers || {}) && !sameValue(value, seen.last.peers[sel])) others++;
    }
  }
  try {
    const shown = seen.last?.found && !String(seen.last.value).startsWith('c:') ? String(seen.last.value) : undefined;
    const verdict = await api(`/edits/${result.entry.id}/verify`, { ok: seen.ok, seen: shown });
    ui.server = verdict.state;
    if (ui.selection?.element.selector !== selector) return renderChrome();
    if (verdict.path === 'sent') {
      ui.results.set(property, { path: 'sent', reason: verdict.reason, agentConnected: verdict.agentConnected });
      toast('The write did not show on the page, so it was taken back and sent to your agent.', true);
      // Load the page again from the source, which no longer has the write.
      setTimeout(() => preview.contentWindow?.location.reload(), 400);
    } else {
      ui.results.set(property, {
        path: 'applied',
        written: result.written,
        agentConnected: verdict.agentConnected,
        note: others ? `This also changed ${others} other ${others === 1 ? 'element' : 'elements'} on this page, because they share the same source. Undo puts it back.` : '',
      });
    }
  } catch {
    // The edit was undone or replaced in the meantime.
  }
  renderChrome();
  renderSettingStatus(property);
}

/** The user's answer to a write a new adapter proposed. */
async function answerProposal(property, approve) {
  const r = ui.results.get(property);
  if (!r?.entryId) return;
  try {
    const result = await api(`/edits/${r.entryId}/${approve ? 'approve' : 'decline'}`, {});
    ui.server = result.state;
    ui.results.set(property, { path: result.path, written: result.written, reason: result.reason, agentConnected: result.agentConnected });
    if (result.path === 'applied') await afterApplied(result, property, 'element', r.to);
  } catch (err) {
    ui.results.delete(property);
    toast(err.message, true);
  }
  renderChrome();
  renderSettingStatus(property);
}

function setEditorValue(property, value) {
  const [, editorId, settingId] = property.split(':');
  const s = ui.editors.find((e) => e.id === editorId)?.settings.find((x) => x.id === settingId);
  if (s) s.value = value;
}

async function history(action) {
  try {
    const result = await api('/' + action, {});
    ui.server = result.state;
    if (!result.ok) {
      toast(result.message, true);
    } else {
      toast(result.message);
      let reload = false;
      for (const entry of result.entries) {
        // Whole-site changes touch many elements, so the preview is loaded again from the source.
        if (entry.change.property.startsWith('param:') || entry.change.scope === 'theme') reload = true;
        else if (action === 'undo') toOverlay({ type: 'clear-preview', property: entry.change.property, restore: true });
        ui.results.delete(entry.change.property);
      }
      if (reload) {
        await loadDictionary();
        setTimeout(() => preview.contentWindow?.location.reload(), 250);
      }
      setTimeout(() => toOverlay({ type: 'refresh' }), 900);
    }
    renderAll();
  } catch (err) {
    toast(err.message, true);
  }
}

async function cancelRequest(id) {
  try {
    const result = await api(`/requests/${id}/cancel`, {});
    ui.server = result.state;
    // The cancelled change was only a preview. Load the page again so it shows what the source says.
    ui.results.clear();
    previewBase.clear();
    preview.contentWindow?.location.reload();
    renderAll();
  } catch (err) {
    toast(err.message, true);
  }
}

async function requestBuild(type) {
  try {
    const result = await api('/requests', { type });
    ui.server = result.state;
    toast(
      result.agentConnected
        ? `Sent to your agent as request ${result.request.id}.`
        : `Saved as request ${result.request.id}. No agent is connected yet, so it waits until one picks it up.`,
    );
    renderAll();
  } catch (err) {
    toast(err.message, true);
  }
}

// ---------- rendering ----------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else if (k in el && k !== 'list' && k !== 'type') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

function labelModeFor(id) {
  return ui.labelOverrides[id] ?? ui.labelMode;
}

function matchingEditors() {
  const sel = ui.selection;
  if (!sel) return [];
  let node = null;
  try {
    node = preview.contentDocument?.querySelector(sel.element.selector) ?? null;
  } catch {
    node = null;
  }
  return ui.editors.filter((ed) => {
    if (ed.match?.tag && ed.match.tag.toLowerCase() === sel.element.tag) return true;
    if (ed.match?.selector && node) {
      try {
        return node.matches(ed.match.selector) || !!node.closest(ed.match.selector);
      } catch {
        return false;
      }
    }
    return false;
  });
}

async function trustAdapter(id) {
  try {
    const result = await api('/adapters/trust', { id });
    ui.server = result.state;
    const off = (result.state.adapterProblems || []).length;
    toast(result.state.adapter ? `Adapter "${result.state.adapter}" is on.` : off ? 'The adapter did not pass its own tests, so it stays off.' : 'The adapter is on, but it does not handle this project.', !result.state.adapter);
  } catch (err) {
    toast(err.message, true);
  }
  renderAll();
}

function renderChrome() {
  const s = ui.server;
  // aria-disabled keeps the button focusable, so the keyboard shortcuts keep working after the last undo.
  $('undo').setAttribute('aria-disabled', String(!s?.canUndo));
  $('redo').setAttribute('aria-disabled', String(!s?.canRedo));
  if (s) {
    const names = {
      1: 'Level 1: select and inspect',
      2: 'Level 2: edits land through your agent',
      3: `Level 3: instant writeback (${s.adapter})`,
    };
    $('level').textContent = names[s.supportLevel] + (s.agentConnected ? ' · agent connected' : ' · no agent connected');
    const notices = (s.notices || []).map((n) => h('div', { class: 'notice', text: n }));
    for (const a of s.adaptersWaiting || []) {
      notices.push(
        h(
          'div',
          { class: 'notice adapter' },
          h('p', {
            text: a.changed
              ? `The adapter "${a.id}" in this project changed, so it is off until you turn it on again.`
              : `This project has an adapter called "${a.id}" that is not turned on.`,
          }),
          h('p', { text: 'An adapter is code in .tandem/adapters/ that runs on your computer and writes edits to your source files. Turn it on only if you or your agent made it.' }),
          h('button', { type: 'button', text: 'Turn it on', onclick: () => trustAdapter(a.id) }),
        ),
      );
    }
    for (const problem of s.adapterProblems || []) notices.push(h('div', { class: 'notice', text: `An adapter is off. ${problem}` }));
    if (s.adapter && s.adapterTrial > 0) {
      notices.push(h('div', { class: 'notice calm', text: `The adapter "${s.adapter}" is new. Its next ${s.adapterTrial} ${s.adapterTrial === 1 ? 'write asks' : 'writes ask'} for your OK first.` }));
    }
    $('notices').replaceChildren(...notices);
  }
  renderHistory();
}

function renderHistory() {
  const list = $('history');
  const edits = (ui.server?.edits || []).slice(-12).reverse();
  if (edits.length === 0) {
    list.replaceChildren(h('li', { class: 'empty', text: 'Nothing edited yet.' }));
    return;
  }
  const labels = {
    applied: 'Applied',
    undone: 'Undone',
    failed: 'Agent could not apply it',
    cancelled: 'Cancelled',
    conflict: 'Conflict',
  };
  list.replaceChildren(
    ...edits.map((e) => {
      let stateText = labels[e.status];
      if (e.status === 'pending') stateText = ui.server.agentConnected ? 'Sent to agent' : 'No agent connected';
      if (e.status === 'applied' && e.appliedBy === 'agent') stateText = 'Applied by agent';
      let name = e.change.property.startsWith('param:') ? e.change.property.split(':')[2] : e.change.property;
      if (e.change.scope === 'theme' && e.change.shared) name = `${e.change.shared.name ?? e.change.shared.selector} (whole site), ${name}`;
      return h(
        'li',
        { class: e.status, title: e.note || '' },
        h('span', { class: 'what', text: `${name}: ${e.change.from || '(none)'} to ${e.change.to}` }),
        h('span', { class: 'state', text: stateText }),
        e.status === 'pending' && e.request
          ? h('button', { class: 'link', type: 'button', text: 'Cancel', onclick: () => cancelRequest(e.request) })
          : null,
      );
    }),
  );
}

function renderSelection() {
  const box = $('selection');
  const sel = ui.selection;
  if (!sel) {
    box.replaceChildren(h('div', { class: 'empty', text: 'Click any element in the preview to select it.' }));
    return;
  }
  const el = sel.element;
  const name = el.tag + (el.id ? '#' + el.id : '') + el.classes.slice(0, 4).map((c) => '.' + c).join('');
  let src;
  if (sel.source) {
    src = h(
      'div',
      { class: 'src' },
      h('b', { text: `${sel.source.file}:${sel.source.line}` }),
      sel.source.confidence === 'exact' ? ' (exact source location)' : ' (best guess, your agent confirms it)',
    );
  } else {
    src = h('div', { class: 'src', text: 'Source location not found. Your agent finds it from the element itself.' });
  }
  const actions = [];
  const editors = matchingEditors();
  if (NO_CONTROLS_TAGS.has(el.tag) && editors.length === 0) {
    actions.push(
      h('p', { text: 'Tandem has no controls for what this element draws yet.' }),
      h('button', { class: 'build', type: 'button', text: 'Build an editor for this', onclick: () => requestBuild('build-editor') }),
    );
  }
  if (ui.server && !ui.server.adapter) {
    actions.push(
      h('p', { text: 'No adapter for this stack yet, so edits go to your agent as change requests.' }),
      h('button', {
        class: 'build secondary',
        type: 'button',
        text: 'Build an adapter for this stack',
        onclick: () => requestBuild('build-adapter'),
      }),
    );
  }
  box.replaceChildren(...[h('div', { class: 'el', text: name }), src, actions.length ? h('div', { class: 'actions' }, actions) : null].filter(Boolean));
}

function statusBadge(property) {
  const r = ui.results.get(property);
  if (!r) return null;
  if (r.path === 'applied') return h('span', { class: 'badge applied', text: 'Applied' });
  if (r.path === 'review') return h('span', { class: 'badge sent', text: 'Needs your OK' });
  if (r.agentConnected) return h('span', { class: 'badge sent', text: 'Sent to agent' });
  return h('span', { class: 'badge none', text: 'No agent connected' });
}

function entryProperties(entry, prefix) {
  if (prefix) return [prefix + entry.id];
  if (entry.control === 'four-sides') return SIDES.map((s) => sideProperty(entry.id, s));
  return [entry.id];
}

function reasonText(r) {
  if (!r) return '';
  if (r.path === 'applied') return r.note || '';
  if (r.path === 'review') return '';
  return r.reason || '';
}

/** What a new adapter wants to write, shown before it is written. */
function reviewCard(property) {
  const r = ui.results.get(property);
  if (!r || r.path !== 'review' || !r.proposal) return null;
  const p = r.proposal;
  const left = r.trialRemaining > 1 ? `Its next ${r.trialRemaining} writes ask first.` : 'This is the last write that asks first.';
  return h(
    'div',
    { class: 'review', role: 'group', 'aria-label': 'A write that needs your OK' },
    h('p', { text: `The adapter is new, so it shows you what it will write. ${left}` }),
    h('p', { class: 'review-file', text: `${p.patch.file}, line ${p.line}` }),
    h('pre', { class: 'review-diff' }, h('del', { text: p.lineBefore.trim() }), h('ins', { text: p.lineAfter.trim() })),
    h(
      'div',
      { class: 'review-actions' },
      h('button', { type: 'button', class: 'primary', text: 'Write it', onclick: () => answerProposal(property, true) }),
      h('button', { type: 'button', text: 'Send to agent instead', onclick: () => answerProposal(property, false) }),
    ),
  );
}

function renderSettingStatus(property) {
  for (const node of document.querySelectorAll('.setting')) {
    if (!node.dataset.properties.split(' ').includes(property)) continue;
    const props = node.dataset.properties.split(' ');
    node.querySelector('.badge-slot').replaceChildren(statusBadge(property) ?? '');
    const r = ui.results.get(property);
    const reason = node.querySelector('.reason');
    reason.textContent = reasonText(r);
    reason.hidden = !reason.textContent;
    node.querySelector('.review-slot').replaceChildren(reviewCard(property) ?? '');
    const written = node.querySelector('[data-written]');
    if (written) written.textContent = writtenText(props);
  }
}

function writtenText(props) {
  const parts = [];
  for (const p of props) {
    const r = ui.results.get(p);
    if (!r) continue;
    if (r.path === 'applied' && r.written) parts.push(r.written);
    else if (r.path === 'review') parts.push(`${r.written ?? p} (waiting for your OK)`);
    else if (r.path !== 'applied') parts.push(`${p}: ${currentValue(p)} (waiting for the agent)`);
  }
  return parts.join(', ') || 'Nothing yet. Change the setting to see what Tandem writes.';
}

function renderSetting(entry, prefix = '') {
  const key = prefix + entry.id;
  const props = entryProperties(entry, prefix);
  const mode = labelModeFor(key);
  const showing = mode === 'technical' ? entry.technical : entry.friendly;
  const other = mode === 'technical' ? entry.friendly : entry.technical;
  const open = ui.openTooltip === key;

  const title = h('span', { class: 'setting-title' + (mode === 'technical' ? ' technical' : ''), text: showing, id: `title-${key}` });
  const swap = h('button', {
    class: 'icon swap',
    type: 'button',
    text: '⇄',
    title: `Show the ${mode === 'technical' ? 'friendly label' : 'technical term'} (${other})`,
    'aria-label': `Switch this title to ${mode === 'technical' ? 'the friendly label' : 'the technical term'}: ${other}`,
    onclick: () => {
      ui.labelOverrides[key] = mode === 'technical' ? 'friendly' : 'technical';
      store.set('labelOverrides', ui.labelOverrides);
      renderSettings(`swap:${key}`);
    },
  });
  swap.dataset.focusKey = `swap:${key}`;
  const info = h('button', {
    class: 'icon info',
    type: 'button',
    text: 'i',
    'aria-label': `About ${showing}`,
    'aria-expanded': String(open),
    'aria-controls': `tip-${key}`,
    onclick: () => {
      ui.openTooltip = open ? null : key;
      renderSettings(`info:${key}`);
    },
  });
  info.dataset.focusKey = `info:${key}`;

  const tooltip = open
    ? h(
        'div',
        { class: 'tooltip', id: `tip-${key}`, role: 'note' },
        h('p', { class: 'what', text: entry.summary }),
        h('p', { text: entry.explain }),
        h(
          'dl',
          {},
          h('dt', { text: mode === 'technical' ? 'Friendly label' : 'Technical term' }),
          h('dd', { text: other }),
          h('dt', { text: 'Written' }),
          h('dd', { 'data-written': true, text: writtenText(props) }),
        ),
        h('a', { href: entry.docs, target: '_blank', rel: 'noreferrer noopener', text: 'Read the official docs' }),
      )
    : null;

  // In whole-site mode each setting says what will change, and a setting with nothing shared behind it is switched off.
  let scopeNote = null;
  const control = renderControl(entry, props);
  if (ui.scope === 'theme' && !prefix) {
    if (entry.id === 'text') {
      scopeNote = h('p', { class: 'scope-note off', text: 'Text belongs to this element only. Switch to This element to change it.' });
      for (const input of control.querySelectorAll('input, select')) input.disabled = true;
    } else {
      const lines = [];
      for (const p of props) {
        const hint = sharedHint(p);
        const inputs = control.querySelectorAll(`[data-property="${p}"], [data-range-for="${p}"], [data-color-for="${p}"], [data-color-text-for="${p}"]`);
        if (hint) lines.push(props.length > 1 ? `${p}: ${hint}` : hint);
        else for (const input of inputs) input.disabled = true;
      }
      // When every side comes from the same place, say it once.
      const hints = [...new Set(props.map((p) => sharedHint(p) ?? ''))];
      const unique = hints.length === 1 && hints[0] ? hints : [...new Set(lines)];
      scopeNote = unique.length
        ? h('div', { class: 'scope-note' }, unique.map((t) => h('p', { text: t })))
        : h('p', { class: 'scope-note off', text: 'No shared style sets this here. Switch to This element to change it.' });
    }
  }

  const r = props.map((p) => ui.results.get(p)).filter(Boolean).pop();
  const node = h(
    'div',
    { class: 'setting', role: 'group', 'aria-labelledby': `title-${key}` },
    h('div', { class: 'setting-head' }, title, swap, info, h('span', { class: 'badge-slot' }, statusBadge(props.filter((p) => ui.results.has(p)).pop()))),
    control,
    scopeNote,
    h('p', { class: 'reason', text: reasonText(r), hidden: !reasonText(r) }),
    h('div', { class: 'review-slot' }, reviewCard(props.filter((p) => ui.results.get(p)?.path === 'review').pop()) ?? ''),
    tooltip,
  );
  node.dataset.properties = props.join(' ');
  return node;
}

/** A text box for one CSS value. Arrow keys nudge pixel values. Enter or leaving the box commits. */
function valueInput(property, label) {
  const input = h('input', { type: 'text', value: currentValue(property), 'aria-label': label, spellcheck: false, autocomplete: 'off' });
  input.dataset.property = property;
  const read = () => normalizeLength(property, input.value);
  input.addEventListener('input', () => {
    const ok = validFor(property, read());
    input.classList.toggle('invalid', !ok);
    if (ok) previewChange(property, read());
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const n = pxNumber(read());
    if (n === null) return;
    e.preventDefault();
    const step = (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
    input.value = `${Math.round((n + step) * 100) / 100}px`;
    input.dispatchEvent(new Event('input'));
  });
  input.addEventListener('change', () => {
    const value = read();
    if (!value || !validFor(property, value)) {
      input.classList.remove('invalid');
      input.value = currentValue(property);
      toOverlay({ type: 'clear-preview', property, restore: true });
      return;
    }
    input.value = value;
    commit(property, value);
  });
  return input;
}

function renderControl(entry, props) {
  const property = props[0];
  const label = entry.friendly;
  switch (entry.control) {
    case 'four-sides':
      return h(
        'div',
        { class: 'sides' },
        SIDES.map((side, i) => h('label', {}, side[0].toUpperCase() + side.slice(1), valueInput(props[i], `${label}, ${side}`))),
      );
    case 'length': {
      const text = valueInput(property, label);
      text.classList.add('value');
      const start = pxNumber(currentValue(property));
      const range = h('input', {
        type: 'range',
        min: entry.min ?? 0,
        max: Math.max(entry.max ?? 200, start ?? 0),
        step: entry.step ?? 1,
        value: start ?? 0,
        'aria-label': `${label} slider, in pixels`,
      });
      range.dataset.rangeFor = property;
      // Dragging previews on the live page. Letting go commits once, so one drag is one undo step.
      range.addEventListener('input', () => {
        text.value = `${range.value}px`;
        previewChange(property, text.value);
      });
      range.addEventListener('change', () => commit(property, `${range.value}px`));
      return h('div', { class: 'control' }, range, text);
    }
    case 'slider':
    case 'number': {
      const number = h('input', {
        type: 'number',
        class: 'value',
        min: entry.min,
        max: entry.max,
        step: entry.step ?? 'any',
        value: currentValue(property),
        'aria-label': label,
      });
      number.dataset.property = property;
      number.addEventListener('input', () => previewChange(property, number.value));
      number.addEventListener('change', () => number.value !== '' && commit(property, number.value));
      if (entry.control === 'number') return h('div', { class: 'control' }, number);
      const range = h('input', {
        type: 'range',
        min: entry.min ?? 0,
        max: entry.max ?? 100,
        step: entry.step ?? 1,
        value: currentValue(property) || 0,
        'aria-label': `${label} slider`,
      });
      range.dataset.rangeFor = property;
      range.addEventListener('input', () => {
        number.value = range.value;
        previewChange(property, range.value);
      });
      range.addEventListener('change', () => commit(property, range.value));
      return h('div', { class: 'control' }, range, number);
    }
    case 'select': {
      const value = currentValue(property);
      const options = [...(entry.options || [])];
      if (value && !options.some((o) => String(o.value) === value)) options.unshift({ value, label: `${value} (current)` });
      const select = h(
        'select',
        { 'aria-label': label },
        options.map((o) => h('option', { value: String(o.value), text: o.label, selected: String(o.value) === value })),
      );
      select.dataset.property = property;
      select.addEventListener('change', () => {
        previewChange(property, select.value);
        commit(property, select.value);
      });
      return h('div', { class: 'control' }, select);
    }
    case 'color': {
      const value = currentValue(property);
      const picker = h('input', { type: 'color', value: toHex(value), 'aria-label': `${label} picker` });
      const text = h('input', {
        type: 'text',
        value: isTransparent(value) ? 'transparent' : toHex(value),
        'aria-label': `${label} as a hex code`,
        spellcheck: false,
      });
      picker.dataset.colorFor = property;
      text.dataset.colorTextFor = property;
      picker.addEventListener('input', () => {
        text.value = picker.value;
        previewChange(property, picker.value);
      });
      picker.addEventListener('change', () => commit(property, picker.value));
      text.addEventListener('keydown', (e) => e.key === 'Enter' && text.blur());
      text.addEventListener('change', () => {
        const v = text.value.trim();
        if (!/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v) && !CSS.supports('color', v)) {
          text.value = toHex(currentValue(property));
          return;
        }
        if (/^#[0-9a-f]{6}$/i.test(v)) picker.value = v.toLowerCase();
        previewChange(property, v);
        commit(property, v.toLowerCase());
      });
      return h('div', { class: 'control' }, picker, text);
    }
    case 'text': {
      const value = currentValue(property);
      const isElementText = property === 'text';
      const input = h('input', {
        type: 'text',
        value,
        'aria-label': label,
        disabled: isElementText && ui.selection.element.text === null,
        placeholder: isElementText && ui.selection.element.text === null ? 'This element holds other elements. Select the text itself.' : '',
      });
      input.dataset.property = property;
      input.addEventListener('input', () => previewChange(property, input.value));
      input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());
      input.addEventListener('change', () => commit(property, input.value));
      return h('div', { class: 'control' }, input);
    }
  }
  return h('div', { class: 'control', text: `Unknown control type: ${entry.control}` });
}

/** Refresh the numbers in the controls after the page changed, without disturbing the one in use. */
function updateControlValues() {
  const active = document.activeElement;
  for (const input of document.querySelectorAll('#settings [data-property]')) {
    if (input === active) continue;
    const v = currentValue(input.dataset.property);
    if (input.tagName === 'SELECT') {
      if ([...input.options].some((o) => o.value === v)) input.value = v;
    } else input.value = v;
  }
  for (const range of document.querySelectorAll('#settings [data-range-for]')) {
    if (range === active) continue;
    const v = currentValue(range.dataset.rangeFor);
    const n = pxNumber(v) ?? (v !== '' && !Number.isNaN(Number(v)) ? Number(v) : null);
    if (n !== null) range.value = n;
  }
  for (const picker of document.querySelectorAll('#settings [data-color-for]')) {
    if (picker !== active) picker.value = toHex(currentValue(picker.dataset.colorFor));
  }
  for (const text of document.querySelectorAll('#settings [data-color-text-for]')) {
    const v = currentValue(text.dataset.colorTextFor);
    if (text !== active) text.value = isTransparent(v) ? 'transparent' : toHex(v);
  }
}

function matchesSearch(entry) {
  const q = ui.search.trim().toLowerCase();
  // Search matches both names, whichever is showing.
  return !q || entry.friendly.toLowerCase().includes(q) || entry.technical.toLowerCase().includes(q);
}

function renderSettings(focusKey) {
  const root = $('settings');
  if (!ui.selection) {
    root.replaceChildren();
    return;
  }
  const sections = [];
  for (const editor of matchingEditors()) {
    const settings = editor.settings.filter(matchesSearch);
    if (settings.length) {
      sections.push(h('section', { class: 'group' }, h('h2', { text: editor.title }), settings.map((s) => renderSetting(s, `param:${editor.id}:`))));
    }
  }
  const groups = [...ui.groups, ...new Set(ui.entries.map((e) => e.group).filter((g) => !ui.groups.includes(g)))];
  for (const group of groups) {
    const entries = ui.entries.filter((e) => e.group === group && matchesSearch(e));
    if (entries.length) sections.push(h('section', { class: 'group' }, h('h2', { text: group }), entries.map((e) => renderSetting(e))));
  }
  if (sections.length === 0) sections.push(h('div', { class: 'no-results', text: `No setting is called "${ui.search}" in either naming.` }));
  root.replaceChildren(...sections);
  if (focusKey) root.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`)?.focus();
}

function renderLabelSwitch() {
  $('labels-friendly').setAttribute('aria-pressed', String(ui.labelMode === 'friendly'));
  $('labels-technical').setAttribute('aria-pressed', String(ui.labelMode === 'technical'));
}

const SCOPE_HELP = {
  element:
    'This element: changes only the element you selected. Developers call this a local change or an override. If the element is part of a reused component, the change shows wherever that component is used.',
  theme:
    'Whole site: changes the shared style behind the value, so every place that uses it changes with it. That shared style is either a theme value (a CSS variable, also called a design token) or a shared CSS rule. Each setting says which one it will change.',
};

function renderScope() {
  $('scope-element').setAttribute('aria-pressed', String(ui.scope === 'element'));
  $('scope-theme').setAttribute('aria-pressed', String(ui.scope === 'theme'));
  document.querySelector('.panel').classList.toggle('scope-theme', ui.scope === 'theme');
  $('scope-now').textContent = ui.scope === 'theme' ? 'Applies everywhere.' : 'Applies here only.';
  $('scope-info').setAttribute('aria-expanded', String(ui.scopeHelpOpen));
  const help = $('scope-help');
  help.hidden = !ui.scopeHelpOpen;
  help.replaceChildren(
    h('p', { text: SCOPE_HELP.element }),
    h('p', { text: SCOPE_HELP.theme }),
    h('a', { href: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Using_CSS_custom_properties', target: '_blank', rel: 'noreferrer noopener', text: 'Read about CSS variables in the official docs' }),
  );
}

function setScope(scope) {
  if (ui.scope === scope) return;
  ui.scope = scope;
  store.set('scope', scope);
  ui.results.clear();
  previewBase.clear();
  // The overlay works out what is shared behind each value and answers with a fresh snapshot.
  toOverlay({ type: 'scope', scope });
  renderScope();
  renderSettings();
}

/** A first-run card. It shows until the user closes it, once per browser. */
function renderWelcome() {
  const box = $('welcome');
  if (store.get('welcomed', false)) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  const s = ui.server;
  const path = !s
    ? ''
    : s.adapter
      ? `Tandem can write most edits on this project straight to your source files (adapter: ${s.adapter}).`
      : 'On this project your edits go to your agent as exact change requests. Tell it "apply my Tandem edits" when you are ready.';
  box.hidden = false;
  box.replaceChildren(
    h('h2', { text: 'Welcome to Tandem' }),
    h('p', { text: 'Your site is on the left, live. This panel edits it.' }),
    h(
      'ol',
      {},
      h('li', { text: 'Click any element in the preview to select it.' }),
      h('li', { text: 'Change a setting here. The preview updates at once.' }),
      h('li', { text: 'Look at the badge beside the setting: "Applied" is written to your code, "Sent to agent" is waiting for your agent.' }),
      h('li', { text: 'Use "This element" or "Whole site" to choose how far a change reaches. Undo is always Cmd+Z or Ctrl+Z.' }),
    ),
    path ? h('p', { class: 'welcome-path', text: path }) : null,
    h('p', { text: 'Every setting has an i button that explains it and links to the official docs.' }),
    h('button', {
      type: 'button',
      id: 'welcome-close',
      text: 'Got it',
      onclick: () => {
        store.set('welcomed', true);
        renderWelcome();
      },
    }),
  );
}

function renderAll() {
  renderWelcome();
  renderScope();
  renderChrome();
  renderSelection();
  renderSettings();
  renderLabelSwitch();
}

// ---------- wiring ----------

function setLabelMode(mode) {
  ui.labelMode = mode;
  ui.labelOverrides = {};
  store.set('labels', mode);
  store.set('labelOverrides', {});
  renderLabelSwitch();
  renderSettings();
}
$('scope-element').addEventListener('click', () => setScope('element'));
$('scope-theme').addEventListener('click', () => setScope('theme'));
$('scope-info').addEventListener('click', () => {
  ui.scopeHelpOpen = !ui.scopeHelpOpen;
  renderScope();
});
$('labels-friendly').addEventListener('click', () => setLabelMode('friendly'));
$('labels-technical').addEventListener('click', () => setLabelMode('technical'));

function setSelectMode(on) {
  ui.selectMode = on;
  $('mode-select').setAttribute('aria-pressed', String(on));
  $('mode-use').setAttribute('aria-pressed', String(!on));
  toOverlay({ type: 'mode', selectMode: on });
}
$('mode-select').addEventListener('click', () => setSelectMode(true));
$('mode-use').addEventListener('click', () => setSelectMode(false));

$('undo').addEventListener('click', () => ui.server?.canUndo && history('undo'));
$('redo').addEventListener('click', () => ui.server?.canRedo && history('redo'));
$('search').addEventListener('input', (e) => {
  ui.search = e.target.value;
  renderSettings();
});

document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'range';
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !typing) {
    e.preventDefault();
    history(e.shiftKey ? 'redo' : 'undo');
  }
  if (e.key === 'Escape' && ui.scopeHelpOpen) {
    ui.scopeHelpOpen = false;
    renderScope();
    $('scope-info').focus();
    return;
  }
  if (e.key === 'Escape' && ui.openTooltip) {
    const key = ui.openTooltip;
    ui.openTooltip = null;
    renderSettings(`info:${key}`);
  }
});

async function loadDictionary() {
  const dict = await api('/dictionary');
  ui.entries = dict.entries;
  ui.editors = dict.editors;
  ui.groups = dict.groups;
}

async function refreshState() {
  try {
    ui.server = await api('/state');
    renderChrome();
    renderSelection();
  } catch {
    // The daemon stopped. The next event stream reconnect brings the panel back.
  }
}

async function start() {
  await loadDictionary();
  ui.server = await api('/state');
  renderAll();
  initOverlay();
  const events = new EventSource(API + '/events');
  let editorCount = ui.editors.length;
  events.addEventListener('state', async () => {
    await refreshState();
    // A generated editor may have arrived from the agent.
    await loadDictionary();
    if (ui.editors.length !== editorCount) {
      editorCount = ui.editors.length;
      renderSelection();
      renderSettings();
    }
  });
}

start().catch((err) => toast(err.message, true));

// Exposed for tests and for debugging from the browser console.
window.__tandem = { ui };
