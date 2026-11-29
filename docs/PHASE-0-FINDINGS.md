# Phase 0 findings

Checked on 2026-11-29. Each finding says how it was checked:

- **Read**: read in xerj's own repository (README, docs, source, release files) at the links given.
- **Run**: executed and observed.

Nothing here was **run** against a real xerj binary. The session that did this work could
download the release but was not allowed to execute a downloaded binary. Every xerj item
below is therefore "Read", and the two Phase 0 boxes that need a live run stay open in
`BUILD-PLAN.md`. Tandem's code talks to xerj exactly as written here, and its tests use a
stand-in process that serves the same routes.

Sources: <https://github.com/xerj-org/xerj> at `main`, files `README.md`, `NOTICE`, `LICENSE`,
`docs/recipes/agentic-memory.md`, `docs/recipes/air-gapped-deployment.md`, `docs/SECURITY_MODEL.md`,
`docs/RERANK.md`, `engine/crates/xerj-server/src/main.rs`, and the v1.0.0-rc.105 release assets.

## U1. Memory over plain HTTP (Read)

`docs/recipes/agentic-memory.md` documents the routes. On a node started with `--insecure`
no credentials are needed.

```
POST   /_memory/{ns}            {text, vector?, metadata?, id?, valid_from?, valid_to?}  ->  {id, namespace, created}
POST   /_memory/{ns}/_recall    {query? | vector?, semantic?, hybrid?, k?, filter?}      ->  {hits: [{id, text, metadata, score}]}
GET    /_memory/{ns}            list recent (bounded)                                    ->  {count, entries: [...]}
DELETE /_memory/{ns}/{id}       forget one
DELETE /_memory/{ns}            drop the namespace
```

The exact requests Tandem sends:

```
curl -XPOST http://127.0.0.1:9460/_memory/tandem-<project> -H 'content-type: application/json' -d '{
  "id": "edit_0001",
  "text": "Tandem edit edit_0001: the user changed padding-top from \"16px\" to \"24px\" on main > h1 in src/Hero.tsx:12. Status: applied.",
  "metadata": {"kind": "edit", "record": { ...the edit log entry... }}
}'
curl http://127.0.0.1:9460/_memory/tandem-<project>
```

Storing the same `id` again replaces the record, which is how a status change is mirrored.
Still to do: run both requests against the real binary and paste the responses here.

## U2 and U3. Agents reading memory through xerj's MCP tools (Read)

`xerj mcp` is a stdio MCP server that proxies to the node named by `XERJ_URL`
(default `http://localhost:9200`). Its tool list includes `xerj_memory_store` and
`xerj_memory_recall`. The README marks OpenCode, Claude Code, Cline, Kimi CLI, Antigravity
and DeepSeek Harness as tested, and Claude Desktop, Codex and Cursor as untested.
Still to do: test in Claude Desktop and one other harness.

## U4. Port and data directory per project (Read)

From the help text in `main.rs`: `--port <PORT>` sets the Elasticsearch-compatible port and
also claims PORT+1 (REST) and PORT+2 (gRPC). `--data-dir <PATH>` sets the data directory.
`--bind` defaults to `127.0.0.1`. The README warns to keep the data directory outside any
folder that gets indexed.

Tandem starts: `xerj --insecure --port <ports.xerj> --data-dir ~/.tandem/xerj-data/<project-slug>`.
The default `ports.xerj` is 9460, so 9460 to 9462 are used.

## U5. Redistribution (Read. Not legal advice)

xerj's engine source is Apache-2.0 (`LICENSE`), with a `NOTICE` file naming the XERJ Authors
and Unicode data. The release archive contains `xerj`, `LICENSE` and `README.md`. It does not
contain `NOTICE`.

