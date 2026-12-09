import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { renderSkill, runDoctor } from '../src/doctor.mjs';
import { EXIT_CODES, parseCliArgs } from '../src/run.mjs';

const RUNNER = resolve('src/run.mjs');

function runCli(args, env = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [RUNNER, ...args], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.stdin.end();
    child.on('close', (code) => resolveRun({ code, stdout, stderr }));
  });
}

test('disabled built-in plugin and mcp access emit actionable hints while preserving undefined semantics', async () => {
  // Feature detection and optional chaining remain untouched (no Proxy stub).
  const featureCheck = await runCli([
    '-e',
    'return { type: typeof tools.gh, bool: Boolean(tools.gh), opt: tools.gh?.searchPRs?.({}) ?? null, has: "gh" in tools, keys: Object.keys(tools) }',
  ], { CODEMODE_PLUGINS: '' });
  assert.equal(featureCheck.code, EXIT_CODES.OK, featureCheck.stderr);
  const featureJson = JSON.parse(featureCheck.stdout);
  assert.equal(featureJson.ok, true);
  assert.deepEqual(featureJson.result, {
    type: 'undefined',
    bool: false,
    opt: null,
    has: false,
    keys: ['describe', 'call'],
  });

  // Direct property access on disabled tools.gh gives a TypeError enriched with Hint.
  const ghErr = await runCli(['-e', 'return await tools.gh.searchPRs({})'], { CODEMODE_PLUGINS: '' });
  assert.equal(ghErr.code, EXIT_CODES.PROGRAM_ERROR);
  const ghJson = JSON.parse(ghErr.stdout);
  assert.equal(ghJson.ok, false);
  assert.match(ghJson.error.message, /Cannot read properties of undefined/);
  assert.match(ghJson.error.message, /Hint:.*built-in plugin "gh" is disabled; pass --plugins gh/);

  // Direct property access on unconfigured tools.mcp gives an MCP hint.
  const mcpErr = await runCli(['-e', 'return await tools.mcp.mock.echo({})'], { CODEMODE_PLUGINS: '' });
  assert.equal(mcpErr.code, EXIT_CODES.PROGRAM_ERROR);
  const mcpJson = JSON.parse(mcpErr.stdout);
  assert.match(mcpJson.error.message, /Hint:.*no MCP upstreams configured; pass --mcp-config or --mcp/);

  // Unrelated TypeError does not falsely attach a plugin hint.
  const unrelatedErr = await runCli(['-e', 'const x = undefined; return x.foo'], { CODEMODE_PLUGINS: '' });
  assert.equal(unrelatedErr.code, EXIT_CODES.PROGRAM_ERROR);
  const unrelatedJson = JSON.parse(unrelatedErr.stdout);
  assert.doesNotMatch(unrelatedJson.error.message, /Hint:/);

  // Feature detection / optional chaining + unrelated TypeError must NOT attach a false Hint.
  const optChainErr = await runCli([
    '-e',
    'const pr = tools.gh?.searchPRs?.({}) ?? {}; return pr.items.length;',
  ], { CODEMODE_PLUGINS: '' });
  assert.equal(optChainErr.code, EXIT_CODES.PROGRAM_ERROR);
  assert.doesNotMatch(JSON.parse(optChainErr.stdout).error.message, /Hint:/);

  const ifGuardErr = await runCli([
    '-e',
    'if (tools.gh) return await tools.gh.searchPRs({}); const x = undefined; return x.foo;',
  ], { CODEMODE_PLUGINS: '' });
  assert.equal(ifGuardErr.code, EXIT_CODES.PROGRAM_ERROR);
  assert.doesNotMatch(JSON.parse(ifGuardErr.stdout).error.message, /Hint:/);

  // Enabled plugin denied by --allow-tools reports allowlist denial, never "plugin disabled".
  const deniedPlugin = await runCli([
    '--plugins', 'gh', '--allow-tools', '',
    '-e', 'return await tools.gh.searchPRs({})',
  ]);
  assert.equal(deniedPlugin.code, EXIT_CODES.PROGRAM_ERROR);
  const deniedJson = JSON.parse(deniedPlugin.stdout);
  assert.match(deniedJson.error.message, /tool not allowed by --allow-tools/);
  assert.doesNotMatch(deniedJson.error.message, /disabled/);
});

