# Decisions

The single record of what is settled and what is not. Update it in the same session a decision is made.

## Decided

| # | Decision | Date |
|---|---|---|
| D1 | The project is named Tandem. | 2026-11-29 |
| D2 | Tandem is an open source dev tool for everyone tired of prompting details into place. | 2026-11-29 |
| D3 | It is a harness-agnostic extension, not a standalone app or its own agent harness. | 2026-11-29 |
| D4 | It runs in development only. Editing live production sites is out of scope. | 2026-11-29 |
| D5 | It is universal: a stack-agnostic core plus per-stack adapters. The plan is never tailored to one test project. | 2026-11-29 |
| D6 | It is not an Elementor-style builder with its own format or runtime. | 2026-11-29 |
| D7 | xerj is a required third-party dependency. Tandem bundles the unmodified binary and does not fork it. Missing features go upstream as pull requests first. | 2026-11-29 |
| D8 | Every edit lands: direct writeback with an adapter, an agent change request without one. | 2026-11-29 |
| D9 | Undo history is Tandem's own edit log. It is not git. Tandem never commits. | 2026-11-29 |
| D10 | Editor terminology follows Principle 1: friendly label, technical term, label swap, tooltips with official docs links. | 2026-11-29 |
| D11 | Tandem ships skills so the agent can build missing editors and adapters, triggered by a button. | 2026-11-29 |
| D12 | Projects opt into conventions (schema and fixtures per component) to get the gallery, generated editors and demo data. | 2026-11-29 |
| D13 | The owner tests setup himself on one of his own projects, in Claude Desktop, following the setup guide unaided. The agent building Tandem does not touch that project. | 2026-11-29 |
| D14 | Tandem uses xerj's official release binary, downloaded unmodified from xerj's own release page on first run and checked against a pinned checksum. This keeps every xerj feature available. Tandem credits xerj in its README and when the sidecar starts. Background in U5 of `PHASE-0-FINDINGS.md`. | 2026-11-29 |
| D15 | The editor has two edit modes, with a toggle that is visible in every edit view: one changes the selected element only, the other changes the shared style or theme variable behind the value. Requested by the owner. Names and behavior: "Edit modes" in `EDITOR-UX.md`. | 2026-11-29 |
| D16 | Tandem ships as a Claude Desktop extension (an MCP bundle, `.mcpb`) as its plugin form: one file to install, no terminal. The owner chose this over an npm package and a Claude Code plugin. The CLI stays for other harnesses. This settles the Claude Desktop part of O5. | 2026-11-29 |
| D17 | An adapter is never trusted on its own word, because a model may have written it. Five protections apply, all agreed by the owner after an audit: (1) every adapter write is checked on the live page and taken back when the selected element does not show it, (2) hard limits on what a patch may touch, plus a time limit, (3) required test cases that `tandem check` and the daemon run, (4) a project adapter runs only after the user turns it on, and again after any change to it, (5) a new adapter's first writes are shown as a diff and need the user's OK. How each works: "Adapter safety" in `ARCHITECTURE.md`. | 2026-11-30 |

## Proposed (not yet confirmed by the owner)

