# Tandem: agent guide

Tandem is a visual editing layer for AI-coded projects. It is an open source dev tool that gives any project a live preview with an inspector, so a person edits details directly while the agent handles logic. It works with any harness and any stack.

Status: Phases 1 to 4 are built and Phase 5 is partly built, ahead of Phase 0, which still has open boxes (see O6 in `docs/DECISIONS.md`). `docs/BUILD-PLAN.md` says what each box rests on.

## Docs and when to read them

- `docs/BUILD-PLAN.md`: read at the start of every session to find the current phase.
- `docs/PRINCIPLES.md`: read before any design, UX or scope choice. These rules outrank convenience.
- `docs/ARCHITECTURE.md`: read before adding or changing a component, data format or interface.
- `docs/EDITOR-UX.md`: read before touching the editor panel, labels, tooltips, undo or the "build an editor" flow.
- `docs/DECISIONS.md`: read before relying on any claim about xerj, a harness or a framework. It separates what is decided, proposed and unverified.
- `docs/PRIOR-ART.md`: read when comparing approaches or discussing the name.
- `docs/PHASE-0-FINDINGS.md`: read before touching the xerj sidecar or harness registration.

## Commands

- `npm test`: unit and integration tests. Run it before every commit.
- `npm run typecheck`, `npm run build`.
- `npm run pack:extension`: builds the Claude Desktop extension, `build/tandem.mcpb`.
- `npm run test:e2e`: real-browser run on the sample apps (after a build, needs Playwright and network).

## How to work

1. Find the current phase: the first phase in `docs/BUILD-PLAN.md` with an unchecked "Done when" item.
2. Work on that phase only. It is done when every "Done when" item is checked and each one is demonstrated by a test or a recorded manual run.
3. Verify before depending. A claim marked UNVERIFIED in `docs/DECISIONS.md` gets checked against its primary source before any code relies on it. Then move it to Decided with the evidence.
4. Record as you go. Every new decision lands in `docs/DECISIONS.md` in the same session, and the checkboxes in `docs/BUILD-PLAN.md` match reality when the session ends.

## Rules

- Work inside the Tandem repo. Target projects change only through Tandem's own commands, run by the user.
- Ask the owner before changing a principle, changing a Decided entry, or adding a required dependency.
- Each fact lives in one doc. Link to it from elsewhere.
- User-facing copy follows `docs/EDITOR-UX.md`. Use commas, periods or parentheses where an em dash would go.
