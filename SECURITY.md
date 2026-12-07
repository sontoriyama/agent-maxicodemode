# Security Policy

## Supported Versions

Security fixes are applied to the latest `0.x` minor release:

| Version | Supported |
| :--- | :---: |
| `0.7.x` | Yes |
| `< 0.7.0` | No |

## Threat Model (Read Before Reporting)

`mcp-code-mode` is a **local workflow and output-bounding orchestration runner**, **not a security sandbox**:

- **Privilege model:** Both CLI runs (`-e`, `-`, `<program.mjs>`) and `--serve-mcp` (`run_code`) execute arbitrary JavaScript in Node.js with the current user's OS privileges. Enabling `--serve-mcp` is an explicit opt-in.
- **Prompt injection:** Untrusted content returned by upstream MCP servers or CLI tools (files, issue bodies, web pages, logs) can influence what an LLM passes to `run_code`. Treat `run_code` as equivalent to local shell execution.
- **Scope of `--allow-tools`:** `--allow-tools` is a tool-registry guardrail that filters `tools/list`, `listTools()`, and rejects denied calls through `tools.*`, `callTool()`, and `tools.call()`. It prevents accidental LLM calls to unapproved tools, **not** malicious code importing `node:fs` or `node:child_process`.
- **In-scope vulnerabilities:**
  - Command / argument / shell injection in `execTool`, manifest tools, plugins, or Windows `.cmd`/`.bat` shim quoting (`quoteCmdArg`).
  - Path traversal, symlink escape, or `/tmp` squatting in spill directory creation or `spill.read()` / `read_spill`.
  - Unbounded memory/stdin/stdout denial-of-service bypassing configured limits (`CODEMODE_MAX_STDIN_BYTES`, `CODEMODE_MAX_OUTPUT_CHARS`, `notifications/cancelled` queue bounds).
  - Process-tree leaks or environment/credential leakage outside explicit configuration.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

1. Use [GitHub Private Vulnerability Reporting](https://github.com/sontoriyama/mcp-code-mode/security/advisories/new) on this repository.
2. Include a clear reproduction (minimal script or JSON-RPC transcript), affected version, OS, and Node.js version.
3. You can expect an initial acknowledgement within **72 hours** and a remediation timeline once reproduced.