| # | Proposal | Reason |
|---|---|---|
| P1 | Core written in TypeScript. | Strongest libraries for rewriting JS and TS source, and a larger contributor pool. The alternative is Rust, matching xerj. |
| P2 | First built-in adapter: React with Tailwind. | Most common AI-generated stack. |
| P3 | Editor window opens in a browser tab first, desktop shell later. | Smallest build. |
| P4 | Build buttons queue a request for the connected agent in v1. Tandem launching a headless agent run comes later. | Keeps Tandem model-free. |
| P5 | Published under a scope such as `@xerj/tandem` or `@growthbox/tandem`, with `tandem` as the command name. | The plain `tandem` and `tandem-cli` npm names are taken. |
| P6 | License: Apache-2.0, matching xerj. | Simplest for bundling and contributions. |
| P7 | Shared state lives in `.tandem/state/` files (source of truth) and is mirrored into xerj memory. Agents use a thin Tandem MCP server (`tandem mcp`). This answers O4. | Undo needs an ordered log with exact patches, and requests need claim and done transitions. See `PHASE-0-FINDINGS.md`. |
| P8 | The xerj sidecar runs with `--insecure` on loopback, on its own port (9460) and data directory under `~/.tandem/`. | Simplest local setup. Any local process can then read the memory store. The alternative is auth on with the admin key. See U6. |
| P10 | When xerj cannot be downloaded or started, `tandem dev` warns and keeps working from `.tandem/state/` files. | D7 keeps xerj required. This only decides what happens on a failure. The owner may prefer a hard stop. |
| P11 | The local API pushes updates with server-sent events, not a websocket. | No dependency needed, and the panel only listens. |
| P12 | Request and edit statuses gain `cancelled` and `failed`. `locate`, `canApply` and `apply` take a context argument, and `canApply` may return a reason. | Needed by the cancel button and by "say so when unsure". Formats are in the code (`packages/daemon/src/state.ts`, `packages/adapter-kit/src/index.ts`). |
| P13 | Installer (O5) for now: clone, `npm install`, `npm run build`, `npm link`. Nothing is published. | The package scope (P5) and license (P6) are not confirmed. |
| P14 | Two npm packages are used at runtime: `typescript` (to parse JSX and JS source for writeback) and `yaml` (dictionary and editor files). | Both are small, common and dependency-free. Listed here because the owner asked to be told about required dependencies. |
| P15 | The two edit modes are labelled "This element" and "Whole site". | The owner asked for clearer names than "current view only" and "theme/global var". These say what will change in plain words. The technical terms (local change, CSS variable, design token) are in the info tooltip. |
| P16 | In "Whole site" mode the core writes plain CSS itself (`appliedBy: core:css`): it changes a theme variable or a rule only when that definition is written in exactly one place in the project's own CSS files, outside any condition such as a screen size. Everything else becomes a change request that names the shared source. | Works on any stack with no adapter, and never guesses between two definitions (for example light and dark themes). |
| P17 | The extension runs the Tandem daemon inside its own MCP server process, one per opened project, and stops them when Claude Desktop ends the server. It adds the tools `tandem_open` and `tandem_stop`, and every tool takes an optional `project` folder. | No terminal and no leftover processes. One install serves every project. |
| P18 | `tandem_open` returns the editor address and tells Claude to open it in the built-in Browser pane, loading the browser tools by search when they are not loaded. It never falls back to the user's own browser by itself. That happens only when the user asks (`"show": "browser"`). When no pane is available, Claude gives the link. | An extension is an MCP server. It cannot open a pane in Claude Desktop itself, only Claude can, with its own browser tools. See U10. On 2026-11-30 the owner reported that the earlier automatic fallback sent him to his default browser, so it was removed. |
| P19 | The extension's author field is the repository owner's GitHub handle, and it carries no license field until O2 is settled. | The manifest requires an author name. |
| P20 | The numbers behind D17: a patch may change at most 600 characters and 3 lines (5000 characters for text), an adapter call may take 5 seconds, the trial is 5 confirmed writes, and an adapter needs at least 2 cases that apply and 2 that are refused. A write that is taken back restarts the trial. | Starting values. None has been tuned against a real agent-built adapter yet. |
| P21 | When a write also changes other elements on the page (a reused component), Tandem keeps it and says so next to the setting. It does not take it back. | `EDITOR-UX.md` says a change to a reused component shows wherever the component is used. Taking those back would break the built-in React adapter on every list. |
| P22 | Which adapters the user turned on is recorded in `~/.tandem/adapters.json`, per project folder and per fingerprint of the adapter's files. | Kept out of the project so a cloned repository cannot bring its own approval. |
| P23 | The extension has a guided first run: the tool `tandem_setup` looks at the project and reports what opening it will do without writing anything, a `set_up_tandem` prompt starts the whole flow, the first `tandem_open` returns a short tour for Claude to give, and the editor shows a welcome card until it is closed. The only question asked is which folder. | The owner asked why there was no start or setup process (2026-11-30). Principle: setup asks no configuration questions, so the flow explains and never quizzes. |

