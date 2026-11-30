# Build plan

Phases run in order. A phase is done when every box under "Done when" is checked and each item has a test or a recorded manual run behind it.

Status on 2026-11-29: a checked box names the test or run behind it. `npm test` is the unit and integration suite, and "browser run" is `tests/e2e/run.mjs`, a real-browser run against the sample apps. An open box says what is missing. Nothing has been tried with a live agent or with the real xerj binary yet.

The order is deliberate: the universal parts come first, so Tandem is useful on every stack from Phase 3, and adapters only add speed.

## Phase 0: Verify the foundations

Nothing in this phase ships. It replaces assumptions with facts. Write the results to `docs/PHASE-0-FINDINGS.md` and update `DECISIONS.md`.

Done when:

- [ ] A plain HTTP client can write and read state in xerj's memory store, and the exact requests are recorded. (Open: the requests are recorded in `PHASE-0-FINDINGS.md` from xerj's docs. They have not been run.)
- [ ] An agent can read that same state through xerj's MCP tools, tested in Claude Desktop and in one other harness. (Open: not tested.)
- [x] The decision is recorded: shared state in xerj only, or xerj plus `.tandem/` files. (P7, a proposal for the owner to confirm)
- [x] The decision is recorded: xerj's MCP server alone, or a thin Tandem MCP server as well. (P7, a proposal for the owner to confirm)
- [x] Bundling is specified: download source per platform, version pinning, checksum, port and data directory settings, security settings for local use, and the license notices Apache-2.0 requires. (`PHASE-0-FINDINGS.md`, with one licensing question for the owner in U5)
- [x] How each target harness registers an MCP server is documented (Claude Desktop, Claude Code, Codex, Cursor). (`PHASE-0-FINDINGS.md`)
- [ ] The core language is confirmed with the owner (TypeScript is proposed). (Open: the build uses TypeScript as proposed in P1. Not confirmed.)

## Phase 1: Core

Done when:

