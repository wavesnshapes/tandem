# Architecture

Everything here is the planned design. Items that depend on unverified facts are listed in `DECISIONS.md`. Data formats are drafts and will firm up in the phase that builds them.

## As built

The sections below are the plan. Where the build firmed something up, the code is the reference:

- Shared state is files under `.tandem/state/` (`selection.json`, `edits.jsonl`, `requests/req_NNNN.json`), mirrored into xerj memory. See P7 in `DECISIONS.md`.
- Agents connect through `tandem mcp`, a stdio MCP server with the tools `tandem_get_selection`, `tandem_list_edits`, `tandem_list_requests`, `tandem_claim_request`, `tandem_complete_request` and `tandem_status`.
- The Claude Desktop extension (`packages/extension`, packed by `npm run pack:extension` into `build/tandem.mcpb`) is a second MCP server over the same code. It serves any project folder, sets a project up on first use, runs the daemon in its own process, and adds `tandem_setup` (a look at the project that writes nothing), `tandem_open`, `tandem_stop` and the `set_up_tandem` prompt. See D16, P17 and P18 in `DECISIONS.md`.
- The editor and the local API are served by the proxy under `/__tandem/`.
- Data formats: `packages/daemon/src/state.ts`. Adapter interface: `packages/adapter-kit/src/index.ts`. Generated editor format: `skills/tandem-build-editor/SKILL.md`.
- Edit modes: a change may carry `"scope": "theme"` and `"shared"` (a theme variable `{ "kind": "token", "name": "--brand" }` or a rule `{ "kind": "rule", "selector": ".card" }`). The overlay finds the shared source by testing which CSS rule decides the value. `packages/daemon/src/theme.ts` writes it when the definition is in exactly one place (`appliedBy: "core:css"`), before any adapter is asked. Otherwise the request carries the same fields. See D15 and P16 in `DECISIONS.md`.
- `.tandem/` also holds `skills/` (installed by `tandem init`) and `state/` (ignored by git).

## Overview

```
 agent harness (Claude Desktop, Codex, Cursor, CLI ...)
        |  MCP                         ^ reads edits, selection, requests
        v                              |
 +----------------------- tandem daemon -----------------------+
 |  xerj sidecar      proxy         edit pipeline    adapters  |
 |  (index, memory)   (injects      (log, undo,      (per      |
 |                    overlay)      requests)        stack)    |
 +-------------------------------------------------------------+
        ^                 |
        |                 v
 project dev server   browser: preview with overlay + editor panel
```

## Components

### CLI (`tandem`)

| Command | What it does |
|---|---|
| `tandem init` | Detects the stack, creates `.tandem/`, registers the MCP connection for the user's harness, installs the agent instructions |
| `tandem dev` | Starts the daemon: xerj sidecar, the project's dev server, and the proxy in front of it |
| `tandem open` | Opens the editor window on the running preview |
| `tandem check` | Verifies conventions: schemas, fixtures, tooltips, docs links |
| `tandem status` | Shows detected stack, active adapter, support level, pending requests |

### Daemon

One long-running local process started by `tandem dev`. It owns:

- **The xerj sidecar.** Tandem downloads a pinned xerj binary on first run, verifies its checksum, and starts and stops it. The user never installs or sees xerj.
- **The proxy.** It sits in front of the project's dev server, passes everything through (including hot-reload websockets), and injects the overlay script into HTML responses. This is what makes Tandem work on any stack without a plugin.
- **The edit pipeline.** See below.
- **A local API** (HTTP and websocket) for the overlay and the editor panel.

### Overlay

A script injected into the previewed page. It highlights and selects elements, reports what was selected (DOM path, computed styles, any source hints the framework left in the DOM), and applies changes to the live page for instant preview before they reach the code.

### Editor window

The preview plus the inspector panel, served by the daemon and opened in a browser tab by `tandem open`. A desktop shell can come later. Panel behavior is specified in `EDITOR-UX.md`.

### Property dictionary

One shared data set describing every editable setting: friendly label, technical term, explanation, docs link, control type. Every adapter and every generated editor reads from it or extends it. Format in `EDITOR-UX.md`.

### Adapters

An adapter teaches Tandem one stack. The core calls it through a small interface (draft):

```ts
interface Adapter {
  name: string;
  /** How sure are we that this project uses this stack? */
  detect(project: ProjectInfo): Promise<Confidence>;
  /** Map a selected element to its place in the source. */
  locate(el: ElementSnapshot): Promise<SourceLocation | null>;
  /** Can this edit be applied directly and safely? */
  canApply(edit: Edit, at: SourceLocation): Promise<boolean>;
  /** Produce the smallest patch that applies the edit. */
  apply(edit: Edit, at: SourceLocation): Promise<FilePatch>;
}
```

Undo is handled by the core from stored patches, so adapters never implement it. The first adapter targets React with Tailwind, chosen because it is the most common AI-generated stack.

### Shared state

Selection, the edit log and pending requests live in xerj's memory store so any agent connected to xerj can read them. A mirror or fallback in `.tandem/` files is decided in Phase 0.

### Agent interface