## Unverified (check in Phase 0 before code depends on it)

What is known about xerj comes from one reading of its README on 2026-11-29, not from its code.

Update, 2026-11-29: each claim was checked against xerj's docs, source and release files. The
results are in `PHASE-0-FINDINGS.md`. None could be run against the real binary yet, so the
claims stay in this table until they are, with what the reading found.

| # | Claim | How to verify | Found on 2026-11-29 |
|---|---|---|---|
| U1 | xerj exposes agent memory at `/_memory/{namespace}` and a non-agent process can write to it over HTTP. | Read the xerj docs and source, then try it. | Read: confirmed in the memory recipe. Not run. |
| U2 | Agents can read that memory through xerj's MCP tools. | Run `xerj mcp` in a harness and test. | Read: `xerj_memory_store` and `xerj_memory_recall` exist. Not run. |
| U3 | xerj's MCP server works in Claude Desktop and Codex. The README marked only OpenCode and Cline as tested. | Test each. | Read: xerj's README lists Claude Desktop and Codex as untested. |
| U4 | xerj's port and data directory can be set per project, so Tandem can run it beside other instances. | Check `xerj.toml` and CLI flags. | Read: confirmed, `--port` and `--data-dir`. |
| U5 | The bundled binary can be redistributed or downloaded on first run with only license and notice files required. | Read the license and NOTICE file. This is not legal advice. | Read: Apache-2.0 source, and the release binary also contains proprietary model crates. Decided: D14. |
| U6 | xerj runs with TLS and API-key auth by default and has an `--insecure` flag for single-user local use. Decide which mode Tandem uses. | Read the security docs. | Read: confirmed. Tandem uses `--insecure` on loopback for now (P8). |
| U7 | xerj is on a release-candidate line (v1.0.0-rc97 was seen). Decide how Tandem pins and updates versions. | Check releases. | Read: now at rc.105. Pinned with SHA-256 per platform. |
| U8 | Some frameworks tag DOM elements with source locations in dev mode (Astro is believed to). Adapters can use this for source mapping. | Check each framework's dev output. | Not checked. No code depends on it. |
| U9 | xerj's optional reranking sends result text to an external service and is off by default. Tandem keeps it off. | Confirm the default and the setting name. | Read: inert without a provider key, and `rerank.enabled` defaults to true. Tandem withholds the key. |
| U10 | Claude's built-in browser pane in Claude Desktop can open a `localhost` address served on the same computer, so the Tandem editor can show inside Claude. | Install the extension, ask Claude to open a project in Tandem, and see where the editor appears. | Confirmed 2026-11-30 on the owner's Mac: with the extension running an Astro project, Claude opened `http://localhost:4403/__tandem/` in the built-in browser pane and the editor loaded and worked. To move to Decided with P18. |
| U11 | Claude Desktop starts a `node` type extension with its own Node.js when none is installed, in a version that runs Tandem. | Install the extension on a computer without Node.js. | 2026-11-30: the extension installed and runs on the owner's Mac. Whether Claude Desktop used its own Node.js or one already installed is not known. The manifest asks for 20 or newer, which is untested. |

## Open

| # | Question |
|---|---|
| O1 | Where the repository lives and under which GitHub account or organization. |
| O2 | Final license (see P6). |
| O3 | Whether to keep the bare name "Tandem" given the earlier Tandem Code project (see `PRIOR-ART.md`), or use a compound such as "xerj tandem". Trademarks have not been checked. |
| O4 | Whether `.tandem/` state files are needed alongside xerj memory (depends on U1 and U2). Proposed answer: P7. |
| O5 | How the installer is delivered: a shell script, an npm package, or both. Interim: P13. Claude Desktop: D16. |
| O6 | The build ran ahead of the plan: on 2026-11-29 the owner asked for the build to start, and Phases 1 to 5 were built while Phase 0 still has open boxes (the live xerj and Claude Desktop checks). Whether to keep building or close Phase 0 first. |
