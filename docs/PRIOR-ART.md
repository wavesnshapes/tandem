# Prior art

Collected on 2026-11-29 from each project's own pages and search results. Details may have changed. Check the source before relying on any of it.

## Closest tools

| Tool | What it does | How Tandem differs |
|---|---|---|
| [Onlook](https://github.com/onlook-dev/onlook) | Open source (Apache-2.0) visual editor for React, Next.js and Tailwind with a Figma-like canvas and AI chat. | Onlook is its own app and its own agent harness. Tandem attaches to whatever harness the user already has. |
| [Lovable Visual Edits](https://lovable.dev/blog/visual-edits) | Click an element, edit it visually, and the change is written to the JSX through AST rewrites. Proprietary, inside Lovable. | Same writeback idea. Their engineering write-up is a useful blueprint for the React adapter. |
| Builder.io Fusion | Visual canvas on top of an existing repo, with AI generation and pull requests. Proprietary. | Hosted product. Tandem is local and open source. |
| [stagewise](https://stagewise.io) | Click elements in the browser to give a coding agent exact context. Started as a toolbar for any agent, now also its own agent and browser. | "Point and prompt": the change still goes through a prompt. Tandem applies the edit itself where it can. |
| UiToolbar | Browser extension plus CLI that sends selected-element context to Cursor, Claude Code or Codex. | Same difference as stagewise. |
| [Puck](https://github.com/puckeditor/puck) | Open source visual editor for React driven by component configs. | Schema-driven editing, the model for Tandem's Level 4. It is embedded in an app, not attached to a dev workflow. |
| Leva, Tweakpane, Theatre.js | Parameter panels for three.js and creative coding. | The model for generated component editors: expose parameters, render controls. |
| Storybook | Component gallery with controls. | The model for Tandem's gallery, which is generated from schemas with no manual stories. |
| Elementor | WordPress page builder. | The benchmark for terminology and approachability only. Tandem does not own a format or runtime. |

## What appears to be open ground

- Direct visual edits written to source, without a prompt, from a tool that works with any agent harness.
- A guarantee that everything an agent builds is editable (schema and fixtures per component).
- An editor that teaches: both names, explanations and official docs links on every setting.
- Self-extension: the agent builds the missing editor or adapter on request.

This is a reading of search results, not a full market survey.

## The name

- **Tandem Code** (tandemcode.com, by crcn) was a visual editor for web development with a very similar pitch: an addition to any stack that writes code in the languages already in use. Its npm packages were last published years ago and it appears dormant. Study it as prior art, including why it stalled.
- The npm names `tandem` (an old, unrelated collaboration library) and `tandem-cli` (Tandem Code's CLI, which used `tandem init` and `tandem open`) are taken.
- `@tandemdev/cli` is a recent, unrelated AI developer tool that also uses a `.tandem/` folder.
- "Tandem" is also used by several unrelated companies. Trademarks have not been checked, and that is a question for a lawyer if Tandem becomes a commercial product.

Consequence: publish under a scope, expect search competition for "tandem visual editor", and check for clashes with an existing `.tandem/` folder in target projects.