- **MCP.** `tandem init` registers an MCP server in the user's harness. Whether xerj's own MCP server is enough or Tandem adds a thin one of its own is decided in Phase 0.
- **Instructions and skills.** `tandem init` installs an instruction block (for `AGENTS.md` and `CLAUDE.md`) and skills that tell the agent how to read edits, apply change requests, build an editor and build an adapter.

## Support levels

| Level | What works | Requires |
|---|---|---|
| 1. Select and inspect | Click any element, live preview, agent knows what is selected | Nothing |
| 2. Edits land | Every change reaches the code through an agent change request | A connected agent |
| 3. Instant writeback | Tandem rewrites the source itself | An adapter for the stack |
| 4. Fully editable | Schema-driven panels, gallery, demo data | The project follows the conventions |

### Adapter safety

An adapter may be written by a model, so the core checks it from five sides (D17 in `DECISIONS.md`, numbers in P20):

1. **Turned on by the user.** `.tandem/adapters/<name>/` is found without running its code. It is imported only when the fingerprint of its files matches one the user turned on (`packages/daemon/src/trust.ts`). The editor shows a notice with a "Turn it on" button. Any change to the files turns it off again. The daemon notices new and changed adapters while it runs, so nothing needs a restart.
2. **Cases.** `cases.json` beside the adapter holds tiny projects with an element, a change and the expected result or refusal (`adapter-cases.ts`, format in the build-adapter skill). `tandem check` runs them. The daemon runs them before using an adapter. A missing file or one failing case keeps the adapter off, with the reason shown in the panel.
3. **Limits.** Before any write, `guard.ts` checks the patch: one spot, in a markup, style or script file inside the project, within the size limits, at the place it claims. Each adapter call has a time limit. A patch outside the limits becomes a change request that says why.
4. **Trial.** While a project adapter is new, `commit` writes nothing. The edit is logged with status `review` and the proposed patch, the panel shows the changed line as a diff, and `POST /edits/<id>/approve` or `/decline` settles it.
5. **The page is the judge.** After an adapter's write the editor compares the live page with what the preview showed: the selected element must show the same value (colors are compared as pixels). It reports to `POST /edits/<id>/verify`. On a mismatch the daemon reverts the stored patch, turns the edit into a change request and restarts the trial. Built-in adapters are verified the same way. They have no trial.

## Edit pipeline

1. The user changes a setting. The overlay previews it on the live page.
2. Rapid changes on one control are grouped into a single edit.
3. The active adapter is asked to locate the source and whether it can apply the edit.
4. If yes, the adapter returns a patch and Tandem writes it. If no, Tandem writes a change request for the agent.
5. The edit is appended to the edit log with its patch, so it can be undone and the agent can see it.

### Edit log entry (draft)

```json
{
  "id": "edit_0142",
  "time": "2026-11-29T08:40:12Z",
  "actor": "user",
  "group": "g_0031",
  "target": {
    "selector": "main > section:nth-of-type(1) h1",
    "source": { "file": "src/components/Hero.tsx", "line": 12, "column": 7, "confidence": "exact" }
  },
  "change": { "property": "padding-top", "from": "16px", "to": "24px" },
  "appliedBy": "adapter:react-tailwind",
  "patch": { "file": "src/components/Hero.tsx", "before": "pt-4", "after": "pt-6", "range": [412, 416] },
  "status": "applied"
}
```

`status` is one of `applied`, `pending` (waiting for the agent), `undone`, `conflict`.

### Request (draft)

One format covers all three kinds of work Tandem hands to the agent.

```json
{
  "id": "req_0007",
  "type": "edit",
  "status": "pending",
  "created": "2026-11-29T08:41:00Z",
  "target": {
    "selector": "main > section:nth-of-type(1) h1",
    "html": "<h1 class=\"hero-title\">Stay by the lake</h1>",
    "source": { "file": "src/components/Hero.astro", "line": 9, "column": 3, "confidence": "guess" }
  },
  "change": { "property": "padding-top", "from": "16px", "to": "24px" },
  "note": ""
}
```

`type` is `edit`, `build-editor` or `build-adapter`. `status` moves through `pending`, `claimed`, `done` or `failed`.

## Conventions (opt-in)

For Level 4, each component ships with:

- **A schema** describing its props (Zod in TypeScript projects, the adapter defines the equivalent elsewhere).
- **Fixtures** generated from the schema: typical, empty, long content and error states.

From those, Tandem generates a gallery route showing every component in every state, an editor panel per component, and seed data for local databases where the project has a database schema.

## Project footprint

```
.tandem/
  config.json      detected stack, adapter, ports
  editors/         generated component editors
  adapters/        project-local adapters built by the agent
  dictionary/      project-specific dictionary entries
```

Whether `.tandem/` is committed or ignored is the project's choice. Generated editors and adapters are meant to be committed.

## Repo layout (proposed)

```
packages/
  cli/             the tandem command
  daemon/          proxy, edit pipeline, xerj supervision, local API
  overlay/         injected page script
  editor/          editor window and inspector panel
  dictionary/      property dictionary data
  adapter-kit/     adapter interface and test harness
adapters/
  react-tailwind/
skills/            instructions and skills installed into target projects
examples/          small sample apps used by the tests
docs/
```
