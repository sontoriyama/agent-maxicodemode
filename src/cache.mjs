// Call cache for read-only tool calls (M5, see odd/tasks/sprint-3-final.md S2).
//
// One entry per (alias, tool, canonical args) key, stored as a single JSON file
// under the cache directory. Entries are written atomically with mode 0o600 and
// are never trusted blindly: an unreadable, malformed or foreign entry is a miss,
// never an error. Age is the file mtime, so the TTL is a property of the file and
// not of anything parsed out of it.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const CACHE_ENTRY_VERSION = 1;

// Deterministic JSON: object keys sorted at every depth, cycles and unsupported
// values collapsed to null. Two programs that pass the same arguments in a
// different key order must produce the same cache key.
export function canonicalJson(value) {
  const seen = new Set();
  const walk = (input) => {
    if (input === null) return null;
    const kind = typeof input;
    if (kind === 'string' || kind === 'boolean') return input;
    if (kind === 'number') return Number.isFinite(input) ? input : null;
    if (kind === 'bigint') return input.toString();
    if (kind === 'undefined' || kind === 'function' || kind === 'symbol') return null;
    if (Array.isArray(input)) return input.map(walk);
    if (kind === 'object') {
      if (seen.has(input)) return null;
      seen.add(input);
      const out = {};
      for (const key of Object.keys(input).sort()) out[key] = walk(input[key]);
      seen.delete(input);
      return out;
    }
    return null;
  };
  const encoded = JSON.stringify(walk(value ?? {}));
  return encoded === undefined ? '{}' : encoded;
}

export function cacheKey(alias, tool, args) {
  return createHash('sha256')
    .update(`${alias}|${tool}|${canonicalJson(args ?? {})}`)
    .digest('hex');
}

export function createCallCache({ dir, ttlMs = 0, now = () => Date.now() } = {}) {
  if (typeof dir !== 'string' || dir.trim() === '') throw new Error('cache dir is required');
  const root = resolve(dir);
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 0;
  let hits = 0;
  let misses = 0;

  const fileFor = (key) => resolve(root, `${key}.json`);

  const get = (key) => {
    const path = fileFor(key);
    let stat;
    try {
      stat = statSync(path);
    } catch {
      misses += 1;
      return { hit: false };
    }
    if (!stat.isFile() || (ttl > 0 && now() - stat.mtimeMs >= ttl)) {
      if (stat.isFile()) {
        try { rmSync(path, { force: true }); } catch {}
      }
      misses += 1;
      return { hit: false };
    }
    let entry;
    try {
      entry = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      misses += 1;
      return { hit: false };
    }
    if (!entry || entry.v !== CACHE_ENTRY_VERSION || !Object.hasOwn(entry, 'value')) {
      misses += 1;
      return { hit: false };
    }
    hits += 1;
    return { hit: true, value: entry.value };
  };

  const set = (key, value) => {
    try {
      mkdirSync(root, { recursive: true });
      const tmp = resolve(root, `.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
      writeFileSync(tmp, JSON.stringify({ v: CACHE_ENTRY_VERSION, key, createdAt: now(), value }), {
        mode: 0o600,
        flag: 'wx',
      });
      renameSync(tmp, fileFor(key));
      return true;
    } catch {
      return false;
    }
  };

  const stats = () => ({ hits, misses });

  return { dir: root, ttlMs: ttl, fileFor, key: cacheKey, get, set, stats };
}
