# agent-maxicodemode

[![CI](https://github.com/sontoriyama/agent-maxicodemode/actions/workflows/ci.yml/badge.svg)](https://github.com/sontoriyama/agent-maxicodemode/actions)
![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-339933)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-blue)
![Size: ~28 kB packed](https://img.shields.io/badge/packed-~28_kB-informational)
![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey)

**Collapse N chained MCP/CLI tool calls into 1 shell turn.**  
Pure Node.js (`>= 20`) ESM, `~28 kB` packed (`~89 kB` unpacked), zero dependencies, no daemon, no cloud sandbox. Works with any coding agent that can run `node` (Claude Code, Cursor, Codex, Command Code, Antigravity, Aider).

### Before vs. After (fetch 10 GitHub issues, return only open ones)

| | Direct MCP tool calls | `agent-maxicodemode` |
| :--- | :--- | :--- |
| **LLM turns** | 10 sequential turns + approval prompts | **1 turn** |
| **Context window** | 10 raw JSON payloads dumped into context | **Filtered JSON only** (full payload spilled to `.agent/out/`, `0600`) |
| **Execution** | Serial round-trips | **Bounded concurrency** (`mapBounded`) |

```bash
# 1 turn, zero temp files for the program — lazy-spawns only the touched MCP server from .mcp.json
node src/run.mjs --no-default-plugins --mcp-config .mcp.json -e '
  const issues = await mapBounded(args.ids, 4, (id, _i, signal) =>
    tools.mcp.github.get_issue({ id }, { signal })
  );
  return issues.filter((x) => x.state === "open").map(({ id, title }) => ({ id, title }));
' '{"ids":[1,2,3,4,5,6,7,8,9,10]}'
```

> **Security model:** Not a sandbox. Scripts run with normal host Node.js privileges. Designed for read/filter/batch orchestration; keep destructive writes in explicit tool calls.

---

## Why this exists

Even when a harness supports deferred MCP tool loading, direct tool-by-tool calling still breaks down on multi-step workflows:

1. **The N+1 round-trip tax:** Chaining 6–20 MCP or CLI calls burns turns, latency, and repeated approval prompts.
2. **Context rot from intermediate payloads:** Dumping raw JSON from every intermediate call into the context window inflates token costs and degrades reasoning.

**How it solves both:**

- **Zero-dep stdio MCP bridge (`--mcp-config` / `--mcp`):** Reads standard `mcpServers` configs (`claude_desktop_config.json`, `.mcp.json`), lazy-spawns servers only when touched via `Proxy`, compacts JSON Schemas in `--list-tools`, handles bidirectional JSON-RPC 2.0 (`ping`), tolerates dirty stdout, wires `notifications/cancelled` to `AbortSignal`, and cleans up process trees on exit (POSIX process groups + Windows `taskkill /T /F` + `.cmd`/`.bat` shim support).
- **No temp files required:** Run one-shot scripts inline (`-e` / `--code`) or via `stdin` (`-`, capped by `CODEMODE_MAX_STDIN_BYTES`, default `1 MiB`). `mapBounded(items, concurrency, fn)` is injected automatically (`1..16` concurrency clamp + shared `AbortSignal`).
- **Bounded stdout + lossless spill + `spill.read()`:** Full valid JSON is always written to `.agent/out/` (`0o600`, `wx`). Oversized stdout is truncated head+tail so one huge payload never kills your session, and follow-up turns can filter the spilled file in JS via `spill.read()` without re-running tools.
- **Declarative CLI manifests & optional plugins:** Plug in internal CLIs with `--manifest <file>` (typed validation + anti-flag-injection via `execFile` without shell) or use the optional `gh` / `engram` plugins (`--plugins` / `--no-default-plugins`).
- **Honest security model (NOT a sandbox):** Programs run with normal host Node.js privileges (`execTool` and `execJson` are available in inline scope). Argument/manifest validation prevents accidental flag injection and context blowups, not hostile code. Keep writes and external side effects in explicit, visible tool calls.

> **Important:** Keep `.agent/out/` in your project's `.gitignore` so spilled payloads are never committed accidentally.

## Honest Benchmark (`node bench/benchmark.mjs`)

Reproducible local benchmark against the pure-Node mock MCP server (including a 1-step case where direct calling wins):

| Scenario | Direct tool calls | `agent-maxicodemode` | Winner |
| :--- | :---: | :---: | :--- |
| 1. 10x MCP fetch + filter/aggregate | 10 turns \| ~56 ms \| ~56 stdout tok | **1 turn** \| ~113 ms \| ~54 stdout tok | **`agent-maxicodemode`** (10x fewer LLM turns) |
| 2. 6x concurrent slow MCP ops (40 ms) | 6 turns \| ~328 ms \| ~20 stdout tok | **1 turn** \| **~161 ms** \| ~49 stdout tok | **`agent-maxicodemode`** (parallel + 6x fewer turns) |
| 3. Single 1-step MCP call | **1 turn \| ~48 ms \| ~6 stdout tok** | 1 turn \| ~111 ms \| ~54 stdout tok | **Direct call** (lower startup overhead) |

*Note: wall-clock times measure local Node process + IPC only, and `stdout tok` measures only returned payload bytes (including the runner's ~50-token JSON envelope). In real agent sessions, each extra LLM turn adds 2–10 s and thousands of prompt/history tokens.*

## Quick Start (from source)

Requires Node.js >= 20. Zero npm dependencies.  
*Shell note: examples below use POSIX / PowerShell single quotes; on Windows `cmd.exe`, use double quotes or `--stdin`.*

```bash
# Clone & verify (the mock MCP fixture ships only in the repo, not in the tarball)
git clone https://github.com/sontoriyama/agent-maxicodemode.git
cd agent-maxicodemode
npm test

# 1. Discover tools from the bundled mock MCP server (or pass --mcp-config .mcp.json)
node src/run.mjs --no-default-plugins --mcp 'mock=node test/fixtures/mock-mcp-server.mjs' --list-tools

# 2. Batch 4 MCP calls in 1 turn (writes full JSON spill to .agent/out/)
node src/run.mjs --no-default-plugins --mcp 'mock=node test/fixtures/mock-mcp-server.mjs' -e '
  return await mapBounded([1, 2, 3, 4], 4, (id, _i, signal) =>
    tools.mcp.mock.echo_item({ id, tag: id % 2 === 0 ? "b" : "a" }, { signal })
  );
'

# 3. Filter the spilled JSON from step 2 without re-running tools
node src/run.mjs -e 'return spill.read().result.filter((x) => x.tag === "b");'

# 4. Declarative CLI manifest discovery
node src/run.mjs --no-default-plugins --manifest examples/codemode.tools.json --list-tools
```

### CLI Modes, Flags & Environment Variables

- `<program.mjs> [jsonArgs]`: execute a local ESM module exporting `run({ tools, args, mapBounded, spill })` or a default function (supports relative `./` imports).
- `--code <js>` / `-e <js>`: execute inline async JS body (`tools`, `args`, `mapBounded`, `execTool`, `execJson`, `spill` in scope).
- `-` / `--stdin`: read inline JS body or ESM `export async function run` module from `stdin` (ESM snippets via `data:` URL do not support relative `./` imports; use `<program.mjs>` for local imports).
- `--mcp-config <file>` / `CODEMODE_MCP_CONFIG`: load standard `{ "mcpServers": { ... } }` JSON config.
- `--mcp "alias=cmd arg1 arg2"`: attach an inline stdio MCP server (repeatable).
- `--manifest <file>` / `CODEMODE_MANIFEST`: load declarative CLI tools from JSON.
- `--plugins <csv>` / `CODEMODE_PLUGINS` / `--no-default-plugins`: select or disable built-in plugins (`gh,engram`).
- `--list-tools [filter]`: print compact JSON catalog (including compacted MCP schemas) and exit.
- `--version` / `-v`, `--help` / `-h`: print the version or the usage text to stdout and exit `0`.
- `CODEMODE_MAX_OUTPUT_CHARS` (`32000`), `CODEMODE_MAX_STDIN_BYTES` (`1048576`), `CODEMODE_OUT_DIR` (`.agent/out`), `CODEMODE_MCP_VERBOSE` (`1`).

Unknown `--flags` are usage errors (`exit 2`), never treated as program paths. Every run prints a
JSON envelope with a `version` field; when stdout had to be truncated the envelope also carries
`spill.path`, so the next turn can filter the full file without parsing stderr. The spill file always
holds the unbounded envelope, and stderr names it on every run. Exit codes: `0` program ran
(`ok: true`), `1` program threw (`ok: false` plus `error`), `2` invalid usage or `jsonArgs` (nothing
runs, no spill).

## Agent Integration

Drop [`SKILL.md`](./SKILL.md) into your agent's skills directory (Claude Code, Cursor, Codex, Command Code, Antigravity, Aider) or copy its rules into your `AGENTS.md`.

### PiG (`pig`)

PiG ships code mode natively (`codemode`: JavaScript in QuickJS/WASM, in-process, no Node), so this
runner is **not** the right tool there. [`docs/pig.md`](./docs/pig.md) has the API mapping, the one
settings line that enables the native tool, a one-turn verification recipe, and the five cases where
the runner still wins. A ready-to-install PiG skill lives in [`skills/pig`](./skills/pig/SKILL.md).

## Credits

- **Engram** — persistent memory system for AI coding agents ([Gentleman-Programming/engram](https://github.com/Gentleman-Programming/engram)). It is also a reference integration for this tool: many homogeneous read-only CLI queries collapse into one turn. The optional `engram` plugin wraps its read-only CLI; this credit is a thank-you to the Gentleman Programming ecosystem, not a dependency or an official endorsement.
- **gentle-ai** — agent configuration harness and ODD workflow ([Gentleman-Programming/gentle-ai](https://github.com/Gentleman-Programming/gentle-ai)), which shaped the local agent workflow this tool was extracted from. Thanks to Alan Buscaglia and the Gentleman Programming community.
- **Code Mode lineage** — inspired by Cloudflare's Code Mode, Anthropic's Code Execution with MCP, the `run_code` design in dsh (deepseek-harness), and qwen-code's `exec`/CodeModeOnly. This is an independent implementation: it reuses their ideas, not their code.

## License

MIT © 2026 [sontoriyama](https://github.com/sontoriyama) — also building [Vozflow](https://vozflow.dev), fast voice dictation.