test('tools.call() returns deterministic hints for disabled plugins, missing MCP, and available namespaces', async () => {
  const ghCall = await runCli(['-e', 'return await tools.call("gh.searchPRs", {})'], { CODEMODE_PLUGINS: '' });
  assert.equal(ghCall.code, EXIT_CODES.PROGRAM_ERROR);
  const ghCallJson = JSON.parse(ghCall.stdout);
  assert.equal(ghCallJson.error.kind, 'tool-call');
  assert.match(ghCallJson.error.message, /built-in plugin "gh" is disabled; pass --plugins gh/);

  const mcpCall = await runCli(['-e', 'return await tools.call("mcp.mock.echo", {})'], { CODEMODE_PLUGINS: '' });
  assert.equal(mcpCall.code, EXIT_CODES.PROGRAM_ERROR);
  const mcpCallJson = JSON.parse(mcpCall.stdout);
  assert.match(mcpCallJson.error.message, /no MCP upstreams configured; pass --mcp-config or --mcp/);

  const emptyCall = await runCli(['-e', 'return await tools.call("other.op", {})'], { CODEMODE_PLUGINS: '' });
  assert.equal(emptyCall.code, EXIT_CODES.PROGRAM_ERROR);
  const emptyCallJson = JSON.parse(emptyCall.stdout);
  assert.match(emptyCallJson.error.message, /no tools loaded; pass --plugins, --mcp-config, --mcp, or --manifest/);

  const withPluginCall = await runCli(['--plugins', 'gh', '-e', 'return await tools.call("other.op", {})']);
  assert.equal(withPluginCall.code, EXIT_CODES.PROGRAM_ERROR);
  const withPluginJson = JSON.parse(withPluginCall.stdout);
  assert.match(withPluginJson.error.message, /available namespaces: gh/);

  const activePluginUnknownMethod = await runCli(['--plugins', 'gh', '-e', 'return await tools.call("gh.nonexistent", {})']);
  assert.equal(activePluginUnknownMethod.code, EXIT_CODES.PROGRAM_ERROR);
  const activePluginJson = JSON.parse(activePluginUnknownMethod.stdout);
  assert.match(activePluginJson.error.message, /available namespaces: gh/);
  assert.doesNotMatch(activePluginJson.error.message, /disabled/);
});

