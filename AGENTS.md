# AGENTS.md — Repository Rules for `mcp-code-mode`

This file guides coding agents contributing to **this repository**. For using `mcp-code-mode` as a tool in other projects, see [`SKILL.md`](./SKILL.md).

## Architectural Invariants

1. **Zero npm dependencies, pure Node.js `>= 20` ESM:** Never add runtime or dev dependencies to `package.json`. Keep the packed tarball lean (`npm pack --dry-run` should stay compact).
2. **Cross-platform (Linux, macOS, Windows):**
   - Never use `shell: true` with untrusted args; use `execFile` / `spawn` with explicit argv (and `quoteCmdArg` + `ComSpec` only for resolved `.cmd`/`.bat` shims on Windows).
   - Keep `package.json`'s `"test"` script listing test files explicitly (`node --test test/codemode.test.mjs test/mcp-client.test.mjs`) — Windows + Node 20 does not expand `test/*.test.mjs` globs, and bare `node --test` hangs on `test/fixtures/mock-mcp-server.mjs`.
3. **Cancellation & cleanup:** Always propagate `{ signal }` (`AbortSignal`) through `mapBounded`, `execTool`, manifest tools, plugins, and `McpStdioClient` (`notifications/cancelled` + POSIX process-group / Windows `taskkill /T /F` teardown).
4. **Honest security model:** This is an output-bounding orchestration runner, **not** a sandbox. Never claim sandbox isolation or add `node:vm` pseudo-sandboxes.
5. **Spill safety:** Keep spilled files in `CODEMODE_OUT_DIR` (default `<tmpdir>/mcp-code-mode[-<uid>]/<cwdHash>/`, `0o700` dir, `0o600` files, `wx`), enforce path-containment (`isAbsolute(rel)` + `..` checks + `realpathSync.native`) in `spill.read()` / `read_spill`, and never dirty the user's CWD by default.
6. **Docs must match the runtime.** When a CLI flag, env var, limit or API changes, update `README.md`, `SKILL.md` and `docs/pig.md` in the same change. `docs/pig.md` compares this runner against PiG's native `codemode`, so it also needs a pass whenever PiG's codemode API changes (verified against `pig` 1.7.0; check `pig docs path` → `codemode.md`).

## Required Verification Before Committing

```bash
npm test
node bench/benchmark.mjs
npm pack --dry-run
```

All 9 CI jobs (`ubuntu / macos / windows × Node 20 / 22 / 24`) must stay green, plus the
`pack-smoke` job that installs the packed tarball into a clean prefix and runs the binary.

## Releasing

1. Bump `version` in `package.json` and add the matching `CHANGELOG.md` entry in the same change.
2. Run `npm test`, `node bench/benchmark.mjs` and `npm pack --dry-run` from a clean tree.
3. Push `main` and create the GitHub Release for the tag (`gh release create vX.Y.Z --notes-file ...`).
   Publishing the release triggers `.github/workflows/publish.yml`.
4. The workflow publishes with `--provenance`. It expects npm trusted publishing configured for this
   repository and the `publish.yml` workflow; otherwise add an `NPM_TOKEN` secret and export it as
   `NODE_AUTH_TOKEN`.

Never publish from a dirty tree or from a branch other than `main`.
