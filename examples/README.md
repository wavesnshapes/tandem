# Examples

Small sample apps used by the tests and for trying Tandem by hand.

| Folder | Stack | What it shows |
|---|---|---|
| `static-html/` | Plain HTML and CSS, no build | No adapter: every edit becomes a change request for the agent |
| `react-tailwind/` | Vite, React, Tailwind | The built-in adapter: edits are written straight to the JSX |
| `threejs-scene/` | three.js on a canvas | The "Build an editor for this" flow |
| `astro-minimal/` | Astro | Stack detection only |

To try one: `cd` into it, install its dependencies if it has a `package.json`, then run
`tandem init`, `tandem dev` and `tandem open`. See `docs/SETUP.md`.
