/**
 * Shared state on disk: selection, the edit log and requests.
 *
 * Files under `.tandem/state/` are the source of truth, because undo needs exact
 * patches and an ordered log. The daemon mirrors the same records into xerj memory
 * when the sidecar is running (see xerj.ts and docs/PHASE-0-FINDINGS.md).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { Change, ElementSnapshot, FilePatch } from '../../adapter-kit/src/index.ts';

/** "review": a new adapter proposed a write and it waits for the user's OK. */
export type EditStatus = 'applied' | 'pending' | 'review' | 'undone' | 'conflict' | 'failed' | 'cancelled';
export type RequestStatus = 'pending' | 'claimed' | 'done' | 'failed' | 'cancelled';
export type RequestType = 'edit' | 'build-editor' | 'build-adapter';

export interface TargetSource {
  file: string;
  line: number;
  column: number;
  confidence: 'exact' | 'guess';
}

export interface EditTarget {
  selector: string;
  html?: string;
  source?: TargetSource | null;
}

export interface StoredPatch extends FilePatch {
  /** Text around the patch, used to find the spot again after the file moved on. */
  context?: { before: string; after: string };
}

export interface EditEntry {
  id: string;
  time: string;
  actor: 'user' | 'agent';
  group: string;
  target: EditTarget;
  change: Change;
  /** "adapter:<name>", "editor:<id>", "agent", or null while nothing has applied it. */
  appliedBy: string | null;
  patch: StoredPatch | null;
  /** The request that carries this edit to the agent, when there is one. */
  request?: string;
  status: EditStatus;
  /** Why the edit took the path it took, in plain words. */
  note?: string;
  undoneAt?: string;
  /** False once a newer edit made this undone entry impossible to redo. */
  redoable?: boolean;
  /** A write an adapter in its trial proposed. Nothing is written until the user approves it. */
  proposal?: { patch: FilePatch; by: string; written?: string; line: number; lineBefore: string; lineAfter: string };
  /** True once the live page showed the written value on the selected element. */
  verified?: boolean;
}

export interface TandemRequest {
  id: string;
  type: RequestType;
  status: RequestStatus;
  created: string;
  updated?: string;
  target: EditTarget;
  change?: Change;
  note: string;
  /** What the agent reported when it finished or failed. */
  result?: string;
}

export interface Selection {
  time: string;
  url: string;
  element: ElementSnapshot;
  source: TargetSource | null;
}

export class ProjectState {
  root: string;
  dir: string;
  stateDir: string;

  constructor(root: string) {
    this.root = resolve(root);
    this.dir = join(this.root, '.tandem');
    this.stateDir = join(this.dir, 'state');
  }

  ensure(): void {
    mkdirSync(join(this.stateDir, 'requests'), { recursive: true });
  }

  /** Resolve a project-relative path and refuse anything outside the project. */
  resolveInside(file: string): string {
    const abs = resolve(this.root, file);
    if (abs !== this.root && !abs.startsWith(this.root + sep)) {
      throw new Error(`Refusing to touch a file outside the project: ${file}`);
    }
    return abs;
  }

