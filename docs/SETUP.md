# Setup guide

Tandem runs on your own machine, beside your project and your AI coding agent.
You need Node.js 22.18 or newer and git.

There are two ways to install it. Use the extension if you work in Claude Desktop.
Use the command line (sections 1 to 3) for Claude Code, Cursor, Codex or anything else.

## Claude Desktop extension (no terminal)

1. Get `tandem.mcpb`. Until there is a download page, build it once: clone the repository, then run `npm install` and `npm run pack:extension`. The file is `build/tandem.mcpb`.
2. In Claude Desktop, open Settings, then Extensions, and drag the file in (or double-click the file). Choose Install.
3. Optional: pick a default project folder in the extension's settings.
4. In a chat, say: "Set up Tandem for my project" (or pick the "set_up_tandem" prompt from the + menu). Claude asks for the folder, tells you what it found and what Tandem will add, opens the editor and gives you a short tour. Later, "open my project in Tandem" is enough.

The first time, Tandem sets the project up (the same files `tandem init` writes into the
project, and nothing in your app settings), starts your dev server and gives Claude the
editor address. Claude opens it in the built-in Browser pane of the Claude app (in the
Cowork and Code tabs). It opens your own browser only when you ask for that. Everything stops when you quit Claude Desktop, or when you say
"stop Tandem". Then continue at section 4.

If your project was set up earlier with `tandem init`, remove the `tandem-...` entry it
added to Claude Desktop's settings file, so the tools do not appear twice.

## 1. Install Tandem (once)

There is no published package yet, so install from the repository:

```
git clone https://github.com/wavesnshapes/tandem.git
cd tandem
npm install
npm run build
npm link
```

Check that it worked: `tandem help` prints the list of commands.

## 2. Set up your project

In a terminal, go to your project's folder and run:

```
tandem init
```

It asks nothing. It reports what it found and what it wrote:

- the stack it detected, and whether an adapter exists for it,
- `.tandem/config.json` and the folders for generated editors, adapters and dictionary entries,
- the connection to your agent (Claude Desktop, Claude Code, Cursor and Codex, whichever are installed),
- a Tandem section in `AGENTS.md` (and `CLAUDE.md`), and skills under `.claude/skills/` and `.tandem/skills/`.

Then restart your agent app so it sees the new connection. Claude Desktop has to be quit
fully, not only have its window closed.

## 3. Start it

```
tandem dev
```

This starts three things: the xerj sidecar (downloaded on the first run, about one minute),
your project's own dev server, and the Tandem proxy in front of it. Leave it running.
Press Ctrl+C to stop all three.

In a second terminal, in the same folder:

```
tandem open
```

Your browser opens the editor: your site on the left, the inspector on the right.

## 4. Edit

1. Click any element in the preview. The inspector shows its settings.
2. Change a setting. The preview updates at once.
3. Look at the badge next to the setting:
   - **Applied**: Tandem wrote the change to your source file.
   - **Sent to agent**: the change is waiting for your agent as an exact change request.
   - **No agent connected**: the change shows in the preview and waits until an agent picks it up.
4. To let your agent apply waiting changes, tell it: "apply my Tandem edits".
5. Undo with the Undo button or Ctrl+Z (Cmd+Z on a Mac). Tandem's undo is its own history. It never touches git.

Above the settings there is a switch with two edit modes:

- **This element** changes only the element you selected.
- **Whole site** changes the shared style behind the value (a theme variable or a shared CSS rule), so every place that uses it changes too. Each setting tells you what it will change. Settings with nothing shared behind them are switched off in this mode.

Every setting has an **i** button that explains it and links to the official docs, and a
swap button (shown when you hover or focus the title) that switches between the friendly
label and the technical term. The Friendly and Technical switch at the top changes all of them.

"Use page" in the toolbar lets you click links and buttons normally. "Select" goes back to picking elements.

## Checking things

- `tandem status` shows the stack, the adapter, the support level and waiting requests.
- `tandem check` verifies that every setting has a tooltip and a working docs link, and
  checks generated editors and project adapters. Add `--offline` to skip the link check.

## When something goes wrong

| What you see | What to do |
|---|---|
| "This project has no .tandem/config.json yet" | Run `tandem init` in the project folder first. |
| "The dev server did not start listening on port ..." | Your dev server uses a fixed port. Set `"dev": { "port": <that port> }` in `.tandem/config.json`. |
| "xerj is not running" (a yellow notice in the panel) | Tandem still works and keeps its state in `.tandem/state/`. To skip xerj on purpose, run `tandem dev --no-xerj`. |
| "already has a .tandem/ folder that Tandem did not create" | Another tool uses the same folder name. Move or rename that folder, then run `tandem init` again. |
| The agent does not see Tandem's tools | Restart the agent app fully. Run `tandem init` again to see where the connection was written. |
| "This project has an adapter ... that is not turned on" | An adapter is code your agent wrote to make edits instant. If you or your agent made it, press "Turn it on". If it came with a project you downloaded and you do not know it, leave it off. |
| "An adapter is off." | The adapter failed its own tests. Ask your agent to "fix the Tandem adapter", or run `tandem check` to see the failing case. |
| "Needs your OK" on a setting | A new adapter shows its first 5 writes before making them. Check the two lines and press "Write it", or send the change to your agent. |
| "The write was taken back" | The adapter wrote something, but the element you selected did not change on the page. Tandem undid the write and sent the change to your agent. |
| "Undo refused" | The file changed at that spot after your edit. The message says what is there now. Nothing was overwritten. |

## Removing Tandem from a project

Delete the `.tandem/` folder, the `tandem-*` folders under `.claude/skills/`, the block
between `<!-- tandem:start -->` and `<!-- tandem:end -->` in `AGENTS.md`, and the `tandem`
entry in `.mcp.json` and your agent's config. Your project builds and runs the same
with or without Tandem.
