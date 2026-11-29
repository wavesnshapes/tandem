---
name: tandem-build-adapter
description: Build a project-local Tandem adapter so edits on this stack are written straight to the source. Use for a Tandem request of type "build-adapter", or when the user presses "Build an adapter for this stack".
---

# Build an adapter for this stack

Without an adapter every edit already lands, through you, as a change request. An adapter
makes the common edits instant. It must be certain or say no. A wrong write is far worse
than a change request.

## Steps

1. Claim the request (`tandem_claim_request`). Read `.tandem/config.json` for the detected
   stack, then read a few components to learn how this project writes markup and styles.
2. Write `.tandem/adapters/<name>/index.mjs`. It is an ES module with no build step. Its
   default export has this shape:

   ```js
   export default {
     name: 'my-stack',
     // 'high' when this project clearly uses the stack, otherwise 'none'.
     async detect(project) { /* project: { root, packageJson, dependencies, files } */ },
     // Map a selected element to its source. Return null when it cannot be found.
     async locate(el, ctx) { /* el: { selector, tag, classes, text, html, sourceHints }; ctx: { root } */
       return { file, line, column, confidence: 'exact' /* or 'guess' */, data };
     },
     // true, or { ok: false, reason: 'one plain sentence' }.
     async canApply(edit, at, ctx) { /* edit: { target, change: { property, from, to } } */ },
     // The smallest patch that applies the edit.
     async apply(edit, at, ctx) {
       return { file, before, after, range: [start, end], written };
     },
   };
   ```

3. Follow these rules:
   - `locate` returns `confidence: 'exact'` only when one place in the source can be the
     element. Prefer source hints the framework leaves in the DOM (`el.sourceHints`), and
     check each hint against the file before trusting it. Anything else is `'guess'`.
   - `canApply` says no whenever the value is computed, shared with other elements in a
     way the user would not expect, or expressed in a form you would have to restructure.
   - `apply` changes only the characters that need to change. `range` holds the offsets of
     `before` in the file as it is on disk, and `file` is relative to the project root.
     Never reformat, reorder or touch neighbouring code.
   - `written` is what the user sees as "what was written", for example `padding-top: 24px`.
   - Undo is handled by Tandem from the stored patch. Do not implement it.
4. Start with the edits that matter most: text, spacing, color and typography.
5. Test it. For each kind of edit, copy a real component into a temp folder, run
   `locate`, `canApply` and `apply`, and confirm the only difference in the file is the
   intended characters. Also test a case that must be refused.
6. Set `"adapter"` in `.tandem/config.json` to the adapter's name, run
   `tandem check --project .`, and ask the user to restart `tandem dev`.
7. Complete the request with `status: "done"` and list what the adapter can and cannot apply.

Project-local adapters are saved in the project so they are reused and improved. Tell the
user to commit `.tandem/adapters/`.
