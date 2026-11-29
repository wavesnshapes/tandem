/**
 * Generated component editors, saved under `.tandem/editors/`.
 *
 * An editor file lists settings in the property dictionary format. A setting may
 * carry a `binding` that names a constant in a source file. Tandem rewrites the
 * literal of that constant directly. A setting with no binding goes to the agent
 * as a change request.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';
import type { FilePatch } from '../../adapter-kit/src/index.ts';
import type { DictionaryEntry } from '../../dictionary/src/index.ts';

export interface EditorSetting extends DictionaryEntry {
  binding?: { file: string; const: string };
  /** The value read from the source, filled in when the editor is loaded. */
  value?: string;
}

export interface GeneratedEditor {
  id: string;
  title: string;
  /** Which elements the editor applies to. */
  match: { selector?: string; tag?: string };
  /** The component's source file, relative to the project root. */
  source?: string;
  settings: EditorSetting[];
  /** The file the editor was loaded from, relative to the project root. */
  path: string;
}

export function loadEditors(root: string): GeneratedEditor[] {
  const dir = join(root, '.tandem', 'editors');
  if (!existsSync(dir)) return [];
  const out: GeneratedEditor[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!/\.(ya?ml|json)$/.test(name)) continue;
    try {
      const raw = parseYaml(readFileSync(join(dir, name), 'utf8'));
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.settings)) continue;
      const editor: GeneratedEditor = {
        id: String(raw.id ?? name.replace(/\.\w+$/, '')),
        title: String(raw.title ?? raw.id ?? name),
        match: raw.match ?? {},
        source: raw.source,
        settings: raw.settings,
        path: join('.tandem', 'editors', name),
      };
      for (const s of editor.settings) {
        if (s.binding) {
          const found = findConstLiteral(root, s.binding.file, s.binding.const);
          if (found.ok) s.value = found.text;
        }
      }
      out.push(editor);
    } catch {
      // A broken editor file is reported by `tandem check`, not here.
    }
  }
  return out;
}

type ConstLookup =
  | { ok: true; start: number; end: number; text: string; kind: 'number' | 'string' | 'boolean'; quote: string; line: number }
  | { ok: false; reason: string };

/** Find the literal assigned to a top-level `const NAME = <literal>`. It must be unique. */
export function findConstLiteral(root: string, file: string, name: string): ConstLookup {
  const abs = join(root, file);
  if (!existsSync(abs)) return { ok: false, reason: `${file} does not exist.` };
  const text = readFileSync(abs, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const hits: ts.VariableDeclaration[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) hits.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (hits.length === 0) return { ok: false, reason: `No constant named ${name} in ${file}.` };
  if (hits.length > 1) return { ok: false, reason: `${name} is declared more than once in ${file}.` };
  let init = hits[0].initializer;
  if (!init) return { ok: false, reason: `${name} has no value in ${file}.` };
  const line = sf.getLineAndCharacterOfPosition(init.getStart(sf)).line + 1;
  if (ts.isPrefixUnaryExpression(init) && init.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(init.operand)) {
    return { ok: true, start: init.getStart(sf), end: init.getEnd(), text: init.getText(sf), kind: 'number', quote: '', line };
  }
  if (ts.isNumericLiteral(init)) {
    return { ok: true, start: init.getStart(sf), end: init.getEnd(), text: init.getText(sf), kind: 'number', quote: '', line };
  }
  if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
    const raw = init.getText(sf);
    const inner = raw.slice(1, -1);
    if (inner.includes('\\')) return { ok: false, reason: `${name} in ${file} contains escaped characters.` };
    return { ok: true, start: init.getStart(sf) + 1, end: init.getEnd() - 1, text: inner, kind: 'string', quote: raw[0], line };
  }
  if (init.kind === ts.SyntaxKind.TrueKeyword || init.kind === ts.SyntaxKind.FalseKeyword) {
    return { ok: true, start: init.getStart(sf), end: init.getEnd(), text: init.getText(sf), kind: 'boolean', quote: '', line };
  }
  return { ok: false, reason: `${name} in ${file} is not a plain number, text or true/false value.` };
}

/** Build the patch that sets a bound constant to a new value, or say why it can't be done. */
export function patchConst(
  root: string,
  binding: { file: string; const: string },
  to: string,
): { ok: true; patch: FilePatch; line: number } | { ok: false; reason: string } {
  const found = findConstLiteral(root, binding.file, binding.const);
  if (!found.ok) return found;
  let after = to;
  if (found.kind === 'number') {
    if (!/^-?\d+(\.\d+)?$/.test(to.trim())) return { ok: false, reason: `"${to}" is not a number.` };
    after = to.trim();
  } else if (found.kind === 'boolean') {
    if (to !== 'true' && to !== 'false') return { ok: false, reason: `"${to}" is not true or false.` };
  } else {
    if (to.includes(found.quote) || to.includes('\\') || to.includes('\n') || to.includes('${')) {
      return { ok: false, reason: 'The new text contains characters that need escaping.' };
    }
  }
  return {
    ok: true,
    line: found.line,
    patch: {
      file: binding.file,
      before: found.text,
      after,
      range: [found.start, found.end],
      written: `${binding.const} = ${found.kind === 'string' ? found.quote + after + found.quote : after}`,
    },
  };
}
