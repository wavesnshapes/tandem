/**
 * The React with Tailwind adapter.
 *
 * locate() finds the JSX element behind a selected DOM element. It trusts a source
 * hint from the framework when there is one, and otherwise accepts a match only when
 * exactly one JSX element in the project has the same tag, the same classes and the
 * same text. apply() rewrites one class or one piece of text and nothing else.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import ts from 'typescript';
import type {
  Adapter, AdapterContext, Applicability, Edit, ElementSnapshot, FilePatch, ProjectInfo, SourceLocation,
} from '../../../packages/adapter-kit/src/index.ts';
import { editClassList, planClass } from './tailwind.ts';

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.next', '.tandem', '.vite', '.turbo', '.cache']);
const MAX_FILES = 3000;

interface ClassAttr {
  /** Offsets of the class list text inside the file (between the quotes). */
  start: number;
  end: number;
  value: string;
}

interface JsxInfo {
  file: string;
  tag: string;
  line: number;
  column: number;
  /** Offset just after the tag name, where a className attribute can be inserted. */
  afterTagName: number;
  /** null: no className. "dynamic": className is an expression Tandem will not rewrite. */
  classAttr: ClassAttr | null | 'dynamic';
  /** The element's text when its only child is plain text. */
  text: { start: number; end: number; value: string } | null;
  /** True when the element has children other than a single plain text. */
  mixedChildren: boolean;
  /** True when the element spreads props, so a class may arrive from elsewhere. */
  hasSpread: boolean;
}

const cache = new Map<string, { mtime: number; elements: JsxInfo[] }>();

function listSourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (out.length >= MAX_FILES) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (SKIP_DIRS.has(name) || name.startsWith('.')) continue;
      const abs = join(dir, name);
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(abs);
      else if (/\.(tsx|jsx)$/.test(name) || (/\.js$/.test(name) && !/\.(config|min)\.js$/.test(name))) out.push(abs);
    }
  };
  walk(root);
  return out;
}

function normalizeText(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function parseFile(root: string, abs: string): JsxInfo[] {
  const mtime = statSync(abs).mtimeMs;
  const hit = cache.get(abs);
  if (hit && hit.mtime === mtime) return hit.elements;
  const text = readFileSync(abs, 'utf8');
  const elements: JsxInfo[] = [];
  if (text.includes('<')) {
    const sf = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, true, abs.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JSX);
    const file = relative(root, abs).split(sep).join('/');
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node)) elements.push(describe(sf, file, node.openingElement, node));
      else if (ts.isJsxSelfClosingElement(node)) elements.push(describe(sf, file, node, null));
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  cache.set(abs, { mtime, elements });
  return elements;
}

function describe(sf: ts.SourceFile, file: string, open: ts.JsxOpeningLikeElement, el: ts.JsxElement | null): JsxInfo {
  const pos = sf.getLineAndCharacterOfPosition(open.getStart(sf));
  let classAttr: JsxInfo['classAttr'] = null;
  let hasSpread = false;
  for (const attr of open.attributes.properties) {
    if (ts.isJsxSpreadAttribute(attr)) {
      hasSpread = true;
      continue;
    }
    if (!ts.isJsxAttribute(attr) || attr.name.getText(sf) !== 'className') continue;
    let init: ts.Node | undefined = attr.initializer;
    if (init && ts.isJsxExpression(init)) init = init.expression;
    if (init && (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init))) {
      const start = init.getStart(sf) + 1;
      const end = init.getEnd() - 1;
      const raw = sf.text.slice(start, end);
      classAttr = raw.includes('\\') || raw.includes('\n') ? 'dynamic' : { start, end, value: raw };
    } else {
      classAttr = 'dynamic';
    }
  }
  let text: JsxInfo['text'] = null;
  let mixedChildren = false;
  if (el) {
    const kids = el.children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces));
    if (kids.length === 1 && ts.isJsxText(kids[0])) {
      const raw = kids[0].getFullText(sf);
      const lead = raw.length - raw.trimStart().length;
      const start = kids[0].getFullStart() + lead;
      const value = raw.trim();
      text = { start, end: start + value.length, value };
    } else if (kids.length > 0) {
      mixedChildren = true;
    }
  }
  return {
    file,
    tag: open.tagName.getText(sf),
    line: pos.line + 1,
    column: pos.character + 1,
    afterTagName: open.tagName.getEnd(),
    classAttr,
    text,
    mixedChildren,
    hasSpread,
  };
}

