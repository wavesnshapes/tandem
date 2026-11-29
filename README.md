# Tandem

A visual editing layer for AI-coded projects.

Tandem is an open source dev tool for everyone who is tired of typing countless prompts to get the details right. It puts a live preview and an inspector beside whatever AI coding agent you use. You change spacing, text, colors and settings by hand, the agent builds the logic, and both of you work on the same real code.

> Status: early build. Phases 1 to 4 work on the sample apps and Phase 5 is partly built. Nothing has been tried with a live agent or the real xerj binary yet. See `docs/BUILD-PLAN.md` for exactly what is and is not demonstrated.

## What makes it different

- **Any harness.** Claude Desktop, Claude Code, Codex, Cursor or a plain terminal. Tandem talks to agents through files and MCP, so it never lives inside one of them.
- **Any stack.** Selection, the inspector and live preview work on anything that renders in a browser. Per-stack adapters make edits instant.
- **Every edit lands.** With an adapter, Tandem rewrites the source file itself. Without one, the change goes to the agent as an exact change request, so there is no prompt to write.
- **An editor that teaches.** Every setting has a friendly name, the real technical term, a plain explanation and a link to the official docs.
- **It extends itself.** When Tandem can't edit a component (a three.js scene, for example), one button asks the agent to build an editor for it.
- **Your code stays yours.** Tandem runs in development only. Remove it and the project still runs.

## Setup

The full guide is `docs/SETUP.md`.

```
# 1. install tandem (see docs/SETUP.md)
tandem init     # detects the stack, connects your agent
tandem dev      # starts your dev server behind the Tandem proxy
tandem open     # opens the editor window
```

Tandem uses [xerj](https://github.com/xerj-org/xerj) as its local index and shared memory. You install one thing: on the first run Tandem downloads xerj's official release from the xerj project and checks it against a pinned checksum.

In Claude Desktop, Tandem installs as an extension instead, with no terminal: see "Claude Desktop extension" in `docs/SETUP.md`.

## Credits

Shared memory and search are powered by [xerj](https://github.com/xerj-org/xerj), by the XERJ Authors. The xerj engine source is Apache-2.0. Its release binaries also contain proprietary model code from the xerj project, which stays off unless you turn it on. Run `tandem notice` for the details.

## Docs

| Doc | What it covers |
|---|---|
| `docs/PRINCIPLES.md` | The rules every decision is checked against |
| `docs/ARCHITECTURE.md` | Components, data formats, adapters |
| `docs/EDITOR-UX.md` | Terminology, tooltips, label swap, undo |
| `docs/SETUP.md` | Install, first run, connecting your agent |
| `docs/BUILD-PLAN.md` | Phases and what "done" means for each |
| `docs/PHASE-0-FINDINGS.md` | What was checked about xerj and the harnesses, and how |
| `docs/DECISIONS.md` | Decided, proposed, unverified and open items |
| `docs/PRIOR-ART.md` | Related tools and the name collision |
| `AGENTS.md` | Instructions for the agent building Tandem |

## Developing

```
npm install
npm test            # unit and integration tests
npm run build       # compiles to dist/
npm run test:e2e    # real-browser run on the sample apps (needs Playwright and network)
```

## License

Not chosen yet. See the open items in `docs/DECISIONS.md`.
