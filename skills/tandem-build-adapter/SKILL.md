---
name: tandem-build-adapter
description: Build a project-local Tandem adapter so edits on this stack are written straight to the source. Use for a Tandem request of type "build-adapter", or when the user presses "Build an adapter for this stack".
---

# Build an adapter for this stack

Without an adapter every edit already lands, through you, as a change request. An adapter
only makes the common edits instant. So the trade is simple: **a refusal costs the user a
few seconds, a wrong write costs them their trust.** Build an adapter that is certain or
says no.

Tandem does not take the adapter's word. Know what it checks, because your adapter has to
pass all of it:

- **Cases.** The adapter ships its own tests in `cases.json`. Tandem runs them before it
  turns the adapter on. No cases, or one failing case, and the adapter stays off.
- **Limits.** A patch may touch one spot in one markup, style or script file inside the
  project: at most 600 characters and 3 lines (5000 characters for text). Each call must
  answer within 5 seconds.
- **The user turns it on.** A new or changed adapter does not run until the user presses
  "Turn it on" in the editor.
- **Trial.** The first 5 writes are shown to the user as a diff and need their OK.
- **The page is the judge.** After every write Tandem looks at the live page. If the
  selected element does not show the new value, the write is taken back and the change
  goes to you as a change request. A write that is taken back restarts the trial.

## Steps

1. Claim the request (`tandem_claim_request`). Read `.tandem/config.json` for the detected
   stack. Read at least five real components or pages, and write down for yourself how
   this project expresses text, spacing, color and typography (utility classes, a CSS
   file per component, scoped style blocks, inline styles, a theme file).
2. Copy the reference adapter from this skill's `reference/` folder (`index.mjs` and
   `cases.json`) to `.tandem/adapters/<name>/`. It handles text edits in templates and
   shows the expected structure. Use a short lowercase `<name>` for the folder.
3. Start narrow. Version one handles **one** kind of edit that you can do with certainty,
   usually text, or one styling idiom. Everything else returns a refusal with a reason.
   Add a second kind only after the first passes its cases and a real edit in the editor.
4. Write the cases before the code for each kind of edit (see "Cases").
5. Run `tandem check --project .` until it reports no problems. It loads the adapter and
   runs every case.
6. Complete the request with `status: "done"`. In `result`, list what the adapter applies
   and what it refuses. Tell the user: the editor now shows a notice to turn the adapter
   on, and its first writes will ask for their OK.

Tandem picks the adapter up while it runs. Nobody has to restart anything.

## The interface

`.tandem/adapters/<name>/index.mjs` is an ES module with no build step, and its default
export has this shape. It may import Node.js built-ins and packages the project already
has installed. Do not add dependencies to the project for it.

```js
export default {
  name: 'my-stack',
  // 'high' when this adapter fully handles the project's stack, 'low' for a partial one, else 'none'.
  async detect(project) { /* { root, packageJson, dependencies, files } */ },
  // Map the selected element to its place in the source. null when it cannot be found.
  async locate(el, ctx) { /* el: see below. ctx: { root } */
    return { file, line, column, confidence: 'exact' /* or 'guess' */, data };
  },
  // true, or { ok: false, reason: 'one plain sentence the user will read' }.
  async canApply(edit, at, ctx) { /* edit: { target: el, change: { property, from, to } } */ },
  // The smallest patch that applies the edit.
  async apply(edit, at, ctx) {
    return { file, before, after, range: [start, end], written };
  },
};
```

What you get in `el`: `selector` (a CSS path in the page), `tag`, `id`, `classes`, `text`
(only when the element holds nothing but text, otherwise null), `html` (shortened outer
HTML), `attributes`, `computed` (computed styles) and `sourceHints` (source locations the
framework left in the DOM, often empty).

`change.property` is a CSS property name, or `text`. `change.from` and `change.to` are
values as the browser reports them (`24px`, `rgb(15, 118, 110)`, `700`).

`file` is relative to the project root. `range` holds the character offsets of `before`
in the file as it is on disk. `written` is what the user sees as "what was written", for
example `pt-6` or `padding-top: 24px`. `data` is yours: carry what `locate` learned to
`canApply` and `apply`.

## Rules that keep it safe

**Locating**

- `confidence: 'exact'` means exactly one place in the source can be this element. Count
  the candidates across the whole project, not only the first file you find. Two
  candidates is a `'guess'`, and a guess is never written.
- Trust `el.sourceHints` only after checking the hint against the file (the tag at that
  line matches, and so do the classes or the text).
- An element produced by a loop or a `.map()` has one place in the source and many on the
  page. Its text and classes usually come from data. If the value you would change is an
  expression (`{item.title}`, `{{ title }}`, `:class="..."`), refuse.
