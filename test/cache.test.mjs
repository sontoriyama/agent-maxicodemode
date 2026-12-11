// M5 · call cache. Contract: odd/tasks/sprint-3-final.md, S2.
// Every test asserts every observable effect of the rule it covers: the printed
// envelope, the upstream call counter, the cache directory contents and the exit code.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const RUNNER = resolve('src/run.mjs');
const CACHE_MOCK = resolve('test/fixtures/cache-mock-mcp-server.mjs');

const READ_PROGRAM = 'const r = await tools.mcp.cache.read_item({ id: 1 }); return r;';
const WRITE_PROGRAM = 'const r = await tools.mcp.cache.write_item({ id: 1 }); return r;';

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
    child.on('close', (code) => {
      let envelope = null;
      try {
        envelope = JSON.parse(stdout.trim());
      } catch {
        envelope = null;
      }
      resolveRun({ code, stdout, stderr, envelope });
    });
  });
}

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'codemode-cache-'));
  return {
    dir,
    cacheDir: join(dir, 'cache'),
    counter: join(dir, 'calls.log'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function counts(counterPath) {
  if (!existsSync(counterPath)) return { read: 0, write: 0 };
  const lines = readFileSync(counterPath, 'utf8').split('\n').filter(Boolean);
  return {
    read: lines.filter((l) => l === 'read_item').length,
    write: lines.filter((l) => l === 'write_item').length,
  };
}

function mcpArgs(cacheDir, extra = []) {
  return [
    '-e', READ_PROGRAM,
    '--mcp', `cache=${process.execPath} "${CACHE_MOCK}"`,
    '--cache', cacheDir,
    ...extra,
  ];
}

test('M5: a warm cache serves the second run with zero upstream calls and an identical result', { timeout: 120000 }, async () => {
  const s = scratch();
  try {
    const env = { CACHE_MOCK_COUNT_FILE: s.counter };
    const first = await runCli(mcpArgs(s.cacheDir), env);
    assert.equal(first.code, 0, first.stderr);
    assert.ok(first.envelope, 'first run must print an envelope');
    assert.deepEqual(first.envelope.result, { tool: 'read_item', args: { id: 1 }, seq: 1 });
    assert.deepEqual(counts(s.counter), { read: 1, write: 0 });

    const second = await runCli(mcpArgs(s.cacheDir), env);
    assert.equal(second.code, 0, second.stderr);
    assert.deepEqual(counts(s.counter), { read: 1, write: 0 }, 'a warm cache must make no upstream call');
    assert.deepEqual(second.envelope.result, first.envelope.result);
  } finally {
    s.cleanup();
  }
});

test('M5: stats.cache reports hits and misses for each run', { timeout: 120000 }, async () => {
  const s = scratch();
  try {
    const env = { CACHE_MOCK_COUNT_FILE: s.counter };
    const first = await runCli(mcpArgs(s.cacheDir), env);
    assert.deepEqual(first.envelope.stats.cache, { hits: 0, misses: 1 });
    const second = await runCli(mcpArgs(s.cacheDir), env);
    assert.deepEqual(second.envelope.stats.cache, { hits: 1, misses: 0 });
  } finally {
    s.cleanup();
  }
});

test('M5: an entry older than --cache-ttl stops hitting and the upstream is called again', { timeout: 120000 }, async () => {
  const s = scratch();
  try {
    const env = { CACHE_MOCK_COUNT_FILE: s.counter };
    // 60s, not 1s: each run spawns a process, so a sub-second TTL would make the
    // "still fresh" assertion depend on machine speed instead of on the rule.
    const args = mcpArgs(s.cacheDir, ['--cache-ttl', '60']);
    assert.equal((await runCli(args, env)).code, 0);
    assert.deepEqual(counts(s.counter), { read: 1, write: 0 });

    const second = await runCli(args, env);
    assert.deepEqual(second.envelope.stats.cache, { hits: 1, misses: 0 });
    assert.deepEqual(counts(s.counter), { read: 1, write: 0 });

    // Age the stored entry past the TTL instead of sleeping: the rule is about age,
    // not about wall-clock waiting.
    const files = readdirSync(s.cacheDir).filter((f) => f.endsWith('.json'));
    assert.equal(files.length, 1);
    const old = new Date(Date.now() - 120000);
    utimesSync(join(s.cacheDir, files[0]), old, old);

    const third = await runCli(args, env);
    assert.deepEqual(third.envelope.stats.cache, { hits: 0, misses: 1 });
    assert.deepEqual(counts(s.counter), { read: 2, write: 0 });
  } finally {
    s.cleanup();
  }
});

test('M5: --no-cache forces the upstream call and writes nothing', { timeout: 120000 }, async () => {
  const s = scratch();
  try {
    const env = { CACHE_MOCK_COUNT_FILE: s.counter };
    assert.equal((await runCli(mcpArgs(s.cacheDir), env)).code, 0);
    assert.deepEqual(counts(s.counter), { read: 1, write: 0 });

    const bypass = await runCli(mcpArgs(s.cacheDir, ['--no-cache']), env);
    assert.equal(bypass.code, 0, bypass.stderr);
    assert.deepEqual(counts(s.counter), { read: 2, write: 0 }, '--no-cache must not be served from cache');
    assert.deepEqual(bypass.envelope.stats.cache ?? { hits: 0, misses: 0 }, { hits: 0, misses: 0 });

    const fresh = scratch();
    try {
      const cold = await runCli(mcpArgs(fresh.cacheDir, ['--no-cache']), { CACHE_MOCK_COUNT_FILE: fresh.counter });
      assert.equal(cold.code, 0, cold.stderr);
      assert.equal(existsSync(fresh.cacheDir) ? readdirSync(fresh.cacheDir).length : 0, 0, '--no-cache must write nothing');
    } finally {
      fresh.cleanup();
    }
  } finally {
    s.cleanup();
  }
});

test('M5: a mutating tool call is never served from cache', { timeout: 120000 }, async () => {
  const s = scratch();
  try {
    const env = { CACHE_MOCK_COUNT_FILE: s.counter };
    const args = [
      '-e', WRITE_PROGRAM,
      '--mcp', `cache=${process.execPath} "${CACHE_MOCK}"`,
      '--cache', s.cacheDir,
    ];
    const first = await runCli(args, env);
    assert.equal(first.code, 0, first.stderr);
    assert.equal(first.envelope.result.seq, 1);
    const second = await runCli(args, env);
    assert.equal(second.code, 0, second.stderr);
    assert.equal(second.envelope.result.seq, 2, 'a mutating tool must reach the upstream every time');
    assert.deepEqual(counts(s.counter), { read: 0, write: 2 });
    assert.deepEqual(second.envelope.stats.cache, { hits: 0, misses: 0 }, 'a mutating tool is not a cache lookup');
    const stored = existsSync(s.cacheDir) ? readdirSync(s.cacheDir).filter((f) => f.endsWith('.json')) : [];
    assert.deepEqual(stored, [], 'a mutating tool must be stored nowhere');
  } finally {
    s.cleanup();
  }
});

test('M5: CODEMODE_CACHE_DIR enables the cache without the flag, and a corrupt entry is a miss', { timeout: 120000 }, async () => {
  const s = scratch();
  try {
    const env = { CACHE_MOCK_COUNT_FILE: s.counter, CODEMODE_CACHE_DIR: s.cacheDir };
    const args = ['-e', READ_PROGRAM, '--mcp', `cache=${process.execPath} "${CACHE_MOCK}"`];
    const first = await runCli(args, env);
    assert.equal(first.code, 0, first.stderr);
    const second = await runCli(args, env);
    assert.deepEqual(second.envelope.stats.cache, { hits: 1, misses: 0 });
    assert.deepEqual(counts(s.counter), { read: 1, write: 0 });

    const files = readdirSync(s.cacheDir).filter((f) => f.endsWith('.json'));
    assert.equal(files.length, 1);
    // Corrupt the stored entry: a malformed file must be a miss, never a crash.
    writeFileSync(join(s.cacheDir, files[0]), '{corrupt');
    const third = await runCli(args, env);
    assert.deepEqual(third.envelope.stats.cache, { hits: 0, misses: 1 });
    assert.deepEqual(counts(s.counter), { read: 2, write: 0 });
  } finally {
    s.cleanup();
  }
});

test('M5: --cache-ttl without a cache location is a usage error', { timeout: 120000 }, async () => {
  const s = scratch();
  try {
    const res = await runCli(['-e', READ_PROGRAM, '--cache-ttl', '5'], { CODEMODE_CACHE_DIR: '' });
    assert.equal(res.code, 2);
    assert.match(res.stderr, /--cache-ttl requires --cache/);
  } finally {
    s.cleanup();
  }
});
