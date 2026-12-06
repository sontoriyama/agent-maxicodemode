# agent-maxicodemode

**Local Code Mode for any shell-capable AI coding agent** — zero dependencies, zero MCP server, ~200 lines of Node.js (>= 20).

Batch multiple read-only CLI queries (`gh`, custom CLIs, or optional `engram`) into **one tool call**, filter and aggregate the payloads in JavaScript, and return a bounded summary to the model while spilling the full JSON to disk.

## Why this exists

Industry work from **Anthropic** (*Code Execution with MCP / Programmatic Tool Calling*) and **Cloudflare** (*Code Mode*) showed why direct tool-by-tool calling breaks down on multi-step agent tasks:

1. **The N+1 round-trip tax:** Calling a CLI 6–20 times in a row burns turns, latency, and repeated permission/safety checks.
2. **Context rot from intermediate payloads:** Dumping raw JSON from every call into the context window degrades reasoning and inflates token costs.

Most coding harnesses still do not ship a native Code Mode engine, or require cloud sandboxes/MCP proxies. **`agent-maxicodemode` brings the same pattern to any agent that can run `node`** (Claude Code, Command Code, Codex, Antigravity, Cursor, Aider, etc.):

| Metric (5 GitHub PRs + 1 issue) | Direct tool calls | `agent-maxicodemode` |
| :--- | :---: | :---: |
| Tool calls / turns | 6–12 | **1** |
| Raw JSON in context | tens of KB | **~1.7 KB** (aggregated summary) |
| Wall time | sequential round-trips | **~2.3 s** (bounded concurrency) |
| Overflow protection | none (blows up context) | **head+tail truncation + full JSON spill** |

### Key properties

- **Zero dependencies:** pure Node.js ESM (`>= 20`), runs anywhere `node` is installed.
- **Bounded stdout + lossless disk spill:** full valid JSON is always written to `.agent/out/` (`0o600` permissions, unique PID+hex filename). If stdout exceeds `CODEMODE_MAX_OUTPUT_CHARS` (default `32000`), stdout is truncated head+tail as plain text so one huge response never kills your session.
- **Read-only by convention (not a sandbox):** programs run with normal host Node.js privileges. Built-in bindings (`tools.gh.*`, optional `tools.engram.search`) are strictly read-only with flag-injection validation; keep writes and external side effects outside programs in explicit, visible tool calls.

> **Important:** Add `.agent/out/` to your project's `.gitignore` so spilled PR/issue/memory payloads are never committed.

## When to use (and when NOT to)

| Workload | Use `agent-maxicodemode`? |
| :--- | :--- |
| >= 4 homogeneous CLI/API read queries (`gh`, etc.) | **Yes** — cuts turns, latency, and context bloat |
| 1–2 simple queries | **No** — direct tool call is simpler |
| Local file reads / searches / edits | **No** — use your harness's native parallel/batched file tools |
| Writes / destructive / external side effects | **No** — keep them in explicit, reviewable tool calls |

## Quick Start

Requires Node.js >= 20. Zero npm dependencies.

```bash
# Run tests (works on Linux, macOS, and Windows cmd.exe/PowerShell)
npm test

# Run via node or the installed bin (`agent-maxicodemode`)
node src/run.mjs examples/pr-status.program.mjs '{"targets":[{"repo":"owner/repo","number":123}]}'
```

On Windows `cmd.exe`, use double quotes with escaped inner quotes:

```cmd
node src/run.mjs examples/pr-status.program.mjs "{\"targets\":[{\"repo\":\"owner/repo\",\"number\":123}]}"
```

### Environment variables

- `CODEMODE_MAX_OUTPUT_CHARS`: positive integer max characters printed to stdout before head+tail truncation (default: `32000`; invalid/empty values fall back to `32000`).
- `CODEMODE_OUT_DIR`: directory for full JSON spill files (default: `.agent/out`).

## Programmatic API & Custom Bindings

- `agent-maxicodemode` (`src/tools.mjs`) exports `tools`, `gh`, `engram`, `ToolCallError`, `execTool`, and `execJson`.
- `tools.engram.search` is an optional binding for the third-party [Engram](https://github.com/Gentleman-Programming/engram) memory CLI; it is only invoked if your program calls it.

Export `async function run({ tools, args })` (or a default function):

```js
export async function run({ tools, args }) {
  const prs = await Promise.all(
    args.targets.map((t) => tools.gh.prStatus(t)),
  );
  return prs.map((p) => ({ number: p.number, state: p.state, review: p.reviewDecision }));
}
```

## Agent integration

Drop [`SKILL.md`](./SKILL.md) into your agent's skills directory (or copy its rules into your `AGENTS.md`).

## Credits & Design Lineage

Inspired by code-mode designs across the agentic ecosystem:
- **dsh (`deepseek-harness`)**: single execution transport (`run_code`) + typed tool SDK + fresh worker isolation.
- **`qwen-code`**: bounded head+tail output with disk spill.
- **Anthropic & Cloudflare Code Mode**: keeping intermediate tool payloads out of the model context window.

## License

MIT © 2026 sontoriyama
