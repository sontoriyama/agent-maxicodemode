---
name: agent-maxicodemode
description: Batch 4+ homogeneous read-only CLI queries (GitHub, memory, APIs) into a single tool call with bounded output and disk spill.
---

# Agent MaxiCodeMode

Use local script orchestration when a task needs **>= 4 homogeneous read-only CLI queries** (PRs, issues, external CLIs) and you want aggregated results without flooding the context window.

## When to use

- **Use `agent-maxicodemode` (`node src/run.mjs`)** for >= 4 homogeneous CLI/API read queries (`gh`, optional `engram`, custom `execTool`/`execJson` bindings) that benefit from bounded concurrency + aggregation into a compact summary.
- **Do NOT use it** for:
  - 1–2 quick queries (direct tool call is cheaper).
  - File reads, searches, or edits when your harness already provides fast native parallel/batched file tools.
  - Irreversible writes or external side effects (comments, pushes, merges, deletes) — keep those in visible tool calls.

## Usage

```bash
# POSIX / PowerShell
node src/run.mjs <program.mjs> '{"targets":[...]}'

# Windows cmd.exe
node src/run.mjs <program.mjs> "{\"targets\":[...]}"
```

## Rules

1. Inside programs, call `tools.*` (or `execTool` / `execJson` from `agent-maxicodemode` for custom bindings) — never shell out with inline `--jq`.
2. Return compact summaries (counts, statuses, short excerpts), never raw unedited payloads.
3. `run.mjs` is an output-bounding runner, not a security sandbox; keep programs strictly read-only and cap concurrency (e.g. 4–6 in flight).
4. Outputs above `CODEMODE_MAX_OUTPUT_CHARS` (default `32000`) are truncated head+tail on stdout (plain text) and always spilled as full valid JSON to `.agent/out/` (ensure `.agent/out/` is in `.gitignore`).