One thing the planning docs did not know: the README says release binaries are built from a
private tree and include the proprietary "XERJ Query-1" model crates ("the model crates are
proprietary and ship only in release binaries"). The model is off unless `--facts-model-dir`
is passed, and Tandem never passes it. This means the downloaded binary is not purely the
Apache-2.0 source build. Tandem downloads the unmodified archive from xerj's own release page
on first run and does not re-host it, which avoids redistribution. The owner chose this
approach on 2026-11-29 (D14 in `DECISIONS.md`). Asking the xerj maintainers to confirm it
is still worth doing.

## U6. Security mode for local use (Read)

Without `--insecure`, auth is on and an admin key is written to `<data-dir>/admin.key`.
`--insecure` turns off TLS and API-key auth, so every local process that can reach the port
can read and delete every memory namespace. A fresh node binds loopback only.
Tandem uses `--insecure` on loopback for now (P8). The stricter alternative is auth on, with
Tandem reading `admin.key` and sending `Authorization: ApiKey <key>`.

## U7. Version pinning (Read, checksums downloaded)

Releases are on a release-candidate line (rc.105 on 2026-11-23). Assets are named
`xerj-<version>-<target>.tar.gz` (`.zip` on Windows), each with a `.sha256` file beside it.
Tandem pins one version and the SHA-256 of each archive in `packages/daemon/src/xerj.ts`,
and refuses a download that does not match. The Linux x64 archive was downloaded and its
digest matched the published one. Updating xerj is a code change that replaces the version
and the six digests.

| Platform | Target | SHA-256 (rc.105) |
|---|---|---|
| Linux x64 | `x86_64-unknown-linux-musl` | `52917124e506d9d25eaa0d8386c094f18a599fdd29a17b8c7c0bb2dd9ba21144` |
| Linux arm64 | `aarch64-unknown-linux-musl` | `691f1bab98cf35ecca1ccc658cec81ffc195e6bb7c363c92c38c11d0bea6c027` |
| macOS x64 | `x86_64-apple-darwin` | `333563556786272f14763255f2db70f6cac19763205e362397ae2e688ecec1e9` |
| macOS arm64 | `aarch64-apple-darwin` | `2eb5834b859bdbeef39122f53a260007ec60f444927deddfd0dd7f6451d4ce15` |
| Windows x64 | `x86_64-pc-windows-msvc` | `f478ac4d7b2f10602445d987ddd20ab1451edb80d36e732068dc533f5e3b86ca` |
| Windows arm64 | `aarch64-pc-windows-msvc` | `549b5b6d268c12f595c0b7fda65f291e2500144382e8dc508b33bc51f25ea46d` |

## U8. Source locations in the DOM (not checked)

Not verified for Astro. The overlay reads `data-astro-source-file` and `data-astro-source-loc`
if present, and no code depends on them. For React, 17 and 18 keep `_debugSource` on the
fiber in development and React 19 removed it, so the React adapter treats it as an optional
hint and otherwise matches the element against the source. That matching was run in a
browser against React 19 (see `tests/e2e/run.mjs`).

## U9. Reranking (Read)

`docs/RERANK.md`: reranking sends result text to a third-party API. It does nothing until a
provider key is configured (`[rerank] api_key` or `TYPESAFE_API_KEY`), and `[rerank] enabled = false`
refuses it outright. Note that `rerank.enabled` itself defaults to `true`, so "off by default"
means "inert without a key". Tandem never sends a `rerank` clause and removes
`TYPESAFE_API_KEY` and `TYPESAFE_ENDPOINT` from the sidecar's environment.

## How each harness registers an MCP server

From the table in xerj's README (a secondary source for the harnesses themselves).
`tandem init` writes these. Only the Claude Desktop, Claude Code and Codex file formats are
covered by Tandem's tests, and none was confirmed inside the real app yet.

| Harness | Config file | Key |
|---|---|---|
| Claude Desktop | macOS `~/Library/Application Support/Claude/claude_desktop_config.json`, Windows `%APPDATA%\Claude\claude_desktop_config.json`, Linux `~/.config/Claude/claude_desktop_config.json` | `mcpServers`. Quit the app fully and reopen it. |
| Claude Code | `.mcp.json` in the project | `mcpServers` |
| Cursor | `.cursor/mcp.json` in the project, or `~/.cursor/mcp.json` | `mcpServers` |
| Codex | `~/.codex/config.toml` | `[mcp_servers.<name>]` (TOML) |

The entry is always a command and its arguments:
`{"command": "<node>", "args": ["<tandem cli>", "mcp", "--project", "<project folder>"]}`.

## Decisions this phase asked for

Both are recorded as proposals in `DECISIONS.md` (P7), because they could only be reasoned
from the docs, not from a live run.

- **Shared state: xerj plus `.tandem/state/` files, with the files as the source of truth.**
  Undo needs an ordered log with exact patches and status changes. xerj memory is a recall
  store (search by text or vector, bounded listing), so it is a mirror the agent can search,
  not the log itself.
- **MCP: a thin Tandem MCP server.** The agent has to claim a request and mark it done or
  failed. Those are state transitions with rules, which `xerj_memory_store` cannot enforce.
  xerj's own MCP server can be registered beside it for search and memory.
