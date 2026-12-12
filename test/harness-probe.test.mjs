import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseArgs, quoteForCmd, buildCmdLine } from '../scripts/harness-probe.mjs';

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
  assert.equal(parseArgs(['--run', 'all']).ids.join(','), 'all');
});
