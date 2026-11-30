/**
 * The edit pipeline: every change made in the editor ends up here.
 *
 * With an adapter that is certain, Tandem writes the source itself. Otherwise the
 * change becomes an exact change request for the agent. Either way the edit is
 * appended to the edit log, so it can be undone and the agent can see it.
 * Undo and redo act on that log. Git is never involved.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { Adapter, Change, ElementSnapshot, FilePatch } from '../../adapter-kit/src/index.ts';
import { isApplicable } from '../../adapter-kit/src/index.ts';
import type { LocalAdapter } from './adapters.ts';
import { loadEditors, patchConst } from './editors.ts';
import { patchProblem, withTimeout } from './guard.ts';
import { recordWrite, trialRemaining } from './trust.ts';
import { patchShared } from './theme.ts';
import type { EditEntry, EditTarget, ProjectState, StoredPatch, TargetSource, TandemRequest } from './state.ts';

const GROUP_WINDOW_MS = 700;
const CONTEXT_CHARS = 40;

export interface CommitInput {
  target: ElementSnapshot;
  change: Change;
  /** Set by tests to control time. */
  now?: Date;
}

export interface CommitResult {
  entry: EditEntry;
  /** "applied": written to the source. "sent": waiting for the agent. "review": a new adapter's write waits for the user's OK. */
  path: 'applied' | 'sent' | 'review';
  /** How many more writes of this adapter will ask first. */
  trialRemaining?: number;
  written?: string;
  reason?: string;
  agentConnected: boolean;
}

export interface HistoryResult {
  ok: boolean;
  message: string;
  entries: EditEntry[];
}

export class Pipeline {
  state: ProjectState;
  adapter: Adapter | null;
  /** Set when the active adapter is one saved in the project. Such an adapter starts in a trial. */
  local: LocalAdapter | null = null;
  onChange: (kind: string, record: unknown) => void = () => {};

  constructor(state: ProjectState, adapter: Adapter | null, local: LocalAdapter | null = null) {
    this.state = state;
    this.adapter = adapter;
    this.local = local;
  }

  setAdapter(adapter: Adapter | null, local: LocalAdapter | null = null): void {
    this.adapter = adapter;
    this.local = local;
  }

  /** Writes of a project adapter that still ask first. Built-in adapters have no trial. */
  trialRemaining(): number {
    return this.local ? trialRemaining(this.state.root, this.local.id) : 0;
  }

  /** Find the source of an element without changing anything. Used for the selection. */
  async locate(target: ElementSnapshot): Promise<TargetSource | null> {
    if (!this.adapter) return hintSource(target, this.state.root);
    try {
      const loc = await withTimeout(this.adapter.locate(target, { root: this.state.root }), 'The adapter');
      if (loc) return { file: loc.file, line: loc.line, column: loc.column, confidence: loc.confidence };
    } catch {
      // Fall through to hints.
    }
    return hintSource(target, this.state.root);
  }

  async commit(input: CommitInput): Promise<CommitResult> {
    const now = input.now ?? new Date();
    const { target, change } = input;
    const raw = this.state.readEditsRaw();
    const id = this.state.nextId('edit', raw.map((e) => e.id));

    // Rapid changes on one control are grouped into a single undo step.
    const last = raw[raw.length - 1];
    const sameControl =
      last &&
      last.status !== 'undone' &&
      last.target.selector === target.selector &&
      last.change.property === change.property &&
      (last.change.scope ?? 'element') === (change.scope ?? 'element') &&
      now.getTime() - Date.parse(last.time) < GROUP_WINDOW_MS;
    const group = sameControl ? last.group : this.state.nextId('g', raw.map((e) => e.group));

    let patch: StoredPatch | null = null;
    let appliedBy: string | null = null;
    let source: TargetSource | null = null;
    let reason: string | undefined;
    let written: string | undefined;

    const attempt = await this.tryDirect(target, change);
    source = attempt.source;
    let proposal: EditEntry['proposal'];
    if (attempt.patch && attempt.by?.startsWith('adapter:') && this.trialRemaining() > 0) {
      // A new adapter has not earned direct writes yet. Show the user what it would write.
      proposal = this.propose(attempt.patch, attempt.by);
    } else if (attempt.patch) {
      try {
        patch = this.writePatch(attempt.patch);
        appliedBy = attempt.by;
        written = attempt.patch.written;
      } catch (err) {
        reason = (err as Error).message;
      }
    } else {
      reason = attempt.reason;
    }

    const editTarget: EditTarget = { selector: target.selector, html: target.html, source };
    const entry: EditEntry = {
      id,
      time: now.toISOString(),
      actor: 'user',
      group,
      target: editTarget,
      change,
      appliedBy,
      patch,
      status: patch ? 'applied' : proposal ? 'review' : 'pending',
    };
    if (reason) entry.note = reason;
    if (proposal) entry.proposal = proposal;

    if (!patch && !proposal) {
      const request = this.state.createRequest({ type: 'edit', target: editTarget, change, note: reason ?? '' });
      entry.request = request.id;
      this.onChange('request', request);
    }

    // A proposed write the user never answered is dropped when they move on.
    for (const e of raw) {
      if (e.status === 'review') {
        e.status = 'cancelled';
        delete e.proposal;
      }
    }
    // A new edit ends the redo history.
    for (const e of raw) if (e.status === 'undone') e.redoable = false;
    raw.push(entry);
    this.state.writeEdits(raw);
    this.onChange('edit', entry);

    return {
      entry,
      path: patch ? 'applied' : proposal ? 'review' : 'sent',
      written: written ?? proposal?.written,
      reason,
      agentConnected: this.state.agentConnected(),
      trialRemaining: proposal ? this.trialRemaining() : undefined,
    };
  }

