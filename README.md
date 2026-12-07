# mcp-code-mode

[![CI](https://github.com/sontoriyama/mcp-code-mode/actions/workflows/ci.yml/badge.svg)](https://github.com/sontoriyama/mcp-code-mode/actions)
![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-339933)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-blue)
![Size: ~46 kB packed](https://img.shields.io/badge/packed-~46_kB-informational)
![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey)

**Batch N stdio MCP or CLI tool calls into 1 shell turn, with bounded stdout and lossless disk spill.**  
Pure Node.js (`>= 20`) ESM, `~48 kB` packed (`~158 kB` unpacked), zero dependencies, no daemon, no cloud sandbox.

> **Who this is for:** coding harnesses that have a shell tool but **no native Code Mode**, MCP hosts that want to collapse multiple upstream MCP servers into 2–3 tools via `--serve-mcp`, and CI/cron scripts that need a zero-dep stdio MCP batch client. If your harness already ships native Code Mode, use its built-in tool instead.

### Before vs. After (fetch 10 GitHub issues, return only open ones)

| | Direct MCP tool calls | `mcp-code-mode` |
| :--- | :--- | :--- |
| **LLM turns** | 10 sequential turns + approval prompts | **1 turn** |
| **Context window** | 10 raw JSON payloads dumped into context | **Filtered JSON only** (oversized payloads spill to disk, `0600`) |
| **Execution** | Serial round-trips | **Bounded concurrency** (`mapBounded`) |

```bash
# 1 turn, zero temp files for the program — lazy-spawns only the touched MCP server from .mcp.json
mcp-code-mode --mcp-config .mcp.json -e '
  const issues = await mapBounded(args.ids, 4, (id, _i, signal) =>
    tools.mcp.github.get_issue({ id }, { signal })
  );
  return issues.filter((x) => x.state === "open").map(({ id, title }) => ({ id, title }));
' '{"ids":[1,2,3,4,5,6,7,8,9,10]}'
```

### Explicit Limitations & Security Model

- **Not a sandbox:** Scripts execute with normal host Node.js privileges (`execTool` and `execJson` are in scope). Argument/manifest validation prevents accidental flag injection and context blowups, not hostile code. Designed for read/filter/batch orchestration; keep writes and external side effects in explicit, visible tool calls.
- **stdio MCP only:** Supports local stdio JSON-RPC 2.0 MCP servers (`tools/list`, `tools/call`, `ping`, `notifications/cancelled`). No HTTP/SSE transport, no MCP `resources`/`prompts`, and no built-in OAuth/auth layer.
- **Requires agent instructions:** An agent will not invoke this CLI automatically unless you drop [`SKILL.md`](./SKILL.md) into its skills folder or add a short rule to `AGENTS.md` (e.g., use for `>= 4` homogeneous read queries).

---

## Install

Requires Node.js >= 20. Zero npm dependencies.

```bash
# Install globally (recommended — avoids cold-start latency in MCP hosts)
npm install -g @sontoriyama/mcp-code-mode

# Or run on demand
npx @sontoriyama/mcp-code-mode --version

# Or clone and run directly from source
git clone https://github.com/sontoriyama/mcp-code-mode.git
cd mcp-code-mode
npm test
```

The binary is `mcp-code-mode` after a global install. A freshly published version can be rejected
by an npm `min-release-age`/`minimumReleaseAge` gate (`ENOVERSIONS`/`ETARGET`); relax it for that
single install with `--min-release-age=0`.

## Quick Start

*Shell note: examples below use POSIX / PowerShell single quotes; on Windows `cmd.exe`, use double quotes or `--stdin`.*

```bash
# 1. Batch async work with mapBounded (use --always-spill to persist small outputs for spill.read())
mcp-code-mode --always-spill -e '
  return await mapBounded([1, 2, 3, 4], 4, async (id) => ({
    id,
    tag: id % 2 === 0 ? "b" : "a",
  }));
'

# 2. Filter the spilled JSON from step 1 in a follow-up turn without re-running tools
mcp-code-mode -e '
  return spill.read().result.filter((x) => x.tag === "b");
'

# 3. Discover tools from your own stdio MCP servers
mcp-code-mode --mcp-config .mcp.json --list-tools
```

> **Note on spill directory:** Outputs only spill to disk when they exceed `CODEMODE_MAX_OUTPUT_CHARS` or when `--always-spill` is passed. By default (`CODEMODE_OUT_DIR` unset), spills are stored in `<tmpdir>/mcp-code-mode[-<uid>]/<cwdHash>/` so your repository `git status` stays clean.

**Output envelope:** every run writes a JSON envelope to `stdout`. When `stdout` exceeds `CODEMODE_MAX_OUTPUT_CHARS` (or `--always-spill` is passed), the full JSON is spilled to disk (`0600`) and named on `stderr`; truncated envelopes also include `spill.path` so the next turn can filter the full file without parsing `stderr`.

```json
{
  "ok": true,
  "version": "0.5.0",
  "program": "inline",
  "startedAt": "2026-12-07T00:50:07.409Z",
  "finishedAt": "2026-12-07T00:50:07.410Z",
  "logs": [],
  "result": [
    { "id": 2, "tag": "b" },
    { "id": 4, "tag": "b" }
  ]
}
```

<details>
<summary>From a source clone (bundled mock MCP fixture &amp; CLI manifest)</summary>

```bash
# 1. Discover tools from the bundled mock MCP server
node src/run.mjs --mcp 'mock=node test/fixtures/mock-mcp-server.mjs' --list-tools

# 2. Batch 4 MCP calls in 1 turn
node src/run.mjs --mcp 'mock=node test/fixtures/mock-mcp-server.mjs' -e '
  return await mapBounded([1, 2, 3, 4], 4, (id, _i, signal) =>
    tools.mcp.mock.echo_item({ id, tag: id % 2 === 0 ? "b" : "a" }, { signal })
  );
'

# 3. Declarative CLI manifest discovery
node src/run.mjs --manifest examples/codemode.tools.json --list-tools
```

</details>

---

## Harness Fit

| Environment | Recommended? | Why |
| :--- | :---: | :--- |
| **Shell-only coding harnesses** (e.g. Command Code, or any agent with shell access and no native Code Mode) | **Yes** | Collapses multi-step MCP/CLI fan-outs into 1 shell turn with bounded stdout. |
| **MCP hosts with tool bloat** (e.g. Claude Desktop, Cursor, Windsurf, custom MCP clients) | **Yes (`--serve-mcp`)** | Collapses multiple upstream stdio MCP servers into 2–3 tools (`run_code`, `read_spill`, optional `list_tools`) to save prompt context. |
| **PiG (`pig`)** | **No (use native)** | PiG ships an in-process QuickJS `codemode` tool. See [`docs/pig.md`](./docs/pig.md) for the 5 fallback cases and [`skills/pig`](./skills/pig/SKILL.md) for the PiG skill. |
| **Harnesses with parallel native file tools** (e.g. Antigravity) | **Partial** | Keep file reads/edits on native tools; use this runner only for batched stdio MCP or external CLI (`gh`, `engram`) queries. |
| **Non-agentic automation** (CI, cron, local scripts) | **Yes** | Deterministic, zero-dep CLI to query stdio MCP servers and emit compact JSON with spill. |

---

## Why this exists

Direct tool-by-tool calling breaks down on multi-step read workflows in two ways:

1. **The N+1 round-trip tax:** Chaining 6–20 MCP or CLI calls burns turns, latency, and repeated approval prompts.
2. **Context rot from large intermediate payloads:** Dumping 10 raw 2–10 KB JSON objects into the context window inflates token costs and degrades reasoning. (On tiny payloads, batching saves turns and approvals rather than tokens—see the benchmark below.)

**What the runner provides:**

- **Zero-dep stdio MCP bridge (`--mcp-config` / `--mcp`):** Reads standard `mcpServers` configs (`claude_desktop_config.json`, `.mcp.json`), lazy-spawns servers only when touched via `Proxy`, compacts JSON Schemas in `--list-tools`, handles bidirectional JSON-RPC 2.0 (`ping`), tolerates dirty stdout, wires `notifications/cancelled` to `AbortSignal`, and cleans up process trees on exit (POSIX process groups + Windows `taskkill /T /F` + `.cmd`/`.bat` shim support).
- **No temp files for the program:** Run one-shot scripts inline (`-e` / `--code`) or via `stdin` (`-`, capped by `CODEMODE_MAX_STDIN_BYTES`, default `1 MiB`). `mapBounded(items, concurrency, fn)` is injected automatically (`1..16` concurrency clamp + shared `AbortSignal`).
- **Bounded stdout + lossless spill + `spill.read()`:** Oversized outputs (or `--always-spill` runs) spill full valid JSON (`0o600`, `wx`) to `CODEMODE_OUT_DIR` (default: per-CWD isolated temp dir). Oversized stdout is truncated head+tail so one huge payload never blows up a session, and follow-up turns can filter the spilled file in JS via `spill.read()` without re-running tools.
- **Declarative CLI manifests & opt-in plugins:** Plug in internal CLIs with `--manifest <file>` (typed validation + anti-flag-injection via `execFile` without shell) or enable the built-in `gh` / `engram` plugins on demand via `--plugins gh,engram` or `CODEMODE_PLUGINS=gh,engram`.

## Honest Benchmark (`node bench/benchmark.mjs`)

Reproducible local benchmark against the pure-Node mock MCP server (`Node v24.22.1`, `win32/x64`, `2026-12-06`). It includes a tiny-payload case (token parity), a synthetic ~4 KB payload case (where the context win actually comes from), and a 1-step case where direct calling wins. Timings vary ±10–20% per run; run it yourself:

| Scenario | Direct tool calls | `mcp-code-mode` | Winner |
| :--- | :---: | :---: | :--- |
| 1. 10x small MCP fetch + aggregate | 10 turns \| ~55 ms \| ~56 stdout tok | **1 turn** \| ~117 ms \| ~54 stdout tok | **`mcp-code-mode`** (10x fewer turns; tiny payloads) |
| 2. 10x ~4 KB synthetic MCP payloads + filter | 10 turns \| ~48 ms \| ~10,321 stdout tok | **1 turn** \| ~113 ms \| **~102 stdout tok** | **`mcp-code-mode`** (~101x fewer payload tok; scenario-specific) |
| 3. 6x concurrent slow MCP ops (40 ms) | 6 turns \| ~325 ms \| ~20 stdout tok | **1 turn** \| **~177 ms** \| ~49 stdout tok | **`mcp-code-mode`** (parallel + 6x fewer turns) |
| 4. Single 1-step MCP call | **1 turn \| ~50 ms \| ~6 stdout tok** | 1 turn \| ~109 ms \| ~54 stdout tok | **Direct call** (lower overhead) |

*Note: wall-clock times measure local Node process + IPC only, and `stdout tok` measures returned payload bytes (`chars / 4`, including the runner's ~50-token JSON envelope). In real agent sessions, each extra LLM turn also adds 2–10 s and prompt/history overhead.*

## MCP Server Mode (`--serve-mcp`)

`--serve-mcp` turns the runner into a local stdio MCP server that exposes **two or three** tools instead of one per upstream:

- **`run_code`** — runs a JS program with `tools.<ns>.<tool>()`, `args`, `mapBounded`, `execTool`, `execJson` and `spill.read()`, plus `listTools()` and `callTool()` injected into the program scope. Discovery and execution happen in the same turn, so the embedded catalog is a hint, not a hard limit. Output is bounded; oversized envelopes carry `spill.path`.
- **`read_spill`** — paginated read of a spilled envelope (`offset`, `maxChars`) returning `{ text, totalChars, offset, truncated, nextOffset }`. Last resort: prefer returning summaries from `run_code`.
- **`list_tools`** — only exposed when the upstream catalog does not fit in the ~6 KB embedded budget.

Wire format: JSON-RPC 2.0 over NDJSON. The server is **dual-era**: modern `2026-07-28` requests carry `_meta` (`io.modelcontextprotocol/protocolVersion`, `.../clientCapabilities`, optional `.../clientInfo`) and are served statelessly; legacy clients use `initialize`, and the handshake echoes the requested version (or `2025-11-25`). `server/discover` returns supported versions, capabilities, server info and short instructions. Unsupported versions fail with `-32022` plus `{ requested, supported }`; unknown tools and methods return `-32602`/`-32601`, never a crash. `run_code` calls are serialized in a FIFO queue — the parallelism you want is `mapBounded` *inside* the program — so the one console/stdout/exit patch per execution never races.

```json
{
  "mcpServers": {
    "codemode": {
      "command": "mcp-code-mode",
      "args": ["--serve-mcp"]
    }
  }
}
```

To batch upstream MCP servers, declare them **inside** the wrapper (inline `--mcp` or a config file):

```json
{
  "mcpServers": {
    "codemode": {
      "command": "mcp-code-mode",
      "args": [
        "--serve-mcp",
        "--mcp-config", "/path/to/upstreams.json"
      ]
    }
  }
}
```

*Prefer a global `mcp-code-mode` install in MCP host configs; `npx -y @sontoriyama/mcp-code-mode --serve-mcp` also works on demand but adds cold-start latency and can be blocked by npm `min-release-age` policies.*

**Do not declare the same upstream twice** (once at the host level and once inside the wrapper): you duplicate the tools, the context cost and the spawned processes. Built-in `gh`/`engram` plugins are opt-in across all modes; enable them explicitly with `--plugins` or `CODEMODE_PLUGINS`.

**`--allow-tools` is the tool-registry guardrail:** a CSV of exact names or `prefix*` patterns (e.g. `mcp.gh.*`). It filters `tools/list`, `listTools()` and the embedded catalog **and** rejects denied calls made through `tools.*`, `callTool()` or `tools.call()` — preventing accidental LLM calls to unapproved tools, though it is **not** a sandbox against hostile code importing `node:fs` or `node:child_process`. Cancellation is per `run_code` (`notifications/cancelled` aborts only that call); shared upstream clients are never killed for cancelling one execution, and a client that keeps ignoring cancellation and timing out is recycled with an explicit error so no zombies remain. Hard timeout defaults to `120 s` (`--timeout-ms`, or per-call `timeoutMs`).

> **Threat model:** this is not a sandbox. `--serve-mcp` *is* the opt-in. Anything the host can invoke runs with your user privileges, and untrusted content read by a program (a file, an issue body, a web page) is a prompt-injection path into `run_code`. Stdout/console/`process.exit` interception covers JavaScript writes only — not `fs.writeSync(1)` nor child processes with inherited stdio.

### CLI Modes, Flags & Environment Variables

- `<program.mjs> [jsonArgs]`: execute a local ESM module exporting `run({ tools, args, mapBounded, spill })` or a default function (supports relative `./` imports).
- `--code <js>` / `-e <js>`: execute inline async JS body (`tools`, `args`, `mapBounded`, `execTool`, `execJson`, `spill` in scope).
- `-` / `--stdin`: read inline JS body or ESM `export async function run` module from `stdin` (ESM snippets via `data:` URL do not support relative `./` imports; use `<program.mjs>` for local imports).
- `--mcp-config <file>` / `CODEMODE_MCP_CONFIG`: load standard `{ "mcpServers": { ... } }` JSON config.
- `--mcp "alias=cmd arg1 arg2"`: attach an inline stdio MCP server (repeatable).
- `--manifest <file>` / `CODEMODE_MANIFEST`: load declarative CLI tools from JSON.
- `--plugins <csv>` / `CODEMODE_PLUGINS`: opt-in built-in CLI plugins (`gh`, `engram`; default is none since `0.5.0`). CLI flags override `CODEMODE_PLUGINS` (pass `--plugins=` to clear an inherited env var across POSIX, cmd, and PowerShell). `--no-default-plugins` remains as a deprecated alias for `--plugins=` (emits a deprecation warning to stderr).
- `--always-spill`: force writing the JSON envelope to `CODEMODE_OUT_DIR` even when output is within `CODEMODE_MAX_OUTPUT_CHARS`.
- `--list-tools [filter]`: print compact JSON catalog (including compacted MCP schemas) and exit.
- `--serve-mcp`: run as a dual-era stdio MCP server (see [MCP Server Mode](#mcp-server-mode---serve-mcp)); never reads a program from stdin.
- `--allow-tools <csv>`: enforce a tool allowlist (exact names or `prefix*`) in `tools/list`, `listTools()` and execution.
- `--timeout-ms <n>`: hard timeout per `run_code` in server mode (default `120000`).
- `--version` / `-v`, `--help` / `-h`: print the version or the usage text to stdout and exit `0`.
- `CODEMODE_MAX_OUTPUT_CHARS` (`32000`), `CODEMODE_MAX_STDIN_BYTES` (`1048576`), `CODEMODE_OUT_DIR` (`<tmpdir>/mcp-code-mode[-<uid>]/<cwdHash>`), `CODEMODE_MCP_VERBOSE` (`1`).

Unknown `--flags` are usage errors (`exit 2`), never treated as program paths. Every run prints a JSON envelope with a `version` field; when stdout had to be truncated the envelope also carries `spill.path`, so the next turn can filter the full file without parsing stderr. Small outputs do not touch disk unless `--always-spill` is passed. Exit codes: `0` program ran (`ok: true`), `1` program threw (`ok: false` plus `error`), `2` invalid usage or `jsonArgs` (nothing runs, no spill).

## FAQ

**Why not just run `node -e`?**  
For plain CLI commands, `node -e` is fine. What `node -e` cannot do out of the box is talk JSON-RPC 2.0 to stdio MCP servers configured in `.mcp.json`, lazy-spawn and tear down process trees cleanly (including Windows `.cmd` shims), wire `AbortSignal` to `notifications/cancelled`, or cap stdout while spilling the full JSON for a follow-up `spill.read()` pass.

**Why not write a normal checked-in script?**  
If you run the same workflow every week, a checked-in script is better. `mcp-code-mode` is for ad-hoc, one-shot batching during an agent session where you do not want to create throwaway `.mjs` files or re-implement MCP client boilerplate on every task.

## Agent Integration

Drop [`SKILL.md`](./SKILL.md) into your agent's skills directory or copy its rules into your `AGENTS.md`.

## Credits

- **Engram** — persistent memory system for AI coding agents ([Gentleman-Programming/engram](https://github.com/Gentleman-Programming/engram)). It is also a reference integration for this tool: many homogeneous read-only CLI queries collapse into one turn. The optional `engram` plugin wraps its read-only CLI; this credit is a thank-you to the Gentleman Programming ecosystem, not a dependency or an official endorsement.
- **gentle-ai** — agent configuration harness and ODD workflow ([Gentleman-Programming/gentle-ai](https://github.com/Gentleman-Programming/gentle-ai)), which shaped the local agent workflow this tool was extracted from. Thanks to Alan Buscaglia and the Gentleman Programming community.
- **Code Mode lineage** — inspired by Cloudflare's Code Mode, Anthropic's Code Execution with MCP, the `run_code` design in dsh (deepseek-harness), and qwen-code's `exec`/CodeModeOnly. This is an independent implementation: it reuses their ideas, not their code.

## License

MIT © 2026 [sontoriyama](https://github.com/sontoriyama) — also building [Vozflow](https://vozflow.dev), fast voice dictation.
