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

## Proposed (not yet confirmed by the owner)

| # | Proposal | Reason |
|---|---|---|
| P1 | Core written in TypeScript. | Strongest libraries for rewriting JS and TS source, and a larger contributor pool. The alternative is Rust, matching xerj. |
| P2 | First built-in adapter: React with Tailwind. | Most common AI-generated stack. |
| P3 | Editor window opens in a browser tab first, desktop shell later. | Smallest build. |
| P4 | Build buttons queue a request for the connected agent in v1. Tandem launching a headless agent run comes later. | Keeps Tandem model-free. |
| P5 | Published under a scope such as `@xerj/tandem` or `@growthbox/tandem`, with `tandem` as the command name. | The plain `tandem` and `tandem-cli` npm names are taken. |
| P6 | License: Apache-2.0, matching xerj. | Simplest for bundling and contributions. |

## Unverified (check in Phase 0 before code depends on it)

What is known about xerj comes from one reading of its README on 2026-11-29, not from its code.

| # | Claim | How to verify |
|---|---|---|
| U1 | xerj exposes agent memory at `/_memory/{namespace}` and a non-agent process can write to it over HTTP. | Read the xerj docs and source, then try it. |
| U2 | Agents can read that memory through xerj's MCP tools. | Run `xerj mcp` in a harness and test. |
| U3 | xerj's MCP server works in Claude Desktop and Codex. The README marked only OpenCode and Cline as tested. | Test each. |
| U4 | xerj's port and data directory can be set per project, so Tandem can run it beside other instances. | Check `xerj.toml` and CLI flags. |
| U5 | The bundled binary can be redistributed or downloaded on first run with only license and notice files required. | Read the license and NOTICE file. This is not legal advice. |
| U6 | xerj runs with TLS and API-key auth by default and has an `--insecure` flag for single-user local use. Decide which mode Tandem uses. | Read the security docs. |
| U7 | xerj is on a release-candidate line (v1.0.0-rc97 was seen). Decide how Tandem pins and updates versions. | Check releases. |
| U8 | Some frameworks tag DOM elements with source locations in dev mode (Astro is believed to). Adapters can use this for source mapping. | Check each framework's dev output. |
| U9 | xerj's optional reranking sends result text to an external service and is off by default. Tandem keeps it off. | Confirm the default and the setting name. |

## Open

| # | Question |
|---|---|
| O1 | Where the repository lives and under which GitHub account or organization. |
| O2 | Final license (see P6). |
| O3 | Whether to keep the bare name "Tandem" given the earlier Tandem Code project (see `PRIOR-ART.md`), or use a compound such as "xerj tandem". Trademarks have not been checked. |
| O4 | Whether `.tandem/` state files are needed alongside xerj memory (depends on U1 and U2). |
| O5 | How the installer is delivered: a shell script, an npm package, or both. |