  private propose(patch: FilePatch, by: string): NonNullable<EditEntry['proposal']> {
    const text = readFileSync(this.state.resolveInside(patch.file), 'utf8');
    const [start, end] = patch.range;
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    let lineEnd = text.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = text.length;
    return {
      patch,
      by,
      written: patch.written,
      line: text.slice(0, start).split('\n').length,
      lineBefore: text.slice(lineStart, lineEnd),
      lineAfter: text.slice(lineStart, start) + patch.after + text.slice(end, lineEnd),
    };
  }

  /** The user's answer to a proposed write: write it, or hand the change to the agent. */
  resolveProposal(id: string, approve: boolean): CommitResult | null {
    const raw = this.state.readEditsRaw();
    const entry = raw.find((e) => e.id === id && e.status === 'review' && e.proposal);
    if (!entry) return null;
    const proposal = entry.proposal!;
    delete entry.proposal;
    let reason: string | undefined;
    if (approve) {
      try {
        entry.patch = this.writePatch(proposal.patch);
        entry.appliedBy = proposal.by;
        entry.status = 'applied';
      } catch (err) {
        reason = (err as Error).message;
      }
    } else {
      reason = 'You chose to send this change to your agent.';
    }
    if (entry.status !== 'applied') {
      entry.status = 'pending';
      entry.note = reason;
      const request = this.state.createRequest({ type: 'edit', target: entry.target, change: entry.change, note: reason ?? '' });
      entry.request = request.id;
      this.onChange('request', request);
    }
    this.state.writeEdits(raw);
    this.onChange('edit', entry);
    return {
      entry,
      path: entry.status === 'applied' ? 'applied' : 'sent',
      written: entry.status === 'applied' ? proposal.written : undefined,
      reason,
      agentConnected: this.state.agentConnected(),
    };
  }

  /**
   * The editor looked at the live page after an adapter's write. When the selected element
   * does not show the new value, the adapter wrote the wrong thing: the write is taken back
   * and the change goes to the agent.
   */
  verify(id: string, ok: boolean, seen?: string): CommitResult | null {
    const raw = this.state.readEditsRaw();
    const entry = raw.find((e) => e.id === id);
    if (!entry || entry.status !== 'applied' || !entry.patch || !entry.appliedBy?.startsWith('adapter:') || entry.verified) return null;
    const viaLocal = this.local && entry.appliedBy === `adapter:${this.adapter?.name}`;
    if (ok) {
      entry.verified = true;
      this.state.writeEdits(raw);
      if (viaLocal) recordWrite(this.state.root, this.local!.id, true);
      return { entry, path: 'applied', written: entry.patch.written, agentConnected: this.state.agentConnected() };
    }
    const work = new Map<string, string>();
    const plan = this.planRevert(entry, 'undo', work);
    const what = `Tandem wrote ${entry.patch.written ?? 'this change'} to ${entry.patch.file}, but the selected element did not show it on the page${seen ? ` (it shows ${seen})` : ''}.`;
    let reason: string;
    if (plan.ok) {
      this.flush(work);
      reason = `${what} The write was taken back and the change was sent to your agent.`;
      entry.patch = null;
      entry.appliedBy = null;
    } else {
      reason = `${what} The write could not be taken back, because the file changed again. Check ${entry.patch.file}.`;
    }
    if (viaLocal) recordWrite(this.state.root, this.local!.id, false);
    entry.note = reason;
    if (plan.ok) {
      entry.status = 'pending';
      const request = this.state.createRequest({ type: 'edit', target: entry.target, change: entry.change, note: reason });
      entry.request = request.id;
      this.onChange('request', request);
    }
    this.state.writeEdits(raw);
    this.onChange('edit', entry);
    return { entry, path: plan.ok ? 'sent' : 'applied', reason, agentConnected: this.state.agentConnected() };
  }