test('strict mode rejects undeclared assignment in -e and strict-mode syntax errors in --validate', async () => {
  for (const [snippet, ident] of [
    ['result = 41 + 1', 'result'],
    ['for (i = 0; i < 1; i++) {}', 'i'],
    ['if (true) x = 1', 'x'],
    ['if (false) {} else x = 1', 'x'],
  ]) {
    const sloppyAssign = await runCli(['-e', snippet]);
    assert.equal(sloppyAssign.code, EXIT_CODES.PROGRAM_ERROR);
    const sloppyJson = JSON.parse(sloppyAssign.stdout);
    assert.equal(sloppyJson.ok, false);
    assert.match(sloppyJson.error.message, new RegExp(`${ident} is not defined`));
    assert.match(
      sloppyJson.error.message,
      new RegExp(`Hint: strict mode is enabled; use "return \\.\\.\\." or declare "const ${ident} = \\.\\.\\."`),
    );
  }

  // Non-assignment ReferenceErrors (reads, comparisons, arrow/destructuring defaults) must NOT emit the undeclared-assignment hint.
  for (const snippet of [
    'return unknownIdent + 1',
    'if (unknownIdent == 1) return 1;',
    'unknownIdent => unknownIdent + 1; return unknownIdent;',
    '(unknownIdent = 1) => unknownIdent; return unknownIdent;',
    '(\n  unknownIdent = 1\n) => unknownIdent; return unknownIdent;',
    '({ unknownIdent = 1 }) => unknownIdent; return unknownIdent;',
    '({\n  unknownIdent = 1\n}) => unknownIdent; return unknownIdent;',
    '({\n  a,\n  unknownIdent = 1\n}) => a + unknownIdent; return unknownIdent;',
  ]) {
    const readRefErr = await runCli(['-e', snippet]);
    assert.equal(readRefErr.code, EXIT_CODES.PROGRAM_ERROR);
    const readRefJson = JSON.parse(readRefErr.stdout);
    assert.match(readRefJson.error.message, /unknownIdent is not defined/);
    assert.doesNotMatch(readRefJson.error.message, /Hint:/);
  }

  const validReturn = await runCli(['-e', 'return 41 + 1']);
  assert.equal(validReturn.code, EXIT_CODES.OK);
  assert.equal(JSON.parse(validReturn.stdout).result, 42);

  const strictSyntax = await runCli(['--validate', '-e', 'with ({}) {}']);
  assert.equal(strictSyntax.code, EXIT_CODES.PROGRAM_ERROR);
  const strictJson = JSON.parse(strictSyntax.stdout);
  assert.equal(strictJson.ok, false);
  assert.equal(strictJson.valid, false);
  assert.equal(strictJson.error.kind, 'syntax');
});

