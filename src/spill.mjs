// Spill directory resolution, POSIX ownership/permission hardening, and
// canonical containment checks for spill.read() / read_spill.
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const realpath = realpathSync.native ?? realpathSync;

export class SpillSecurityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SpillSecurityError';
  }
}

function canonicalCwd(cwd = process.cwd()) {
  let resolved;
  try {
    resolved = realpath(cwd);
  } catch {
    resolved = resolve(cwd);
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function resolveOutDirConfig(env = process.env, cwd = process.cwd()) {
  const explicitRaw = env?.CODEMODE_OUT_DIR?.trim();
  if (explicitRaw) {
    return {
      outDir: resolve(cwd, explicitRaw),
      isManagedTemp: false,
      rootDir: null,
    };
  }

  let baseTmp;
  try {
    baseTmp = realpath(tmpdir());
  } catch {
    baseTmp = resolve(tmpdir());
  }

  const rootName = typeof process.getuid === 'function'
    ? `mcp-code-mode-${process.getuid()}`
    : 'mcp-code-mode';

  const cwdHash = createHash('sha256')
    .update(canonicalCwd(cwd))
    .digest('hex')
    .slice(0, 12);

  const rootDir = join(baseTmp, rootName);
  return {
    outDir: join(rootDir, cwdHash),
    isManagedTemp: true,
    rootDir,
  };
}

export function normalizeOutConfig(outDirOrConfig) {
  if (!outDirOrConfig) return resolveOutDirConfig();
  if (typeof outDirOrConfig === 'string') {
    return {
      outDir: resolve(outDirOrConfig),
      isManagedTemp: false,
      rootDir: null,
    };
  }
  return {
    outDir: resolve(outDirOrConfig.outDir),
    isManagedTemp: Boolean(outDirOrConfig.isManagedTemp),
    rootDir: outDirOrConfig.rootDir ? resolve(outDirOrConfig.rootDir) : null,
  };
}

export function assertOwnedPrivateDir(dirPath) {
  const st = lstatSync(dirPath);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new SpillSecurityError(`Refusing to use non-directory or symlink spill path: ${dirPath}`);
  }
  if (process.platform !== 'win32' && typeof process.getuid === 'function') {
    const uid = process.getuid();
    if (st.uid !== uid) {
      throw new SpillSecurityError(`Refusing to use spill directory owned by uid ${st.uid} (expected ${uid}): ${dirPath}`);
    }
    if ((st.mode & 0o077) !== 0) {
      chmodSync(dirPath, 0o700);
    }
  }
}

function ensureOwnedPrivateDir(dirPath) {
  let exists = false;
  try {
    lstatSync(dirPath);
    exists = true;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (!exists) {
    try {
      mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
    }
  }
  assertOwnedPrivateDir(dirPath);
}

export function ensureOutDir(outDirOrConfig) {
  const config = normalizeOutConfig(outDirOrConfig);
  if (config.isManagedTemp) {
    ensureOwnedPrivateDir(config.rootDir);
    ensureOwnedPrivateDir(config.outDir);
  } else {
    mkdirSync(config.outDir, { recursive: true, mode: 0o700 });
  }
  return realpath(config.outDir);
}

export function isInsideDir(baseReal, candidateReal) {
  const rel = relative(baseReal, candidateReal);
  return rel !== ''
    && rel !== '.'
    && rel !== '..'
    && !rel.startsWith(`..${sep}`)
    && !isAbsolute(rel);
}

function isFailedSpillHeader(filePath) {
  let fd;
  try {
    fd = openSync(filePath, 'r');
    if (!fstatSync(fd).isFile()) return true;
    const buf = Buffer.allocUnsafe(1024);
    const bytes = readSync(fd, buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytes).toString('utf8');
    return /"ok"\s*:\s*false\b/.test(head);
  } catch {
    return true;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

export function resolveSpillTarget(outDirOrConfig, nameOrPath) {
  const config = normalizeOutConfig(outDirOrConfig);

  if (!existsSync(config.outDir)) {
    throw new Error(
      `no spill files found in output directory ${config.outDir} (outputs only spill when truncated or with --always-spill)`,
    );
  }

  if (config.isManagedTemp) {
    assertOwnedPrivateDir(config.rootDir);
    assertOwnedPrivateDir(config.outDir);
  }

  let baseReal;
  try {
    baseReal = realpath(config.outDir);
  } catch (err) {
    if ((err?.code === 'ENOENT' || err?.code === 'ENOTDIR') && !nameOrPath) {
      throw new Error(
        `no spill files found in output directory ${config.outDir} (outputs only spill when truncated or with --always-spill)`,
      );
    }
    throw err;
  }

  if (!nameOrPath) {
    let entries;
    try {
      entries = readdirSync(baseReal);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw new Error(
          `no spill files found in output directory ${config.outDir} (outputs only spill when truncated or with --always-spill)`,
        );
      }
      throw err;
    }
    const files = [];
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      try {
        const real = realpath(resolve(baseReal, entry));
        if (!isInsideDir(baseReal, real)) continue;
        const st = lstatSync(real);
        if (!st.isFile()) continue;
        files.push({ name: entry, path: real, mtime: st.mtimeMs });
      } catch {
        continue;
      }
    }
    files.sort((a, b) => (b.mtime - a.mtime) || (b.name > a.name ? 1 : b.name < a.name ? -1 : 0));
    if (files.length === 0) {
      throw new Error(
        `no spill files found in output directory ${config.outDir} (outputs only spill when truncated or with --always-spill)`,
      );
    }
    for (const file of files) {
      if (!isFailedSpillHeader(file.path)) return file.path;
    }
    return files[0].path;
  }

  const baseLexical = resolve(config.outDir);
  const lexical = isAbsolute(String(nameOrPath))
    ? resolve(String(nameOrPath))
    : resolve(baseLexical, String(nameOrPath));
  if (!isInsideDir(baseLexical, lexical) && !isInsideDir(baseReal, lexical)) {
    throw new Error('spill.read path must stay inside CODEMODE_OUT_DIR');
  }
  const real = realpath(lexical);
  if (!isInsideDir(baseReal, real)) {
    throw new Error('spill.read path must stay inside CODEMODE_OUT_DIR');
  }
  if (!lstatSync(real).isFile()) {
    throw new Error('spill.read target must be a regular file');
  }
  return real;
}