  /** Ask generated editors, then the adapter, for a certain patch. */
  private async tryDirect(
    target: ElementSnapshot,
    change: Change,
  ): Promise<{ patch: FilePatch | null; by: string | null; source: TargetSource | null; reason?: string }> {
    if (change.property.startsWith('param:')) {
      const [, editorId, settingId] = change.property.split(':');
      const editor = loadEditors(this.state.root).find((e) => e.id === editorId);
      const setting = editor?.settings.find((s) => s.id === settingId);
      const source: TargetSource | null = editor?.source ? { file: editor.source, line: 1, column: 1, confidence: 'guess' } : null;
      if (!setting) return { patch: null, by: null, source, reason: 'This setting is not in a saved editor.' };
      if (!setting.binding) return { patch: null, by: null, source, reason: 'This setting has no direct link to the source.' };
      const result = patchConst(this.state.root, setting.binding, change.to);
      if (!result.ok) return { patch: null, by: null, source, reason: result.reason };
      return {
        patch: result.patch,
        by: `editor:${editorId}`,
        source: { file: setting.binding.file, line: result.line, column: 1, confidence: 'exact' },
      };
    }

    // A whole-site change targets the shared rule or theme variable, not the element's own source.
    if (change.scope === 'theme') {
      if (!change.shared) return { patch: null, by: null, source: null, reason: 'Nothing shared sets this value here.' };
      const result = patchShared(this.state.root, change.shared, change.property, change.to);
      if (!result.ok) return { patch: null, by: null, source: null, reason: result.reason };
      return { patch: result.patch, by: 'core:css', source: { file: result.patch.file, line: result.line, column: 1, confidence: 'exact' } };
    }

    if (!this.adapter) {
      return { patch: null, by: null, source: hintSource(target, this.state.root), reason: 'No adapter for this stack yet.' };
    }
    const ctx = { root: this.state.root };
    try {
      const loc = await withTimeout(this.adapter.locate(target, ctx), 'The adapter');
      if (!loc) return { patch: null, by: null, source: hintSource(target, this.state.root), reason: 'Tandem could not find this element in the source.' };
      const source: TargetSource = { file: loc.file, line: loc.line, column: loc.column, confidence: loc.confidence };
      if (loc.confidence !== 'exact') {
        return { patch: null, by: null, source, reason: 'More than one place in the source could be this element.' };
      }
      const edit = { target, change };
      const can = isApplicable(await withTimeout(this.adapter.canApply(edit, loc, ctx), 'The adapter'));
      if (!can.ok) return { patch: null, by: null, source, reason: can.reason ?? 'The adapter cannot apply this change safely.' };
      const patch = await withTimeout(this.adapter.apply(edit, loc, ctx), 'The adapter');
      // The adapter may be wrong. Its patch is held to the core's limits before anything is written.
      const problem = patchProblem(this.state, patch, change.property);
      if (problem) return { patch: null, by: null, source, reason: `${problem} The change was sent to your agent.` };
      return { patch, by: `adapter:${this.adapter.name}`, source };
    } catch (err) {
      return { patch: null, by: null, source: hintSource(target, this.state.root), reason: `The adapter failed: ${(err as Error).message}` };
    }
  }

  /** Write a patch to disk after checking the file still says what the patch expects. */
  private writePatch(patch: FilePatch): StoredPatch {
    const abs = this.state.resolveInside(patch.file);
    const text = readFileSync(abs, 'utf8');
    const [start, end] = patch.range;
    if (text.slice(start, end) !== patch.before) throw new Error(`${patch.file} changed while the edit was being prepared.`);
    writeFileSync(abs, text.slice(0, start) + patch.after + text.slice(end));
    return {
      ...patch,
      context: {
        before: text.slice(Math.max(0, start - CONTEXT_CHARS), start),
        after: text.slice(end, end + CONTEXT_CHARS),
      },
    };
  }