- [x] `tandem init` detects the stack of each sample app in `examples/` and writes `.tandem/config.json` without asking a question. (`npm test`)
- [x] `tandem init` registers the MCP connection for Claude Desktop. (`npm test` checks the config file and that the registered command answers. Not yet seen inside the app)
- [ ] `tandem dev` starts the xerj sidecar, the project's dev server and the proxy, and stops all three cleanly. (Open: `npm test` passes with a stand-in for the xerj binary. The real binary has not been run.)
- [x] The proxied preview behaves like the original, including hot reload. (`npm test` and the browser run with Vite)
- [x] `tandem open` opens the editor window. (the browser run uses the address it prints. Launching the system browser was not exercised)
- [x] Clicking an element selects it, and the agent can read the current selection. (browser run, `npm test` for the MCP tool)
- [x] A setup guide exists that a new user can follow unaided. (`docs/SETUP.md`. The owner's own run (D13) is the real test)

## Phase 2: Editor panel

Done when:

- [x] The inspector shows spacing, size, typography, color, border and layout settings for the selected element. (browser run)
- [x] Changing a setting updates the live preview instantly. (browser run)
- [x] Every setting comes from the property dictionary and has a friendly label, technical term, tooltip and docs link. (browser run)
- [x] Label swap works per setting and panel-wide, is remembered, and works by keyboard. (browser run. Touch was not tested)
- [x] Search finds a setting by either name. (browser run)
- [x] A toggle between "This element" and "Whole site" is visible in every edit view, stays in view while scrolling, and is remembered. (browser run. Added on the owner's request, D15)
- [x] In "Whole site" each setting names the theme variable or shared rule it will change, and settings with nothing shared are switched off. (browser run)

## Phase 3: Edit pipeline (universal writeback)

Done when:

- [x] Every edit is written to the edit log in the documented format. (`npm test`)
- [ ] With no adapter, an edit produces a change request the agent can read and apply, tested end to end in Claude Desktop. (Open: works through the MCP tools in `npm test` and the browser run, with the agent's part done by the test. Not tried in Claude Desktop.)
- [ ] The shipped agent instructions make the agent apply pending requests and mark them done. (Open: the instructions and skill are written and installed. No agent has been run with them.)
- [x] Undo and redo work, a drag is one step, and history survives a restart. (`npm test` and the browser run)
- [x] Undo is refused with a clear message when the code changed underneath. (`npm test` and the browser run)
- [x] A "Whole site" edit rewrites the one theme variable or shared CSS rule behind the value, every element using it follows, and undo puts it back. (`npm test` and the browser run, plain CSS project)
- [ ] "Whole site" edits work on a Tailwind theme and on a hot-reloading dev server. (Open: only tried on the plain HTML and CSS sample. Tailwind's default theme values are not in the project's files, so those go to the agent.)

## Phase 4: Adapter interface and first adapter

Done when:

- [x] The adapter interface is published in `adapter-kit` with a test harness. (`packages/adapter-kit`, used by `npm test`)
- [x] The React and Tailwind adapter maps a selected element to its exact source location. (`npm test` and the browser run)
- [x] Text, spacing, color and typography edits are written directly to the source. (`npm test` and the browser run)
- [x] Each writeback changes only the affected characters, proven by diff tests. (`npm test`)
- [x] Edits the adapter can't apply safely fall back to a change request. (`npm test` and the browser run)
- [x] A patch from an adapter is held to the core's limits (file type, size, position, time), and anything outside them becomes a change request. (`npm test`. Added after the adapter audit, D17)
- [x] Every adapter write is checked on the live page. A write the selected element does not show is taken back and sent to the agent. (`npm test` and the browser run, with a deliberately faulty adapter and with the built-in adapter under real hot reload)
- [x] A project adapter runs only after the user turns it on, is off again after any change, and starts in a trial where its writes are approved one by one. (`npm test` and the browser run)
- [x] An adapter must carry cases, and `tandem check` and the daemon keep it off when one fails. (`npm test`)

## Phase 5: Skills pack

Done when:

- [x] `tandem init` installs instructions and skills for Claude and for `AGENTS.md`-based harnesses. (`npm test`)
- [ ] "Build an editor for this" works end to end on a three.js sample component. (Open: the button, the request, rendering the saved editor and direct writeback work in the browser run. The agent's part was done by hand.)
- [ ] "Build an adapter for this stack" produces a working project-local adapter on a sample app with no built-in adapter. (Open: the button, the request, the skill and loading of project-local adapters exist. No agent has built one.)
- [ ] Generated editors and adapters pass `tandem check`. (Open: a hand-written editor passes. Nothing agent-generated exists yet.)
- [x] Tandem packs into a Claude Desktop extension that sets up a project, starts Tandem and returns a working editor address from one tool call, with no terminal. (`npm test`, and a run of the packed file on Node 22 and 24. Added on the owner's request, D16)
- [x] The extension installs in Claude Desktop, and the editor shows inside Claude's built-in browser pane. (Recorded manual run, 2026-11-30, the owner's Mac and an Astro project. See U10 in `DECISIONS.md`. The manifest was not run through the official validator.)
- [x] The build-adapter skill ships a reference adapter with cases that passes `tandem check`, and states the rules, the case format and notes per stack. (`npm test`)
- [x] The extension has a guided first run: a setup check that writes nothing, a starter prompt, a tour on the first open and a welcome card in the editor. (`npm test` and the browser run. Not yet seen in a real Claude Desktop)

## Phase 6: Conventions

Not started. `tandem check` covers tooltips, docs links, generated editors and project adapters only.

Done when:

- [ ] A component with a schema gets a generated editor panel.
- [ ] Fixtures are generated from schemas for typical, empty, long-content and error states.
- [ ] The gallery route shows every component in every fixture state.
- [ ] `tandem check` reports components that lack a schema, fixtures, tooltips or docs links.
- [ ] The agent instructions make new components ship with a schema and fixtures.

## Later

- A second built-in adapter to prove the adapter model across stacks.
- A desktop shell for the editor window.
- Headless agent runs so the build buttons act immediately.
- Seed data for local databases from the project's database schema.