test('--doctor supports --skills <error|warn|off> and scopes blocking when --skill-path is explicit', async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'codemode-v093-doctor-'));
  try {
    const ccDir = join(fakeHome, '.commandcode', 'skills', 'mcp-code-mode');
    const agDir = join(fakeHome, '.gemini', 'skills', 'mcp-code-mode');
    mkdirSync(ccDir, { recursive: true });
    mkdirSync(agDir, { recursive: true });
    const ccPath = join(ccDir, 'SKILL.md');
    const agPath = join(agDir, 'SKILL.md');
    writeFileSync(ccPath, renderSkill('commandcode'), 'utf8');
    writeFileSync(agPath, '# stale antigravity skill\n', 'utf8');

    // 1. Default (skillsPolicy=error, no --skill-path): outdated auto-discovered skill blocks with hint.
    const defaultReport = runDoctor({ version: '0.9.3', homeDir: fakeHome });
    assert.equal(defaultReport.ok, false);
    assert.equal(defaultReport.skillsPolicy, 'error');
    const agEntry = defaultReport.skills.find((s) => s.target === 'antigravity');
    assert.equal(agEntry.status, 'outdated');
    assert.equal(agEntry.blocking, true);
    assert.match(agEntry.hint, /--skills warn/);

    // 2. --skills warn: outdated skill reported as non-blocking, ok: true.
    const warnReport = runDoctor({ version: '0.9.3', homeDir: fakeHome, skillsPolicy: 'warn' });
    assert.equal(warnReport.ok, true);
    assert.equal(warnReport.skillsPolicy, 'warn');
    assert.equal(warnReport.skills.find((s) => s.target === 'antigravity').blocking, false);

    // 3. --skills off: skips skill checks, ok: true.
    const offReport = runDoctor({ version: '0.9.3', homeDir: fakeHome, skillsPolicy: 'off' });
    assert.equal(offReport.ok, true);
    assert.equal(offReport.skillsPolicy, 'off');
    assert.deepEqual(offReport.skills, []);

    // 4. Explicit --skill-path (up-to-date) with another harness outdated: only explicit blocks => ok: true!
    const scopedOk = runDoctor({ version: '0.9.3', homeDir: fakeHome, skillPath: ccPath });
    assert.equal(scopedOk.ok, true);
    assert.equal(scopedOk.skills.find((s) => s.target === 'commandcode').blocking, false);
    assert.equal(scopedOk.skills.find((s) => s.target === 'antigravity').status, 'outdated');
    assert.equal(scopedOk.skills.find((s) => s.target === 'antigravity').blocking, false);

    // 5. Explicit --skill-path (outdated): blocks in error mode, passes in warn mode.
    const scopedFail = runDoctor({ version: '0.9.3', homeDir: fakeHome, skillPath: agPath });
    assert.equal(scopedFail.ok, false);
    assert.equal(scopedFail.skills.find((s) => s.target === 'antigravity').blocking, true);

    const scopedWarn = runDoctor({ version: '0.9.3', homeDir: fakeHome, skillPath: agPath, skillsPolicy: 'warn' });
    assert.equal(scopedWarn.ok, true);
    assert.equal(scopedWarn.skills.find((s) => s.target === 'antigravity').blocking, false);

    // 6. CLI flag parsing validation.
    assert.equal(parseCliArgs(['--doctor', '--skills', 'warn']).skillsPolicy, 'warn');
    assert.equal(parseCliArgs(['--doctor', '--skills=off']).skillsPolicy, 'off');
    assert.throws(() => parseCliArgs(['--doctor', '--skills', 'bogus']), /invalid --skills policy/);

    const badCli = await runCli(['--doctor', '--skills', 'bogus']);
    assert.equal(badCli.code, EXIT_CODES.USAGE_ERROR);

    // 7. End-to-end CLI wiring for --doctor --skills warn and --doctor --skill-path with isolated HOME.
    const isoEnv = { HOME: fakeHome, USERPROFILE: fakeHome };
    const cliDefault = await runCli(['--doctor'], isoEnv);
    assert.equal(cliDefault.code, EXIT_CODES.PROGRAM_ERROR);
    assert.equal(JSON.parse(cliDefault.stdout).ok, false);

    const cliWarn = await runCli(['--doctor', '--skills', 'warn'], isoEnv);
    assert.equal(cliWarn.code, EXIT_CODES.OK, cliWarn.stderr);
    const cliWarnJson = JSON.parse(cliWarn.stdout);
    assert.equal(cliWarnJson.ok, true);
    assert.equal(cliWarnJson.skillsPolicy, 'warn');

    const cliScoped = await runCli(['--doctor', '--skill-path', ccPath], isoEnv);
    assert.equal(cliScoped.code, EXIT_CODES.OK, cliScoped.stderr);
    assert.equal(JSON.parse(cliScoped.stdout).ok, true);
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('CLI --list-tools includes additive hint only when empty with no tool sources configured', async () => {
  const emptyRes = await runCli(['--list-tools'], { CODEMODE_PLUGINS: '', CODEMODE_MCP_CONFIG: '', CODEMODE_MANIFEST: '' });
  assert.equal(emptyRes.code, EXIT_CODES.OK);
  assert.equal(emptyRes.stderr, '');
  const emptyJson = JSON.parse(emptyRes.stdout);
  assert.deepEqual(emptyJson.tools, []);
  assert.match(emptyJson.hint, /no tool sources configured/);

  const pluginRes = await runCli(['--plugins', 'gh', '--list-tools']);
  assert.equal(pluginRes.code, EXIT_CODES.OK);
  const pluginJson = JSON.parse(pluginRes.stdout);
  assert.ok(pluginJson.tools.length > 0);
  assert.equal(pluginJson.hint, undefined);

  // Empty result WITH a configured source (filtered out by --allow-tools) must NOT emit the "no tool sources" hint.
  const filteredEmpty = await runCli(['--plugins', 'gh', '--allow-tools', 'nonexistent*', '--list-tools']);
  assert.equal(filteredEmpty.code, EXIT_CODES.OK);
  const filteredJson = JSON.parse(filteredEmpty.stdout);
  assert.deepEqual(filteredJson.tools, []);
  assert.equal(filteredJson.hint, undefined);
});

test('file and ESM module Illegal return statement emit actionable export default run hint', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'codemode-esm-hint-'));
  try {
    const badFile = join(dir, 'top-return.mjs');
    writeFileSync(badFile, 'const x = 41 + 1;\nreturn x;\n', 'utf8');

    const runRes = await runCli([badFile]);
    assert.equal(runRes.code, EXIT_CODES.PROGRAM_ERROR);
    const runJson = JSON.parse(runRes.stdout);
    assert.equal(runJson.ok, false);
    assert.match(runJson.error.message, /Illegal return statement/i);
    assert.match(runJson.error.message, /Hint: file programs are ESM modules; export "export default async function run/);

    const valRes = await runCli(['--validate', badFile]);
    assert.equal(valRes.code, EXIT_CODES.PROGRAM_ERROR);
    const valJson = JSON.parse(valRes.stdout);
    assert.equal(valJson.ok, false);
    assert.equal(valJson.valid, false);
    assert.equal(valJson.error.kind, 'syntax');
    assert.match(valJson.error.message, /Hint: file programs are ESM modules; export "export default async function run/);

    const inlineEsmRes = await runCli(['-e', "import os from 'node:os'; return os.platform();"]);
    assert.equal(inlineEsmRes.code, EXIT_CODES.PROGRAM_ERROR);
    const inlineEsmJson = JSON.parse(inlineEsmRes.stdout);
    assert.equal(inlineEsmJson.ok, false);
    assert.match(inlineEsmJson.error.message, /Illegal return statement/i);
    assert.match(inlineEsmJson.error.message, /Hint: ESM modules cannot use top-level return; export "export default async function run/);

    const inlineEsmValRes = await runCli(['--validate', '-e', "import os from 'node:os'; return os.platform();"]);
    assert.equal(inlineEsmValRes.code, EXIT_CODES.PROGRAM_ERROR);
    const inlineEsmValJson = JSON.parse(inlineEsmValRes.stdout);
    assert.equal(inlineEsmValJson.ok, false);
    assert.equal(inlineEsmValJson.valid, false);
    assert.equal(inlineEsmValJson.error.kind, 'syntax');
    assert.match(inlineEsmValJson.error.message, /Illegal return statement/i);
    assert.match(inlineEsmValJson.error.message, /Hint: ESM modules cannot use top-level return; export "export default async function run/);

    // Body-mode Illegal return inside a class static block must NOT emit the ESM module hint.
    for (const cliArgs of [
      ['-e', 'class A { static { return 1; } }'],
      ['--validate', '-e', 'class A { static { return 1; } }'],
    ]) {
      const staticBlockRes = await runCli(cliArgs);
      assert.equal(staticBlockRes.code, EXIT_CODES.PROGRAM_ERROR);
      const staticBlockJson = JSON.parse(staticBlockRes.stdout);
      assert.equal(staticBlockJson.ok, false);
      assert.match(staticBlockJson.error.message, /Illegal return statement/i);
      assert.doesNotMatch(staticBlockJson.error.message, /Hint:/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('release hygiene: README envelope version matches package.json and skills document ESM run export', () => {
  const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
  const readme = readFileSync(resolve('README.md'), 'utf8');
  const envelopeVersionMatch = /"ok":\s*true,\s*\r?\n\s*"version":\s*"([^"]+)"/.exec(readme);
  assert.ok(envelopeVersionMatch, 'README.md must include an example output envelope with "version"');
  assert.equal(envelopeVersionMatch[1], pkg.version, 'README.md example envelope version drifted from package.json');

  for (const target of ['default', 'commandcode', 'antigravity', 'pig']) {
    const content = renderSkill(target);
    assert.match(content, /export default async function run/, `skill "${target}" must document ESM export default async function run`);
  }
});
