## Tandem

This project uses Tandem, a visual editor the user runs beside you. The user changes
spacing, text, colors and settings by hand in a live preview. You handle the logic.
Both of you work on the same source files.

Tandem talks to you through its MCP tools (`tandem_*`) and through files in `.tandem/state/`.
If the MCP tools are not available, read the files directly.

1. **Check recent edits before changing a file the user touched.** Call `tandem_list_edits`
   (or read `.tandem/state/edits.jsonl`). Keep the user's manual edits. Never revert one
   as a side effect of your own change.
2. **Apply pending change requests.** At the start of a task, and whenever the user says
   they changed something in the editor, call `tandem_list_requests`. Follow the
   `tandem-apply-requests` skill (`.tandem/skills/tandem-apply-requests/SKILL.md`).
   A request with `change.scope: "theme"` asks for the shared style (a theme variable or
   a shared rule) to change, not the single element.
3. **"This" means the selection.** When the user refers to an element without naming it,
   call `tandem_get_selection` (or read `.tandem/state/selection.json`).
4. **Build requests.** A request of type `build-editor` or `build-adapter` is handled with
   the skill of the same name under `.tandem/skills/`.
5. **Show the editor inside your app.** When the user asks to open Tandem, show the editor
   address in your app's own browser or preview pane (in the Claude desktop app, the
   built-in Browser pane, whose tools may need to be loaded by search first). Open the
   user's own browser only when they ask for it. When there is no pane, give the link.
6. **Tandem never commits.** Its undo history is its own edit log, not git. Do not create
   commits, stashes or branches on Tandem's behalf.
