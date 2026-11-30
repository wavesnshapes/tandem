# Editor UX

How the editor panel behaves. This is the detail behind Principle 1 in `PRINCIPLES.md`.

## Terminology

Every setting has two names:

- **Friendly label**: plain words that describe the effect. Example: "Inner spacing".
- **Technical term**: the real name a developer would search for. Example: `padding`.

When the term differs by stack, the technical term is the web standard (the CSS property), because that is what the documentation explains. The stack-specific form (a Tailwind class such as `p-6`) is shown as the written value.

Writing rules for friendly labels:

- Describe what the user sees change.
- Two or three words.
- Stay accurate: a label may simplify, and it never says something a developer would call wrong.

## Label swap

- Hovering or focusing a setting's title shows a swap icon.
- Activating it switches that title between the friendly label and the technical term.
- A panel-wide switch sets the default for all settings: Friendly or Technical.
- The choice is remembered per user.
- The swap works from the keyboard and on touch as well as with a mouse.
- Search matches both names whichever is showing.

## Info tooltips

Every setting shows an info icon. Its tooltip contains:

1. **What it changes**, in one plain sentence.
2. **A short explanation** that teaches the concept, including what it is commonly confused with.
3. **The other name**, so the mapping between friendly and technical is always visible.
4. **What was written**, once the setting has a value (for example `p-6`).
5. **A link to the official docs**: MDN for CSS and HTML, the framework's or library's own documentation otherwise.

Tone: informative and educational, written for someone smart who has never seen the term. `tandem check` fails when a setting lacks a tooltip or a docs link, or when a docs link does not resolve.

## Property dictionary entry (draft)

```yaml
id: padding
friendly: Inner spacing
technical: padding
group: Spacing
control: four-sides
summary: The space between an element's content and its edge.
explain: >
  Larger values push the content inward, away from the border.
  It does not move neighboring elements apart. That is Outer spacing (margin).
docs: https://developer.mozilla.org/en-US/docs/Web/CSS/padding
```

Generated editors add entries in the same format, with docs links to the relevant library (for example the three.js documentation).

## Edit modes

Every edit view shows a two-way toggle above the settings. It stays in view while the panel scrolls, and the choice is remembered.

- **This element**: the change applies to the selected element only. This is the default.
- **Whole site**: the change applies to the shared style behind the value, so every place that uses it changes too. The shared style is either a theme variable (a CSS variable, also called a design token) or a shared CSS rule.

Rules for "Whole site":

- The bar turns amber and says "Applies everywhere.", so the mode is never a surprise.
- Each setting says what it will change before the user touches it, for example "Changes the theme value --brand, everywhere it is used." or "Changes the shared rule .card (3 elements on this page)."
- A setting with nothing shared behind it is switched off, with a line that says to switch to "This element". Text is always per element.
- The live preview shows the change everywhere it will land, not only on the selected element.
- The history list marks these edits with "(whole site)" and the name of what was changed.
- The info button next to the toggle explains both modes, gives the technical terms, and links to the official docs for CSS variables.

## Undo and history

- Undo and redo act on Tandem's edit log. They are not git operations.
- One drag of a control is one step.
- History survives closing the editor.
- If the code at that spot changed after the edit, undo is refused with a message naming what changed.
- Edits waiting on the agent are shown as pending and can be cancelled.

## When an edit can't be applied directly

The panel shows which path an edit took:

- **Applied**: Tandem wrote it to the source.
- **Sent to agent**: a change request is waiting for the connected agent.
- **No agent connected**: the change stays as a live preview and a pending request until an agent picks it up.

## First run

The first time the editor opens in a browser, a "Welcome to Tandem" card sits at the top of the panel: four numbered steps (select, change, read the badge, choose how far a change reaches), one line that says where edits go on this project, and a "Got it" button. Closing it is remembered.

## Adapters built by the agent

An adapter writes to the user's source, so the panel never lets one act unseen.

- **Not turned on.** A notice at the top of the panel names the adapter and says what an adapter is. Its one button reads "Turn it on". The same notice returns, saying the adapter changed, whenever its files change.
- **Off because of a problem.** A notice says "An adapter is off." followed by the reason, for example a failing case.
- **Trial.** A calm notice says how many writes still ask first. Under the setting, the badge reads "Needs your OK" and a card shows the file, the line, the old line and the new line, with "Write it" and "Send to agent instead". The live preview stays while the user decides.
- **A write that did not show.** The badge changes from Applied to the agent path, and the reason says that the write was taken back and why.
- **A write that reached other elements.** The setting says how many other elements on the page changed with it, and that Undo puts it back.

## "Build an editor for this"

When the user selects a component Tandem has no controls for, the panel shows one button: **Build an editor for this**.

1. Tandem writes a `build-editor` request containing the component's source location.
2. The connected agent picks it up and follows the shipped skill: it reads the component, finds its tunable parameters, and exposes them as a schema with dictionary entries (label, term, tooltip, docs link for each).
3. Tandem renders the controls from that schema. The result is saved under `.tandem/editors/`.

Most cases need only a schema. A custom control (a curve editor, a gradient editor, a 3D gizmo) is built only when no existing control type fits.

The same flow, with a **Build an adapter for this stack** button, covers stacks Tandem has no adapter for.
