---
name: tandem-apply-requests
description: Apply the change requests the user made in the Tandem visual editor. Use at the start of a task, when the user says they edited something in Tandem, or when asked to "apply my edits".
---

# Apply Tandem change requests

The user changed something in the Tandem editor, and Tandem could not write it to the
source itself. Each request tells you exactly what to change. The user did not describe
it in words, so nothing is left to interpret.

## Steps

1. List the work: call `tandem_list_requests`. Without MCP, read every file in
   `.tandem/state/requests/` whose `status` is `pending`.
2. For each request of type `edit`, oldest first:
   1. Claim it: `tandem_claim_request` with its `id`. Without MCP, set `"status": "claimed"` in the file.
   2. Find the element. `target.source` gives a file, line and column. When its `confidence`
      is `guess`, confirm with `target.html` and `target.selector` before you edit.
      When there is no source, search the project for the element using `target.html`.
   3. Make the change in the idiom the file already uses. `change.property` is a CSS
      property (or `text` for the element's text), `change.from` is the value on the page
      before, and `change.to` is the value the user chose. In a Tailwind file that means
      changing a class. In a CSS file it means changing or adding one declaration in the
      rule that already styles this element. In a styled component it means changing that
      component's styles.
   4. Change only what the request names. Keep formatting, ordering and everything else
      in the file as it is, so the diff reads like a careful hand edit.
   5. Report it: `tandem_complete_request` with `status: "done"` and a `result` such as
      `src/styles.css line 14: padding-top 16px to 24px`. Without MCP, set
      `"status": "done"` and `"result"` in the file.
3. If you cannot apply a request safely (the element is not in the source, or the value is
   computed at runtime), complete it with `status: "failed"` and one plain sentence saying
   why. Do not guess.

## Rules

- A request whose `status` is `cancelled` was withdrawn by the user. Leave it alone.
- A request whose note starts with "Undo of" puts a value back. Restore it exactly.
- `property` values that start with `param:` belong to a generated editor. The setting is
  described in the matching file under `.tandem/editors/`.
- Do not commit. The user decides when to commit.
