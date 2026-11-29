# Build plan

Phases run in order. A phase is done when every box under "Done when" is checked and each item has a test or a recorded manual run behind it.

The order is deliberate: the universal parts come first, so Tandem is useful on every stack from Phase 3, and adapters only add speed.

## Phase 0: Verify the foundations

Nothing in this phase ships. It replaces assumptions with facts. Write the results to `docs/PHASE-0-FINDINGS.md` and update `DECISIONS.md`.

Done when:

- [ ] A plain HTTP client can write and read state in xerj's memory store, and the exact requests are recorded.
- [ ] An agent can read that same state through xerj's MCP tools, tested in Claude Desktop and in one other harness.
- [ ] The decision is recorded: shared state in xerj only, or xerj plus `.tandem/` files.
- [ ] The decision is recorded: xerj's MCP server alone, or a thin Tandem MCP server as well.
- [ ] Bundling is specified: download source per platform, version pinning, checksum, port and data directory settings, security settings for local use, and the license notices Apache-2.0 requires.
- [ ] How each target harness registers an MCP server is documented (Claude Desktop, Claude Code, Codex, Cursor).
- [ ] The core language is confirmed with the owner (TypeScript is proposed).

## Phase 1: Core

Done when:

- [ ] `tandem init` detects the stack of each sample app in `examples/` and writes `.tandem/config.json` without asking a question.
- [ ] `tandem init` registers the MCP connection for Claude Desktop.
- [ ] `tandem dev` starts the xerj sidecar, the project's dev server and the proxy, and stops all three cleanly.
- [ ] The proxied preview behaves like the original, including hot reload.
- [ ] `tandem open` opens the editor window.
- [ ] Clicking an element selects it, and the agent can read the current selection.
- [ ] A setup guide exists that a new user can follow unaided.

## Phase 2: Editor panel

Done when:

- [ ] The inspector shows spacing, size, typography, color, border and layout settings for the selected element.
- [ ] Changing a setting updates the live preview instantly.
- [ ] Every setting comes from the property dictionary and has a friendly label, technical term, tooltip and docs link.
- [ ] Label swap works per setting and panel-wide, is remembered, and works by keyboard.
- [ ] Search finds a setting by either name.

## Phase 3: Edit pipeline (universal writeback)

Done when:

- [ ] Every edit is written to the edit log in the documented format.
- [ ] With no adapter, an edit produces a change request the agent can read and apply, tested end to end in Claude Desktop.
- [ ] The shipped agent instructions make the agent apply pending requests and mark them done.
- [ ] Undo and redo work, a drag is one step, and history survives a restart.
- [ ] Undo is refused with a clear message when the code changed underneath.

## Phase 4: Adapter interface and first adapter

Done when:

- [ ] The adapter interface is published in `adapter-kit` with a test harness.
- [ ] The React and Tailwind adapter maps a selected element to its exact source location.
- [ ] Text, spacing, color and typography edits are written directly to the source.
- [ ] Each writeback changes only the affected characters, proven by diff tests.
- [ ] Edits the adapter can't apply safely fall back to a change request.

## Phase 5: Skills pack

Done when:

- [ ] `tandem init` installs instructions and skills for Claude and for `AGENTS.md`-based harnesses.
- [ ] "Build an editor for this" works end to end on a three.js sample component.
- [ ] "Build an adapter for this stack" produces a working project-local adapter on a sample app with no built-in adapter.
- [ ] Generated editors and adapters pass `tandem check`.

## Phase 6: Conventions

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
