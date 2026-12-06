# agent-maxicodemode

Zero-dependency local **code-mode** runner for AI coding agents. Batch multiple read-only CLI queries (`gh`, custom CLIs, or optional `engram`) into **one tool call**, aggregate the results in Node.js, and return a bounded output with automatic full-JSON disk spill.

## Why

Calling a CLI tool 6–12 times in a row wastes agent turns, triggers repeated safety/permission checks, and dumps raw JSON into the context window.

With `agent-maxicodemode`, one shell tool call runs a fresh Node ESM program with typed read-only bindings:

- **Measured example** (5 GitHub PRs + 1 issue): **6–12 tool calls → 1 tool call**, **~2.3 s**, **~1.7 KB** of compact output instead of raw JSON payloads.
- **Bounded stdout + disk spill**: full JSON is always written to `.agent/out/` (with `0o600` permissions and unique PID+hex filenames). When stdout exceeds `CODEMODE_MAX_OUTPUT_CHARS` (default `32000`), stdout is truncated head+tail as plain text (the spilled file always holds valid, untruncated JSON).
- **Read-only by convention (not a sandbox)**: programs run with normal host Node.js privileges. The built-in bindings (`tools.gh.*`, optional `tools.engram.search`) are strictly read-only; keep writes and external side effects outside programs in explicit, visible tool calls.

> **Important:** Add `.agent/out/` to your project's `.gitignore` so spilled PR/issue/memory payloads are never committed.

## When to use (and when NOT to)

| Workload | Use `agent-maxicodemode`? |
| :--- | :--- |
| >= 4 homogeneous CLI/API read queries (`gh`, etc.) | **Yes** — huge reduction in turns and tokens |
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
- **Anthropic Code Mode**: keeping intermediate tool payloads out of the model context window.

## License

MIT © 2026 sontoriyama