  /**
   * Find where a stored patch sits in the file today. `have` is the text expected
   * at the spot now. Returns null when the spot was changed by someone else.
   */
  private findSpot(text: string, patch: StoredPatch, have: string): number | null {
    const start = patch.range[0];
    const ctx = patch.context ?? { before: '', after: '' };
    const matchesAt = (pos: number) =>
      text.slice(pos, pos + have.length) === have &&
      text.slice(Math.max(0, pos - ctx.before.length), pos) === ctx.before &&
      text.slice(pos + have.length, pos + have.length + ctx.after.length) === ctx.after;
    if (matchesAt(start)) return start;
    // The file changed elsewhere, so offsets moved. Look for the same text with the same surroundings.
    const needle = ctx.before + have + ctx.after;
    if (!needle) return null;
    const first = text.indexOf(needle);
    if (first === -1 || text.indexOf(needle, first + 1) !== -1) return null;
    return first + ctx.before.length;
  }

  private describeSpot(text: string, patch: StoredPatch): string {
    const line = text.slice(0, Math.min(patch.range[0], text.length)).split('\n').length;
    const lines = text.split('\n');
    const now = (lines[Math.min(line, lines.length) - 1] ?? '').trim().slice(0, 120);
    return `line ${line} now reads: ${now || '(empty)'}`;
  }

  /**
   * Revert (or reapply) a patch in a working copy of the files. Nothing is written
   * until every step of the undo has been checked, so a refusal changes nothing.
   */
  private planRevert(entry: EditEntry, direction: 'undo' | 'redo', work: Map<string, string>): { ok: true } | { ok: false; message: string } {
    const patch = entry.patch!;
    const have = direction === 'undo' ? patch.after : patch.before;
    const want = direction === 'undo' ? patch.before : patch.after;
    const abs = this.state.resolveInside(patch.file);
    if (!work.has(abs)) {
      if (!existsSync(abs)) return { ok: false, message: `${patch.file} no longer exists.` };
      work.set(abs, readFileSync(abs, 'utf8'));
    }
    const text = work.get(abs)!;
    const pos = this.findSpot(text, patch, have);
    if (pos === null) {
      const what = direction === 'undo' ? 'Undo' : 'Redo';
      return {
        ok: false,
        message:
          `${what} refused. ${patch.file} changed at this spot after the edit ` +
          `(${entry.change.property}: ${entry.change.from} to ${entry.change.to}). ` +
          `Tandem expected "${have}" there, and ${this.describeSpot(text, patch)}. Newer work was left untouched.`,
      };
    }
    work.set(abs, text.slice(0, pos) + want + text.slice(pos + have.length));
    patch.range = [pos, pos + patch.before.length];
    return { ok: true };
  }

  private flush(work: Map<string, string>): void {
    for (const [abs, text] of work) writeFileSync(abs, text);
  }

  canUndo(): boolean {
    return this.state.readEdits().some((e) => e.status === 'applied' || e.status === 'pending');
  }

  canRedo(): boolean {
    return this.state.readEditsRaw().some((e) => e.status === 'undone' && e.redoable !== false);
  }

  /** Undo the most recent step (one drag is one step). */
  undo(): HistoryResult {
    const raw = this.state.readEditsRaw();
    const merged = this.state.readEdits();
    const lastIdx = findLastIndex(merged, (e) => e.status === 'applied' || e.status === 'pending');
    if (lastIdx === -1) return { ok: false, message: 'Nothing to undo.', entries: [] };
    const group = merged[lastIdx].group;
    const indexes = merged
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => e.group === group && (e.status === 'applied' || e.status === 'pending'))
      .map(({ i }) => i)
      .reverse();

