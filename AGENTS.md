# AGENTS.md — Repository Rules for `agent-maxicodemode`

This file guides coding agents contributing to **this repository**. For using `agent-maxicodemode` as a tool in other projects, see [`SKILL.md`](./SKILL.md).

## Architectural Invariants

1. **Zero npm dependencies, pure Node.js `>= 20` ESM:** Never add runtime or dev dependencies to `package.json`. Keep the packed tarball lean (`npm pack --dry-run` should stay compact).
2. **Cross-platform (Linux, macOS, Windows):**
   - Never use `shell: true` with untrusted args; use `execFile` / `spawn` with explicit argv (and `quoteCmdArg` + `ComSpec` only for resolved `.cmd`/`.bat` shims on Windows).
   - Keep `package.json`'s `"test"` script listing test files explicitly (`node --test test/codemode.test.mjs test/mcp-client.test.mjs`) — Windows + Node 20 does not expand `test/*.test.mjs` globs, and bare `node --test` hangs on `test/fixtures/mock-mcp-server.mjs`.
3. **Cancellation & cleanup:** Always propagate `{ signal }` (`AbortSignal`) through `mapBounded`, `execTool`, manifest tools, plugins, and `McpStdioClient` (`notifications/cancelled` + POSIX process-group / Windows `taskkill /T /F` teardown).
4. **Honest security model:** This is an output-bounding orchestration runner, **not** a sandbox. Never claim sandbox isolation or add `node:vm` pseudo-sandboxes.
5. **Spill safety:** Keep spilled files in `CODEMODE_OUT_DIR` (`.agent/out/`, `0o600`, `wx`), enforce path-containment (`isAbsolute(rel)` + `..` checks) in `spill.read()`, and keep `.agent/out/` in `.gitignore`.
6. **Docs must match the runtime.** When a CLI flag, env var, limit or API changes, update `README.md`, `SKILL.md` and `docs/pig.md` in the same change. `docs/pig.md` compares this runner against PiG's native `codemode`, so it also needs a pass whenever PiG's codemode API changes (verified against `pig` 1.7.0; check `pig docs path` → `codemode.md`).

## Required Verification Before Committing

```bash
npm test
node bench/benchmark.mjs
npm pack --dry-run
```

All 6 CI jobs (`ubuntu / macos / windows × Node 20 / 22`) must stay green.