function sameClasses(el: ElementSnapshot, info: JsxInfo): boolean {
  if (info.classAttr === 'dynamic') return false;
  const source = (info.classAttr ? info.classAttr.value : '').split(/\s+/).filter(Boolean).sort();
  const dom = [...el.classes].sort();
  return source.length === dom.length && source.every((c, i) => c === dom[i]);
}

function toLocation(info: JsxInfo, confidence: 'exact' | 'guess'): SourceLocation {
  return { file: info.file, line: info.line, column: info.column, confidence, data: info };
}

export const reactTailwind: Adapter = {
  name: 'react-tailwind',

  async detect(project: ProjectInfo) {
    const deps = new Set(project.dependencies);
    const react = deps.has('react');
    const tailwind = deps.has('tailwindcss') || deps.has('@tailwindcss/vite') || deps.has('@tailwindcss/postcss');
    if (react && tailwind) return 'high';
    return 'none';
  },

  async locate(el: ElementSnapshot, ctx: AdapterContext) {
    const tag = el.tag.toLowerCase();

    // 1. A source hint from the framework, checked against the file before it is trusted.
    for (const hint of el.sourceHints ?? []) {
      if (!hint.file || !hint.line) continue;
      const abs = isAbsolute(hint.file) ? hint.file : join(ctx.root, hint.file);
      const rel = relative(ctx.root, abs);
      if (rel.startsWith('..') || !existsSync(abs) || !/\.(tsx|jsx|js)$/.test(abs)) continue;
      const onLine = parseFile(ctx.root, abs).filter((e) => e.line === hint.line && e.tag === tag);
      const exact = onLine.length === 1 ? onLine[0] : onLine.find((e) => e.column === hint.column);
      if (exact) return toLocation(exact, 'exact');
    }

    // 2. Search the project. Accept only a single, well-identified match.
    const candidates: { info: JsxInfo; strong: boolean }[] = [];
    for (const abs of listSourceFiles(ctx.root)) {
      let elements: JsxInfo[];
      try {
        elements = parseFile(ctx.root, abs);
      } catch {
        continue;
      }
      for (const info of elements) {
        if (info.tag !== tag || info.hasSpread || !sameClasses(el, info)) continue;
        let textMatched = false;
        if (el.text !== null && info.text) {
          if (normalizeText(info.text.value) !== normalizeText(el.text)) continue;
          textMatched = true;
        } else if (el.text !== null && !info.mixedChildren && !info.text && normalizeText(el.text) !== '') {
          continue; // The page shows text and this JSX element is empty.
        }
        candidates.push({ info, strong: el.classes.length > 0 || textMatched });
      }
    }
    if (candidates.length === 1 && candidates[0].strong) return toLocation(candidates[0].info, 'exact');
    if (candidates.length > 0) return toLocation(candidates[0].info, 'guess');
    return null;
  },

  async canApply(edit: Edit, at: SourceLocation): Promise<Applicability> {
    try {
      build(edit, at);
      return true;
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  },

  async apply(edit: Edit, at: SourceLocation): Promise<FilePatch> {
    return build(edit, at);
  },
};

function build(edit: Edit, at: SourceLocation): FilePatch {
  const info = at.data as JsxInfo | undefined;
  if (!info || at.confidence !== 'exact') throw new Error('The source location is not certain.');
  const { property, from, to } = edit.change;

  if (property === 'text') {
    if (!info.text) throw new Error('The text of this element is not plain text in the source (it may come from a variable).');
    if (normalizeText(info.text.value) !== normalizeText(from)) throw new Error('The text in the source differs from the text on the page.');
    if (/[{}<>]/.test(to)) throw new Error('The new text contains characters that have a special meaning in JSX.');
    if (!to.trim()) throw new Error('Removing all text is left to the agent.');
    return { file: info.file, before: info.text.value, after: to.trim(), range: [info.text.start, info.text.end], written: to.trim() };
  }

  const plan = planClass(property, to);
  if (!plan) throw new Error(`The React and Tailwind adapter has no certain class for ${property}: ${to}.`);
  if (info.classAttr === 'dynamic') throw new Error('The classes of this element are computed in code, not written as plain text.');
  if (info.classAttr === null) {
    return {
      file: info.file,
      before: '',
      after: ` className="${plan.className}"`,
      range: [info.afterTagName, info.afterTagName],
      written: plan.className,
    };
  }
  const result = editClassList(info.classAttr.value, plan);
  if (!result.ok) throw new Error(result.reason);
  const start = info.classAttr.start + result.start;
  return {
    file: info.file,
    before: result.before,
    after: result.after,
    range: [start, start + result.before.length],
    written: plan.className,
  };
}

export default reactTailwind;
