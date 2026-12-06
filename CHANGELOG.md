# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.3] - 2026-12-06

### Added

- `--version` / `-v` and `--help` / `-h`: both print to stdout and exit `0`.
- Every envelope now carries `version`. When stdout had to be truncated it also carries
  `spill.path`, so an agent can filter the full file on the next turn without parsing stderr.
  Keeping the path out of non-truncated envelopes avoids paying ~30 tokens per call for a path the
  caller does not need (visible in `bench/benchmark.mjs`).
- Tests for the CLI meta flags, usage errors, envelope fields, and module-syntax detection.
- Benchmark scenario with synthetic ~4 KB payloads (10.3k payload tokens across 10 direct calls
  vs ~102 in one turn) and a reproducible Node/platform/date header. The tiny-payload scenario now
  states that it saves turns, not tokens.
- `CHANGELOG.md`, a `prepublishOnly` test gate, and a publish workflow that uses npm provenance.
- CI installs the packed tarball into a clean prefix and runs the installed binary.

### Changed

- Unknown `--flags` are usage errors with exit `2`. They are no longer imported as program paths,
  which used to fail with exit `1` and leave a `--version-*.json` spill behind.
- Snippet vs. module detection now comes from the parser: `new AsyncFunction` is tried first and
  the `data:` module path is used only for real module syntax. Export-like text inside strings no
  longer misroutes a snippet.
- CI matrix adds Node 24 on Linux, macOS and Windows.
- README: reframed around who the tool is for (shell-only harnesses without native Code Mode),
  added explicit limitations and security model, a harness-fit table, an FAQ ("why not `node -e`?"),
  the real Install section, and refreshed flags/exit-code docs.

## [0.3.2] - 2026-12-06

### Added

- Contributor `AGENTS.md` with the repository's architectural invariants.
- PiG variant of the skill (`skills/pig/SKILL.md`) and `docs/pig.md` mapping PiG's native
  `codemode` tool against this runner.

### Changed

- README: package size wording and release metadata.

## [0.3.1] - 2026-12-06

### Added

- Credits for the Code Mode lineage, Engram and gentle-ai.

### Fixed

- CI: list test files explicitly so Windows + Node 20 pass.

## [0.3.0] - 2026-12-06

### Added

- `spill.read()` for follow-up filtering without re-running tools.
- Reproducible benchmark and a Linux/macOS/Windows CI matrix.
- Zero-dependency stdio MCP client (`--mcp` / `--mcp-config`) with `.cmd`/`.bat` support,
  bidirectional ping, buffer caps and process-tree teardown on Windows.
- Package metadata and hardened `mapBounded` concurrency/abort handling.

## [0.2.0] - 2026-12-06

### Added

- Inline (`-e` / `--code`) and stdin (`-` / `--stdin`) execution.
- Declarative CLI manifests (`--manifest`) and progressive tool discovery (`--list-tools`).

## [0.1.0] - 2026-12-06

### Added

- Initial release: zero-dependency local Code Mode runner with bounded stdout, lossless disk spill
  and an honest non-sandbox security model.
