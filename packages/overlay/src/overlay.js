/*
 * The Tandem overlay. The proxy injects this script into every HTML page of the preview.
 *
 * It highlights and selects elements, reports what was selected, and applies changes to
 * the live page for instant preview. It only wakes up inside the Tandem editor window,
 * so opening the preview address on its own shows the project exactly as it is.
 */
(() => {
  if (window.__tandemOverlay) return;
  let parentIsEditor = false;
  try {
    parentIsEditor = window.parent !== window && window.parent.location.pathname.startsWith('/__tandem');
  } catch {
    parentIsEditor = false;
  }
  if (!parentIsEditor) return;
  window.__tandemOverlay = true;

  const PROPS = new Set();
  let selectMode = true;
  let selected = null;
  let lastSelector = null;
  let hovered = null;
  /** Inline values the page had before a preview touched them: element -> Map(property -> value). */
  const previews = new Map();
  let textPreview = null;
  /** "element" edits the selected element. "theme" edits the shared rule or theme variable behind a value. */
  let scope = 'element';
  /** For the selected element: property -> { info, rule } describing the shared source of its value. */
  let sharedSources = new Map();
  /** Whole-site previews in place: property -> function that puts the old value back. */
  const themePreviews = new Map();

  // The overlay's own elements live in a shadow root so page styles cannot reach them.
  const host = document.createElement('tandem-overlay');
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      .box { position: fixed; box-sizing: border-box; pointer-events: none; display: none; }
      .hover { border: 1px dashed #2563eb; background: rgba(37, 99, 235, 0.06); }
      .selected { border: 2px solid #2563eb; }
      .tag { position: absolute; left: -2px; top: -22px; height: 20px; padding: 0 6px; font: 600 11px/20px system-ui, sans-serif;
             color: #fff; background: #2563eb; border-radius: 4px 4px 0 0; white-space: nowrap; }
      .tag.below { top: auto; bottom: -22px; border-radius: 0 0 4px 4px; }
    </style>
    <div class="box hover"></div>
    <div class="box selected"><div class="tag"></div></div>`;
  const hoverBox = shadow.querySelector('.hover');
  const selectedBox = shadow.querySelector('.selected');
  const tagLabel = shadow.querySelector('.tag');
  const mount = () => document.documentElement.appendChild(host);
  if (document.documentElement) mount();

  const send = (message) => window.parent.postMessage({ source: 'tandem-overlay', ...message }, window.location.origin);

  function place(box, el) {
    if (!el || !el.isConnected) {
      box.style.display = 'none';
      return;
    }
    const r = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = r.width + 'px';
    box.style.height = r.height + 'px';
  }

  function refreshBoxes() {
    place(hoverBox, selectMode && hovered !== selected ? hovered : null);
    place(selectedBox, selected);
    if (selected && selected.isConnected) {
      tagLabel.textContent = describe(selected);
      tagLabel.classList.toggle('below', selected.getBoundingClientRect().top < 24);
    }
  }

  function describe(el) {
    const cls = [...el.classList].slice(0, 2).map((c) => '.' + c).join('');
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + cls;
  }

  /** A selector that finds the element again, as short as it can be while staying unique. */
  function selectorFor(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id) && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {
        parts.unshift('#' + node.id);
        break;
      }
      const tag = node.tagName.toLowerCase();
      if (node === document.body) {
        parts.unshift('body');
        break;
      }
      const sameTag = node.parentElement ? [...node.parentElement.children].filter((c) => c.tagName === node.tagName) : [node];
      parts.unshift(sameTag.length > 1 ? `${tag}:nth-of-type(${sameTag.indexOf(node) + 1})` : tag);
      node = node.parentElement;
    }
    return parts.join(' > ');
  }

  /** Source locations some frameworks leave in the DOM during development. */
  function sourceHints(el) {
    const hints = [];
    const astroFile = el.getAttribute('data-astro-source-file');
    if (astroFile) {
      const [line, column] = (el.getAttribute('data-astro-source-loc') || '').split(':').map(Number);
      hints.push({ kind: 'astro', file: astroFile, line: line || undefined, column: column || undefined });
    }
    const explicit = el.getAttribute('data-tandem-source') || el.getAttribute('data-source');
    if (explicit) {
      const m = /^(.*?):(\d+)(?::(\d+))?$/.exec(explicit);
      if (m) hints.push({ kind: 'attribute', file: m[1], line: Number(m[2]), column: m[3] ? Number(m[3]) : undefined });
    }
    // React (17 and 18) keeps the JSX location on the element's fiber in development builds.
    const fiberKey = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    const debug = fiberKey && el[fiberKey] && el[fiberKey]._debugSource;
    if (debug && debug.fileName) {
      hints.push({ kind: 'react-fiber', file: debug.fileName, line: debug.lineNumber, column: debug.columnNumber });
    }
    return hints;
  }

  function onlyText(el) {
    if (el.children.length > 0) return null;
    return el.textContent;
  }

  /** Every style rule that applies right now, in document order. Rules in other origins cannot be read and are skipped. */
  function activeRules() {
    const out = [];
    const walk = (list, conditional) => {
      for (const rule of list) {
        if (rule instanceof CSSStyleRule) out.push({ rule, conditional });
        else if (rule instanceof CSSMediaRule) {
          if (matchMedia(rule.conditionText).matches) walk(rule.cssRules, true);
        } else if (typeof CSSContainerRule !== 'undefined' && rule instanceof CSSContainerRule) walk(rule.cssRules, true);
        else if (rule instanceof CSSSupportsRule) walk(rule.cssRules, true);
        else if (rule.cssRules && !(rule instanceof CSSKeyframesRule)) walk(rule.cssRules, conditional);
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        walk(sheet.cssRules, !!(sheet.media && sheet.media.length && !matchMedia(sheet.media.mediaText).matches));
      } catch {
        // A stylesheet from another origin.
      }
    }
    return out;
  }

  const PROBES = ['1px', '7px', 'rgb(1, 2, 3)', '0.37', '700', '300', 'none', 'flex', 'block', 'right', 'center', 'column', 'row', 'italic', 'normal', 'uppercase', 'underline', 'dashed', 'solid', 'hidden', 'visible', 'wrap', 'nowrap', 'flex-end'];

  /**
   * Find, for each property, the rule that really decides the element's value.
   * A rule is the deciding one when changing the property in it changes what the
   * element shows. The rule is put back at once.
   */
  function findSharedSources(el) {
    const found = new Map();
    const matched = activeRules().filter(({ rule }) => {
      try {
        return el.matches(rule.selectorText);
      } catch {
        return false;
      }
    });
    if (matched.length === 0) return found;
    const cs = getComputedStyle(el);
    for (const prop of PROPS) {
      const candidates = matched.filter(({ rule }) => rule.style.getPropertyValue(prop) !== '');
      if (candidates.length === 0) continue;
      const shown = cs.getPropertyValue(prop);
      for (let i = candidates.length - 1; i >= 0; i--) {
        const { rule, conditional } = candidates[i];
        const declared = rule.style.getPropertyValue(prop).trim();
        const priority = rule.style.getPropertyPriority(prop);
        const saved = rule.style.cssText;
        rule.style.removeProperty(prop);
        let decides = getComputedStyle(el).getPropertyValue(prop) !== shown;
        // Taking it out can leave the same look (the rule repeats the default). Then try other values in its place.
        for (let k = 0; !decides && k < PROBES.length; k++) {
          if (!CSS.supports(prop, PROBES[k])) continue;
          rule.style.setProperty(prop, PROBES[k], priority);
          decides = getComputedStyle(el).getPropertyValue(prop) !== shown;
        }
        rule.style.cssText = saved;
        if (!decides) continue;
        const token = /^var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)$/.exec(declared);
        let count = 0;
        try {
          count = document.querySelectorAll(rule.selectorText).length;
        } catch {
          count = 0;
        }
        const info = token
          ? { kind: 'token', name: token[1], selector: rule.selectorText, conditional }
          : { kind: 'rule', selector: rule.selectorText, count, conditional };
        found.set(prop, { info, rule, priority });
        break;
      }
    }
    return found;
  }

  function refreshSharedSources() {
    sharedSources = scope === 'theme' && selected && selected.isConnected ? findSharedSources(selected) : new Map();
  }

  function previewShared(property, value) {
    const source = sharedSources.get(property);
    if (!source) return;
    if (!themePreviews.has(property)) {
      if (source.info.kind === 'token') {
        const root = document.documentElement;
        const old = root.style.getPropertyValue(source.info.name);
        themePreviews.set(property, () => (old ? root.style.setProperty(source.info.name, old) : root.style.removeProperty(source.info.name)));
      } else {
        const saved = source.rule.style.cssText;
        themePreviews.set(property, () => (source.rule.style.cssText = saved));
      }
    }
    if (source.info.kind === 'token') document.documentElement.style.setProperty(source.info.name, value);
    else source.rule.style.setProperty(property, value, source.priority);
  }

  function restoreShared(property) {
    const restore = themePreviews.get(property);
    if (!restore) return false;
    themePreviews.delete(property);
    try {
      restore();
    } catch {
      // The stylesheet was replaced by a hot reload, which already removed the preview.
    }
    if (document.documentElement.getAttribute('style') === '') document.documentElement.removeAttribute('style');
    return true;
  }

  function snapshot(el) {
    const cs = getComputedStyle(el);
    const computed = {};
    for (const p of PROPS) computed[p] = cs.getPropertyValue(p).trim();
    const attributes = {};
    for (const a of el.attributes) {
      if (a.name !== 'class' && a.name !== 'style' && a.value.length < 200) attributes[a.name] = a.value;
    }
    const html = el.cloneNode(false).outerHTML;
    const inner = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    return {
      selector: selectorFor(el),
      tag: el.tagName.toLowerCase(),
      id: el.id || undefined,
      classes: [...el.classList],
      // While a text preview is showing, report the text the source still has.
      text: textPreview && textPreview.el === el ? textPreview.original : onlyText(el),
      html: html.replace(/><\/[^>]+>$/, '>') + (inner ? inner + (el.children.length ? ' ...' : '') : '') + `</${el.tagName.toLowerCase()}>`,
      attributes,
      computed,
      sourceHints: sourceHints(el),
      shared: el === selected && sharedSources.size ? Object.fromEntries([...sharedSources].map(([p, v]) => [p, v.info])) : undefined,
    };
  }

  function select(el) {
    selected = el;
    lastSelector = el ? selectorFor(el) : null;
    refreshSharedSources();
    refreshBoxes();
    send({ type: 'select', element: el ? snapshot(el) : null, url: location.pathname + location.search });
  }

  function isOurs(el) {
    return el === host || host.contains(el);
  }

  document.addEventListener(
    'mousemove',
    (e) => {
      if (!selectMode) return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (el && !isOurs(el) && el !== hovered) {
        hovered = el;
        refreshBoxes();
      }
    },
    true,
  );
  document.addEventListener('mouseleave', () => {
    hovered = null;
    refreshBoxes();
  });

  // In select mode a click picks the element and does nothing else.
  for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'submit']) {
    document.addEventListener(
      type,
      (e) => {
        if (!selectMode || isOurs(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (type === 'click' && e.target instanceof Element) select(e.target);
      },
      true,
    );
  }
  document.addEventListener(
    'keydown',
    (e) => {
      // Undo and redo belong to Tandem while the preview has focus, unless the user is typing.
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !typing) {
        e.preventDefault();
        send({ type: 'shortcut', action: e.shiftKey ? 'redo' : 'undo' });
      }
      if (e.key === 'Escape' && selectMode && selected) select(null);
    },
    true,
  );

  window.addEventListener('scroll', refreshBoxes, true);
  window.addEventListener('resize', refreshBoxes);

  function rememberInline(el, property) {
    if (!previews.has(el)) previews.set(el, new Map());
    const map = previews.get(el);
    if (!map.has(property)) map.set(property, { value: el.style.getPropertyValue(property), priority: el.style.getPropertyPriority(property) });
  }

  function clearPreview(el, property) {
    const map = previews.get(el);
    if (!map) return;
    for (const [prop, old] of [...map]) {
      if (property && prop !== property) continue;
      if (old.value) el.style.setProperty(prop, old.value, old.priority);
      else el.style.removeProperty(prop);
      map.delete(prop);
    }
    if (map.size === 0) previews.delete(el);
    if (el.getAttribute('style') === '') el.removeAttribute('style');
  }

  function clearAllPreviews() {
    for (const el of [...previews.keys()]) clearPreview(el);
    if (textPreview && textPreview.el.isConnected) textPreview.el.textContent = textPreview.original;
    textPreview = null;
  }

  window.addEventListener('message', (e) => {
    if (e.origin !== window.location.origin || !e.data || e.data.source !== 'tandem-editor') return;
    const msg = e.data;
    switch (msg.type) {
      case 'init':
        for (const p of msg.properties || []) PROPS.add(p);
        selectMode = msg.selectMode !== false;
        scope = msg.scope === 'theme' ? 'theme' : 'element';
        document.documentElement.style.cursor = selectMode ? 'default' : '';
        send({ type: 'ready', url: location.pathname + location.search });
        if (msg.selector) {
          const el = safeQuery(msg.selector);
          if (el) select(el);
        }
        break;
      case 'mode':
        selectMode = !!msg.selectMode;
        document.documentElement.style.cursor = selectMode ? 'default' : '';
        hovered = null;
        refreshBoxes();
        break;
      case 'scope':
        scope = msg.scope === 'theme' ? 'theme' : 'element';
        refreshSharedSources();
        if (selected && selected.isConnected) send({ type: 'refresh', element: snapshot(selected) });
        break;
      case 'preview': {
        // Show a change on the live page before it reaches the code.
        if (!selected) break;
        if (msg.scope === 'theme') {
          previewShared(msg.property, msg.value);
        } else if (msg.property === 'text') {
          if (!textPreview || textPreview.el !== selected) textPreview = { el: selected, original: selected.textContent };
          selected.textContent = msg.value;
        } else {
          rememberInline(selected, msg.property);
          selected.style.setProperty(msg.property, msg.value, 'important');
        }
        refreshBoxes();
        break;
      }
      case 'clear-preview':
        // The source now carries the value (or the edit was undone), so the inline preview goes away.
        if (msg.all) {
          clearAllPreviews();
          for (const p of [...themePreviews.keys()]) restoreShared(p);
        } else if (themePreviews.has(msg.property)) {
          // A whole-site preview stays once the source carries it. It is put back only on undo or cancel.
          if (msg.restore) restoreShared(msg.property);
          else themePreviews.delete(msg.property);
        } else if (selected) {
          if (msg.property === 'text') {
            if (textPreview && msg.restore && textPreview.el.isConnected) textPreview.el.textContent = textPreview.original;
            textPreview = null;
          } else clearPreview(selected, msg.property);
        }
        refreshBoxes();
        if (selected && selected.isConnected) send({ type: 'refresh', element: snapshot(selected) });
        break;
      case 'probe': {
        // The editor asks what the page shows right now, to check a write against the preview.
        const el = selected && selected.isConnected ? selected : lastSelector ? safeQuery(lastSelector) : null;
        send({ type: 'probe', id: msg.id, ...(el ? probe(el, msg.property) : { found: false }) });
        break;
      }
      case 'reselect': {
        const el = msg.selector ? safeQuery(msg.selector) : null;
        if (el) select(el);
        break;
      }
      case 'deselect':
        select(null);
        break;
      case 'refresh':
        refreshSharedSources();
        if (selected && selected.isConnected) send({ type: 'refresh', element: snapshot(selected) });
        break;
    }
  });

  let probeCanvas = null;
  /** A value in a form that compares equal however it was written (a color as its pixels). */
  function comparable(property, value) {
    const v = String(value).trim();
    if (/color/.test(property) && v) {
      try {
        probeCanvas = probeCanvas || document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        probeCanvas.canvas.width = probeCanvas.canvas.height = 1;
        probeCanvas.clearRect(0, 0, 1, 1);
        probeCanvas.fillStyle = '#000';
        probeCanvas.fillStyle = v;
        probeCanvas.fillRect(0, 0, 1, 1);
        return 'c:' + [...probeCanvas.getImageData(0, 0, 1, 1).data].join(',');
      } catch {
        return v;
      }
    }
    return v;
  }

  /** What the selected element shows for one property, and the same for elements like it. */
  function probe(el, property) {
    const read = (node) =>
      property === 'text' ? (onlyText(node) ?? (node.textContent || '').trim()) : comparable(property, getComputedStyle(node).getPropertyValue(property));
    const peers = {};
    const like = new Set(el.parentElement ? [...el.parentElement.children] : []);
    if (el.classList.length) {
      try {
        for (const node of document.querySelectorAll(`${el.tagName.toLowerCase()}.${CSS.escape(el.classList[0])}`)) like.add(node);
      } catch {
        // An unusual class name. Siblings are enough.
      }
    }
    let n = 0;
    for (const node of like) {
      if (node === el || isOurs(node) || node.contains(el) || el.contains(node)) continue;
      if (++n > 80) break;
      peers[selectorFor(node)] = read(node);
    }
    return { found: true, value: read(el), peers };
  }

  function safeQuery(selector) {
    try {
      return document.querySelector(selector);
    } catch {
      return null;
    }
  }

  // Hot reload replaces DOM nodes. Keep the selection attached to the element at the same place.
  let pending = false;
  const observer = new MutationObserver((records) => {
    // The overlay's own boxes and its inline previews are not page changes.
    if (records.every((r) => isOurs(r.target) || (r.target === selected && r.attributeName === 'style'))) return;
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      if (!host.isConnected) mount();
      if (selected && !selected.isConnected && lastSelector) {
        const again = safeQuery(lastSelector);
        selected = again;
        if (!again) send({ type: 'select', element: null, url: location.pathname + location.search });
      }
      if (selected) {
        lastSelector = selectorFor(selected);
        send({ type: 'refresh', element: snapshot(selected) });
      }
      refreshBoxes();
    });
  });
  const start = () => {
    if (!host.isConnected) mount();
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    send({ type: 'hello', url: location.pathname + location.search });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
