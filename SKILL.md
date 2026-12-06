---
name: agent-maxicodemode
description: Batch 4+ homogeneous read-only CLI queries (GitHub, git, custom manifest CLIs, memory) into one tool call via inline/stdin/file execution with progressive tool discovery, bounded output, and disk spill.
---

# Agent MaxiCodeMode

Use local script orchestration when a task needs **>= 4 homogeneous read-only CLI queries** and you want aggregated results without flooding the context window.

## When to use

- **Use `agent-maxicodemode`** for >= 4 homogeneous CLI/API read queries (declarative `--manifest` CLIs, optional `gh`/`engram` plugins, or `execTool`/`execJson`) that benefit from bounded concurrency + aggregation into a compact summary.
- **Do NOT use it** for:
  - 1–2 quick queries (direct tool call is cheaper).
  - File reads, searches, or edits when your harness already provides fast native parallel/batched file tools.
  - Irreversible writes or external side effects (comments, pushes, merges, deletes) — keep those in visible tool calls.

## Usage

```bash
# Progressive discovery (check available tools first)
node src/run.mjs --list-tools [filter] [--manifest codemode.tools.json]

# Inline execution (no temp .mjs file needed)
node src/run.mjs -e "return await mapBounded(args.targets, 4, (t) => tools.gh.prStatus(t))" '{"targets":[...]}'

# Stdin execution (multi-line snippets or ESM export)
node src/run.mjs - '{"targets":[...]}' <<'EOF'
return await mapBounded(args.targets, 4, (t) => tools.gh.prStatus(t));
EOF

# Reusable file mode
node src/run.mjs <program.mjs> '{"targets":[...]}'
```

## Rules

1. Prefer `-e` / `stdin` (`-`) for one-off batches so you do not burn a `write_file` call or leave temp files on disk.
2. Call `tools.*` / `tools.call()` (or `execTool` / `execJson`) with `mapBounded(items, 4, fn)` — never shell out with inline `--jq`.
3. Return compact summaries (counts, statuses, short excerpts), never raw unedited payloads.
4. `run.mjs` is an output-bounding runner, not a security sandbox; keep programs strictly read-only.
5. Outputs above `CODEMODE_MAX_OUTPUT_CHARS` (default `32000`) are truncated head+tail on stdout and always spilled as full valid JSON to `.agent/out/` (ensure `.agent/out/` is in `.gitignore`).
