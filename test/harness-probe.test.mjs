import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseArgs, quoteForCmd } from '../scripts/harness-probe.mjs';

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

test('harness-probe: cmd escaping neutralises percent expansion and quotes (Gemini audit)', () => {
  assert.equal(quoteForCmd('100% ok'), '"100%% ok"');
  assert.equal(quoteForCmd('dice "no"'), '"dice \'no\'"');
});
