import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parseArgs, quoteForCmd, buildCmdLine, probeArgv } from '../scripts/harness-probe.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'harness-probe.mjs');

test('harness-probe: --timeout must be a positive number of seconds (Gemini audit)', () => {
  assert.throws(() => parseArgs(['--run', 'pi', '--timeout', 'abc']), /positive number of seconds/);
  assert.throws(() => parseArgs(['--run', 'pi', '--timeout']), /positive number of seconds/);
  assert.throws(() => parseArgs(['--run', 'pi', '--timeout', '0']), /positive number of seconds/);
  assert.equal(parseArgs(['--run', 'pi', '--timeout', '30']).timeoutMs, 30_000);
});

test('harness-probe: the default bank comes from the home directory, not a hardcoded drive (Gemini audit)', () => {
  const { bank } = parseArgs(['--list']);
  if (process.env.CODEMODE_HARNESS_BANK) {
    assert.equal(bank, process.env.CODEMODE_HARNESS_BANK);
    return;
  }
  assert.equal(bank, join(homedir(), 'provesharneses'));
});

test('harness-probe: cmd escaping keeps a lone percent literal and turns quotes into apostrophes', () => {
  // Measured on Windows: `cmd /c echo 100%% ok` prints `100%%`, while `100% ok` prints `100%`.
  // Doubling only un-escapes inside .bat/.cmd files, so it corrupted every percent we sent.
  assert.equal(quoteForCmd('100% ok'), '"100% ok"');
  assert.equal(quoteForCmd('dice "no"'), '"dice \'no\'"');
});

test('harness-probe: an argument shaped like an environment reference is refused (Gemini audit)', () => {
  // cmd.exe expands %TEMP% even inside double quotes, so no quoting can preserve it: running it
  // would send something different from what the record claims.
  assert.throws(() => buildCmdLine('codex', ['-p', 'lee %TEMP%\\x']), /expanded by cmd\.exe/);
  assert.equal(buildCmdLine('codex', ['-p', '100% ok']), 'codex -p "100% ok"');
  assert.equal(buildCmdLine('codex', ['--run', 'pi']), 'codex --run pi');
});

test('harness-probe: value flags reject a missing value instead of falling back (Gemini audit)', () => {
  // `--prompt-file` with nothing after it used to be `undefined`, which silently probed the
  // default prompt: the run looked normal and answered a question nobody asked.
  for (const flag of ['--manifest', '--prompt-file', '--bank', '--run']) {
    assert.throws(() => parseArgs([flag]), /requires a value/);
    assert.throws(() => parseArgs([flag, '--list']), /requires a value/);
  }
  // `--bank=` is just as empty as `--bank` followed by nothing, and used to write ./runs.
  assert.throws(() => parseArgs(['--bank=']), /requires a value/);
  assert.equal(parseArgs(['--run', 'all']).ids.join(','), 'all');
});

test('harness-probe: the prompt reaches the child byte for byte, dollar signs included', () => {
  // String.replace interprets $$ and $& in the replacement: a prompt containing them was rewritten
  // silently before it was sent.
  const prompt = 'cuesta $$5 y $& sigue igual';
  assert.deepEqual(
    probeArgv({ headless: ['-p', '{prompt}'] }, prompt, { flatten: false }),
    ['-p', prompt],
  );
});

test('harness-probe: a run record measures the probe, not its own --version spawn', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-probe-'));
  try {
    writeFileSync(join(dir, 'probe.md'), 'probe');
    writeFileSync(join(dir, 'harnesses.json'), JSON.stringify({
      promptFile: 'probe.md',
      harnesses: [{
        id: 'stub',
        label: 'Stub',
        bin: process.execPath,
        // Deliberately slow: if the version probe ran inside the measured window, durationMs
        // would report it instead of the probe.
        versionArgs: ['-e', 'setTimeout(() => {}, 1200)'],
        headless: ['-e', 'console.log("probe ok")'],
        mcpTarget: 'claude',
      }],
    }));
    const res = spawnSync(process.execPath, [SCRIPT, '--run', 'stub', '--manifest', join(dir, 'harnesses.json'), '--bank', dir, '--timeout', '60'], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    // The summary strips stdout/stderr on purpose; the record file is the evidence.
    const record = JSON.parse(readFileSync(join(dir, 'runs', out.runId, 'stub.json'), 'utf8'));
    assert.equal(record.exitCode, 0);
    assert.match(record.stdout, /probe ok/);
    assert.ok(record.durationMs < 1000, `durationMs ${record.durationMs} must not include the --version spawn`);
    assert.equal(record.argv[0], process.execPath, 'the record carries the executable it actually ran');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