- Do not locate by position alone ("the third `<li>`"). Positions shift.

**Deciding**

- Refuse when the value is computed, conditional (`cond ? 'a' : 'b'`, `clsx(...)`,
  `class:list`), comes from a prop or a variable, or lives in a file outside the project's
  own source.
- Refuse when your change would visibly alter other elements the user did not select, for
  example editing a CSS rule that styles twenty elements. The user has a separate
  "Whole site" mode for that, which Tandem handles itself. Your adapter only gets
  "This element" edits.
- Refuse when you cannot express the new value in the idiom the file already uses. Never
  introduce a new idiom (no inline `style` in a Tailwind file, no new class names in a CSS
  file).
- Every refusal has a `reason` in one plain sentence. The user reads it.

**Writing**

- Change only the characters that differ. Never reformat, reorder, re-indent or touch
  neighbouring code. `before` must be the exact text at `range`.
- Read the file again in `apply` and check the spot still says what `locate` saw. Throw if
  it does not.
- Parse, do not pattern-match, whenever the syntax nests (JSX, Vue or Svelte templates
  with expressions). Use the parser the project already has (`typescript`,
  `@babel/parser`, `@vue/compiler-sfc`, `svelte/compiler`, `@astrojs/compiler`). A regular
  expression is acceptable only when it is written so that anything unusual fails to
  match, like the reference adapter's.
- Undo is Tandem's job, from the stored patch. Do not implement it.

## Cases

`.tandem/adapters/<name>/cases.json` is a list. Each case is a tiny project, an element
and a change, with what must happen:

```json
{
  "name": "padding on a unique heading changes one class",
  "files": { "src/Hero.jsx": "export const Hero = () => <h1 className=\"pt-4 font-bold\">Hi</h1>;\n" },
  "target": { "selector": "main > h1", "tag": "h1", "classes": ["pt-4", "font-bold"], "text": "Hi", "html": "<h1 class=\"pt-4 font-bold\">Hi</h1>" },
  "change": { "property": "padding-top", "from": "16px", "to": "24px" },
  "expect": { "file": "src/Hero.jsx", "replace": ["pt-4", "pt-6"] }
}
```

`expect` is one of:

- `{ "file": "...", "replace": ["before", "after"] }`: the only difference in the file is
  this one replacement (`before` must appear exactly once in the file).
- `{ "file": "...", "after": "the whole file text" }`.
- `{ "refuse": true }`: the adapter must not produce a patch.

Tandem requires at least 2 cases that apply and 2 that are refused. Write more. For every
kind of edit the adapter handles, include:

- the plain case, on a component copied from this project,
- the same element appearing twice (must be refused),
- the value coming from an expression or a loop (must be refused),
- a value the idiom cannot express (must be refused),
- a file with unusual formatting (tabs, long lines, attributes on several lines).

Take the `files` from real code in this project, shortened. Invented snippets prove little.

## Stack notes

- **Plain HTML and CSS.** Text: the reference adapter. Styles for one element are hard to
  write safely, because a rule usually styles several elements. Apply a style edit only
  when the element has an `id` and exactly one un-nested, unconditional `#id` rule exists,
  or when its class is used by exactly one element in the whole project. Otherwise refuse.
- **Utility classes (Tailwind and similar).** Change one class in the element's literal
  class list. Map values with the project's own scale (read its theme or config). Refuse
  arbitrary values the scale does not have, unless the file already uses arbitrary values.
  Keep variants (`md:`, `hover:`) untouched and refuse when a variant sets the same
  property. Tandem's built-in adapter covers React with Tailwind. Do not rebuild it.
- **Astro.** Markup is in `.astro` files below the `---` frontmatter. Styles are often in
  a scoped `<style>` block in the same file: a rule there only reaches that component, so
  a class used once in the component is safe to edit in that block. The dev server may not
  leave source markers in the page, so expect to locate by tag, classes and text.
  Components used on several pages have one source. That is fine and expected.
- **Vue and Svelte single-file components.** Template, script and style share one file.
  Treat `<style scoped>` (Vue) and the component's `<style>` (Svelte) like Astro's scoped
  block. Refuse bound attributes (`:class`, `class:name`, `{...}`).
- **CSS Modules and CSS-in-JS.** The class names on the page are generated. Map back
  through the import (`styles.title` to `.title` in the module file). Refuse when the name
  cannot be mapped with certainty.

## When to stop

If you cannot make a kind of edit certain, leave it refused and say so in the result. A
small adapter that is always right is the goal. The user can ask for more later, and
every refused edit still reaches you as an exact change request.

Project adapters are saved in the project so they are reused and improved. Tell the user
to commit `.tandem/adapters/`.