  private writeAtomic(path: string, text: string): void {
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, text);
    renameSync(tmp, path);
  }

  private readJson<T>(path: string): T | null {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as T;
    } catch {
      return null;
    }
  }

  // Selection

  readSelection(): Selection | null {
    return this.readJson<Selection>(join(this.stateDir, 'selection.json'));
  }

  writeSelection(sel: Selection | null): void {
    this.ensure();
    this.writeAtomic(join(this.stateDir, 'selection.json'), JSON.stringify(sel, null, 2));
  }

  // Edit log

  private get editsPath(): string {
    return join(this.stateDir, 'edits.jsonl');
  }

  /** The log as stored, oldest first. */
  readEditsRaw(): EditEntry[] {
    if (!existsSync(this.editsPath)) return [];
    const out: EditEntry[] = [];
    for (const line of readFileSync(this.editsPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // A torn line is skipped, never fatal.
      }
    }
    return out;
  }

  /**
   * The log with request outcomes folded in: an edit waiting on the agent becomes
   * applied, failed or cancelled as soon as its request says so.
   */
  readEdits(): EditEntry[] {
    const requests = new Map(this.readRequests().map((r) => [r.id, r]));
    return this.readEditsRaw().map((e) => {
      if (e.status !== 'pending' || !e.request) return e;
      const r = requests.get(e.request);
      if (!r) return e;
      if (r.status === 'done') return { ...e, status: 'applied', appliedBy: 'agent', note: r.result || e.note };
      if (r.status === 'failed') return { ...e, status: 'failed', note: r.result || e.note };
      if (r.status === 'cancelled') return { ...e, status: 'cancelled' };
      return e;
    });
  }

  writeEdits(entries: EditEntry[]): void {
    this.ensure();
    this.writeAtomic(this.editsPath, entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : ''));
  }

  nextId(prefix: string, existing: string[]): string {
    let max = 0;
    for (const id of existing) {
      const m = new RegExp(`^${prefix}_(\\d+)$`).exec(id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return `${prefix}_${String(max + 1).padStart(4, '0')}`;
  }

  // Requests

  private get requestsDir(): string {
    return join(this.stateDir, 'requests');
  }

  readRequests(): TandemRequest[] {
    if (!existsSync(this.requestsDir)) return [];
    const out: TandemRequest[] = [];
    for (const name of readdirSync(this.requestsDir).sort()) {
      if (!name.endsWith('.json')) continue;
      const r = this.readJson<TandemRequest>(join(this.requestsDir, name));
      if (r && r.id) out.push(r);
    }
    return out;
  }

  readRequest(id: string): TandemRequest | null {
    if (!/^req_\d+$/.test(id)) return null;
    return this.readJson<TandemRequest>(join(this.requestsDir, `${id}.json`));
  }

  writeRequest(r: TandemRequest): void {
    this.ensure();
    this.writeAtomic(join(this.requestsDir, `${r.id}.json`), JSON.stringify(r, null, 2));
  }

  createRequest(input: Omit<TandemRequest, 'id' | 'status' | 'created'>): TandemRequest {
    const r: TandemRequest = {
      id: this.nextId('req', this.readRequests().map((x) => x.id)),
      status: 'pending',
      created: new Date().toISOString(),
      ...input,
    };
    this.writeRequest(r);
    return r;
  }

  /** Move a request to a new status. Returns null when the move is not allowed. */
  updateRequest(id: string, status: RequestStatus, result?: string): TandemRequest | null {
    const r = this.readRequest(id);
    if (!r) return null;
    const allowed: Record<RequestStatus, RequestStatus[]> = {
      pending: ['claimed', 'done', 'failed', 'cancelled'],
      claimed: ['done', 'failed', 'cancelled', 'pending'],
      done: [],
      failed: [],
      cancelled: [],
    };
    if (!allowed[r.status].includes(status)) return null;
    r.status = status;
    r.updated = new Date().toISOString();
    if (result !== undefined) r.result = result;
    this.writeRequest(r);
    return r;
  }

  // Agent presence and daemon info

  touchAgent(name = 'agent'): void {
    this.ensure();
    this.writeAtomic(join(this.stateDir, 'agent.json'), JSON.stringify({ name, lastSeen: new Date().toISOString() }));
  }

  agentSeen(): { name: string; lastSeen: string } | null {
    return this.readJson(join(this.stateDir, 'agent.json'));
  }

  /** True when an agent used the MCP server in the last ten minutes. */
  agentConnected(now = Date.now()): boolean {
    const a = this.agentSeen();
    return !!a && now - Date.parse(a.lastSeen) < 10 * 60 * 1000;
  }

  writeDaemonInfo(info: Record<string, unknown> | null): void {
    this.ensure();
    this.writeAtomic(join(this.stateDir, 'daemon.json'), JSON.stringify(info, null, 2));
  }

  readDaemonInfo(): Record<string, any> | null {
    return this.readJson(join(this.stateDir, 'daemon.json'));
  }

  /** A cheap fingerprint of everything the panel shows, used to push updates. */
  fingerprint(): string {
    const parts: string[] = [];
    for (const f of ['edits.jsonl', 'selection.json', 'agent.json']) {
      try {
        parts.push(readFileSync(join(this.stateDir, f), 'utf8').length + ':' + f);
      } catch {
        parts.push('-');
      }
    }
    parts.push(this.readRequests().map((r) => r.id + r.status).join(','));
    return parts.join('|');
  }
}

export interface TandemConfig {
  version: 1;
  stack: {
    framework: string;
    styling: string;
    language: string;
    packageManager: string;
    devTool: string;
  };
  adapter: string | null;
  dev: { command: string | null; port: number | null };
  ports: { proxy: number; xerj: number };
  xerj: { enabled: boolean };
}

export function readConfig(root: string): TandemConfig | null {
  try {
    return JSON.parse(readFileSync(join(root, '.tandem', 'config.json'), 'utf8'));
  } catch {
    return null;
  }
}
