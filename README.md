# agent-maxicodemode

**Zero-dependency local Code Mode for MCP servers and CLIs** — pure Node.js (`>= 20`), `< 25 kB`, works in any shell-capable AI coding agent.

Discover, chain, filter, and batch **any stdio MCP server** (`.mcp.json` / `claude_desktop_config.json`) or local CLI into **one tool call** via inline JS (`-e`), `stdin` (`-`), or `.mjs` programs — with bounded stdout, lossless `0600` disk spill, and `spill.read()` follow-up filtering.

## Why this exists

Even when a harness supports deferred MCP tool loading, direct tool-by-tool calling still breaks down on multi-step workflows:

1. **The N+1 round-trip tax:** Chaining 6–20 MCP or CLI calls burns turns, latency, and repeated approval prompts.
2. **Context rot from intermediate payloads:** Dumping raw JSON from every intermediate call into the context window inflates token costs and degrades reasoning.

**`agent-maxicodemode` brings local Code Mode to any agent that can run `node`** (Claude Code, Cursor, Codex, Command Code, Antigravity, Aider) — no cloud sandbox, no daemon, zero npm dependencies:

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
| 1. 10x MCP fetch + filter/aggregate | 10 turns \| ~62 ms \| ~56 tok | **1 turn** \| ~132 ms \| ~49 tok | **`agent-maxicodemode`** (10x fewer LLM turns) |
| 2. 6x concurrent slow MCP ops (40 ms) | 6 turns \| ~339 ms \| ~20 tok | **1 turn** \| **~178 ms** \| ~44 tok | **`agent-maxicodemode`** (parallel + 6x fewer turns) |
| 3. Single 1-step MCP call | **1 turn \| ~56 ms \| ~6 tok** | 1 turn \| ~131 ms \| ~48 tok | **Direct call** (lower startup overhead) |

*Note: wall-clock times above measure local Node process + IPC only; in real agent sessions, each extra LLM turn adds 2–10 s and thousands of prompt tokens.*

## Quick Start

Requires Node.js >= 20. Zero npm dependencies.

```bash
# Run tests (Linux, macOS, Windows)
npm test

# 1. Discover tools from an existing .mcp.json (lazy-spawns only matching servers)
node src/run.mjs --no-default-plugins --mcp-config .mcp.json --list-tools github

# 2. Chain & filter MCP calls in 1 turn (zero temp files)
node src/run.mjs --no-default-plugins --mcp-config .mcp.json -e '
  const items = await mapBounded(args.ids, 4, (id, _i, signal) =>
    tools.mcp.github.get_issue({ id }, { signal })
  );
  return items.filter((x) => x.state === "open").map((x) => ({ id: x.id, title: x.title }));
' '{"ids":[1,2,3,4]}'

# 3. Inline MCP server without a config file
node src/run.mjs --no-default-plugins --mcp 'mock=node test/fixtures/mock-mcp-server.mjs' --list-tools

# 4. Filter a previous spilled JSON output in JS without re-running tools
node src/run.mjs -e 'return spill.read().result.filter((x) => x.status === "failed");'

# 5. Declarative CLI manifest discovery & execution
node src/run.mjs --no-default-plugins --manifest examples/codemode.tools.json --list-tools
```

### CLI Flags & Environment Variables

- `--code <js>` / `-e <js>`: execute inline async JS body (`tools`, `args`, `mapBounded`, `execTool`, `execJson`, `spill` in scope).
- `-` / `--stdin`: read inline JS body or ESM `export async function run` module from `stdin` (note: ESM snippets via `data:` URL do not support relative `./` imports; use file mode `<program.mjs>` for local imports).
- `--mcp-config <file>` / `CODEMODE_MCP_CONFIG`: load standard `{ "mcpServers": { ... } }` JSON config.
- `--mcp "alias=cmd arg1 arg2"`: attach an inline stdio MCP server (repeatable).
- `--manifest <file>` / `CODEMODE_MANIFEST`: load declarative CLI tools from JSON.
- `--plugins <csv>` / `CODEMODE_PLUGINS` / `--no-default-plugins`: select or disable built-in plugins (`gh,engram`).
- `--list-tools [filter]`: print compact JSON catalog (including compacted MCP schemas) and exit.
- `CODEMODE_MAX_OUTPUT_CHARS` (`32000`), `CODEMODE_MAX_STDIN_BYTES` (`1048576`), `CODEMODE_OUT_DIR` (`.agent/out`), `CODEMODE_MCP_VERBOSE` (`1`).

## Agent Integration

Drop [`SKILL.md`](./SKILL.md) into your agent's skills directory (Claude Code, Cursor, Codex, Antigravity) or copy its rules into your `AGENTS.md`.

## Credits

- **Engram** — persistent memory system for AI coding agents ([Gentleman-Programming/engram](https://github.com/Gentleman-Programming/engram)). It is also a reference integration for this tool: many homogeneous read-only CLI queries collapse into one turn. The optional `engram` plugin wraps its read-only CLI; this credit is a thank-you to the Gentleman Programming ecosystem, not a dependency or an official endorsement.
- **gentle-ai** — agent configuration harness and ODD workflow ([Gentleman-Programming/gentle-ai](https://github.com/Gentleman-Programming/gentle-ai)), which shaped the local agent workflow this tool was extracted from. Thanks to Alan Buscaglia and the Gentleman Programming community.
- **Code Mode lineage** — inspired by Cloudflare's Code Mode, Anthropic's Code Execution with MCP, the `run_code` design in dsh (deepseek-harness), and qwen-code's `exec`/CodeModeOnly. This is an independent implementation: it reuses their ideas, not their code.

## License

MIT © 2026 [sontoriyama](https://github.com/sontoriyama) — also building [Vozflow](https://vozflow.dev), fast voice dictation.