    // Plan every step first, so a refusal leaves everything as it was.
    const steps: (() => void)[] = [];
    const messages: string[] = [];
    const work = new Map<string, string>();
    for (const i of indexes) {
      const view = merged[i];
      const entry = raw[i];
      if (view.status === 'pending') {
        steps.push(() => {
          if (entry.request) this.state.updateRequest(entry.request, 'cancelled', 'Cancelled by undo.');
        });
        messages.push('The change request was cancelled before the agent applied it.');
      } else if (entry.patch) {
        const plan = this.planRevert(entry, 'undo', work);
        if (!plan.ok) return { ok: false, message: plan.message, entries: [] };
        steps.push(() => {});
      } else {
        // Applied by the agent: Tandem has no patch, so the reverse change goes back to the agent.
        steps.push(() => {
          const request = this.state.createRequest({
            type: 'edit',
            target: entry.target,
            change: { ...entry.change, from: entry.change.to, to: entry.change.from },
            note: `Undo of ${entry.id}. Put the value back exactly as it was.`,
          });
          this.onChange('request', request);
        });
        messages.push('The agent applied this change, so the undo was sent to the agent as a change request.');
      }
    }
    this.flush(work);
    const now = new Date().toISOString();
    const changed: EditEntry[] = [];
    for (let k = 0; k < indexes.length; k++) {
      steps[k]();
      const entry = raw[indexes[k]];
      entry.status = 'undone';
      entry.undoneAt = now;
      entry.redoable = true;
      // Remember how the edit had been applied, so redo can take the same path.
      if (merged[indexes[k]].appliedBy === 'agent') entry.appliedBy = 'agent';
      changed.push(entry);
    }
    this.state.writeEdits(raw);
    for (const e of changed) this.onChange('edit', e);
    return { ok: true, message: messages[0] ?? 'Undone.', entries: changed };
  }

  /** Redo the most recently undone step. */
  redo(): HistoryResult {
    const raw = this.state.readEditsRaw();
    const undone = raw.filter((e) => e.status === 'undone' && e.redoable !== false);
    if (undone.length === 0) return { ok: false, message: 'Nothing to redo.', entries: [] };
    // Undo walks back through history, so the step to redo is the oldest one still undone.
    const group = undone[0].group;
    const entries = undone.filter((e) => e.group === group);

    const steps: (() => void)[] = [];
    const work = new Map<string, string>();
    let message = 'Redone.';
    for (const entry of entries) {
      if (entry.patch) {
        const plan = this.planRevert(entry, 'redo', work);
        if (!plan.ok) return { ok: false, message: plan.message, entries: [] };
        steps.push(() => {
          entry.status = 'applied';
        });
      } else {
        steps.push(() => {
          const request = this.state.createRequest({ type: 'edit', target: entry.target, change: entry.change, note: `Redo of ${entry.id}.` });
          entry.request = request.id;
          entry.status = 'pending';
          entry.appliedBy = null;
          this.onChange('request', request);
        });
        message = 'The change was sent to the agent again.';
      }
    }
    this.flush(work);
    for (const step of steps) step();
    for (const entry of entries) {
      delete entry.undoneAt;
      delete entry.redoable;
    }
    this.state.writeEdits(raw);
    for (const e of entries) this.onChange('edit', e);
    return { ok: true, message, entries };
  }

  /** Cancel an edit that is still waiting on the agent. */
  cancelRequest(id: string): TandemRequest | null {
    const r = this.state.readRequest(id);
    if (!r || (r.status !== 'pending' && r.status !== 'claimed')) return null;
    const updated = this.state.updateRequest(id, 'cancelled', 'Cancelled in the editor.');
    if (updated) this.onChange('request', updated);
    return updated;
  }

  /** Queue a "build an editor" or "build an adapter" request for the agent. */
  requestBuild(type: 'build-editor' | 'build-adapter', target: EditTarget, note: string): TandemRequest {
    const open = this.state
      .readRequests()
      .find((r) => r.type === type && (r.status === 'pending' || r.status === 'claimed') && r.target.selector === target.selector);
    if (open) return open;
    const request = this.state.createRequest({ type, target, note });
    this.onChange('request', request);
    return request;
  }
}

function findLastIndex<T>(list: T[], test: (item: T) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (test(list[i])) return i;
  return -1;
}

/** A source location taken from hints the framework left in the DOM. It is a guess until an adapter confirms it. */
export function hintSource(target: ElementSnapshot, root: string): TargetSource | null {
  const hint = (target.sourceHints ?? []).find((h) => h.file);
  if (!hint) return null;
  let file = hint.file.replace(/\\/g, '/');
  const prefix = root.replace(/\\/g, '/').replace(/\/$/, '') + '/';
  if (file.startsWith(prefix)) file = file.slice(prefix.length);
  return { file, line: hint.line ?? 1, column: hint.column ?? 1, confidence: 'guess' };
}
