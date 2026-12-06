// Generic declarative CLI manifest adapter with anti-flag-injection validation
// and progressive tool discovery.
import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import {
  assertPositiveInt,
  assertRepo,
  execJson,
  execTool,
  SAFE_TOKEN_RE,
  ToolCallError,
} from './core.mjs';

const TOOL_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/;
const PLACEHOLDER_RE = /\{\{([A-Za-z0-9_]+)\}\}/g;
const RESERVED_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor', 'describe', 'call']);

function validateParam(toolName, paramName, spec = {}, rawValue) {
  const value = rawValue === undefined ? spec.default : rawValue;
  if (value === undefined || value === null || value === '') {
    if (spec.required) {
      throw new ToolCallError(toolName, `missing required parameter: ${paramName}`);
    }
    return undefined;
  }

  const type = spec.type ?? 'string';
  if (type === 'int') {
    return String(assertPositiveInt(toolName, paramName, value));
  }
  if (type === 'repo') {
    return assertRepo(toolName, value);
  }
  if (type === 'safeToken') {
    if (typeof value !== 'string' || !SAFE_TOKEN_RE.test(value)) {
      throw new ToolCallError(toolName, `${paramName} must be a safe non-flag token`);
    }
    return value;
  }
  if (type === 'enum') {
    const allowed = Array.isArray(spec.values) ? spec.values : [];
    if (typeof value !== 'string' || !allowed.includes(value)) {
      throw new ToolCallError(toolName, `${paramName} must be one of: ${allowed.join(', ')}`);
    }
    return value;
  }

  // Default: string (rejects leading '-' unless spec.allowFlag === true)
  const str = String(value);
  if (str.length === 0) {
    if (spec.required) throw new ToolCallError(toolName, `${paramName} must be non-empty`);
    return undefined;
  }
  if (spec.allowFlag !== true && str.startsWith('-')) {
    throw new ToolCallError(toolName, `${paramName} must not start with '-' (flag injection blocked)`);
  }
  return str;
}

function resolveArgv(toolName, argTemplates, paramsSpec, input = {}) {
  const validated = {};
  for (const [paramName, spec] of Object.entries(paramsSpec ?? {})) {
    validated[paramName] = validateParam(toolName, paramName, spec, input?.[paramName]);
  }

  const argv = [];
  for (const template of argTemplates) {
    if (typeof template !== 'string') {
      throw new ToolCallError(toolName, 'manifest args must be strings');
    }
    // Whole-argument placeholder: omit arg if optional param is undefined
    const exactMatch = /^\{\{([A-Za-z0-9_]+)\}\}$/.exec(template);
    if (exactMatch) {
      const key = exactMatch[1];
      if (!(key in validated)) {
        validated[key] = validateParam(toolName, key, { type: 'string', required: true }, input?.[key]);
      }
      if (validated[key] !== undefined) argv.push(validated[key]);
      continue;
    }

    let missingOptional = false;
    const expanded = template.replace(PLACEHOLDER_RE, (_m, key) => {
      if (!(key in validated)) {
        validated[key] = validateParam(toolName, key, { type: 'string', required: true }, input?.[key]);
      }
      if (validated[key] === undefined) {
        missingOptional = true;
        return '';
      }
      return validated[key];
    });
    if (!missingOptional) argv.push(expanded);
  }
  return argv;
}

export function createManifestTools(manifest, sourceLabel = 'manifest') {
  if (!manifest || typeof manifest !== 'object' || !manifest.tools || typeof manifest.tools !== 'object') {
    throw new Error('manifest must be an object with a "tools" map');
  }

  const flat = new Map();
  const catalog = [];

  for (const [name, def] of Object.entries(manifest.tools)) {
    if (!TOOL_NAME_RE.test(name)) {
      throw new Error(`invalid manifest tool name: ${name}`);
    }
    const segments = name.split('.');
    if (segments.some((s) => RESERVED_SEGMENTS.has(s))) {
      throw new Error(`reserved segment in manifest tool name: ${name}`);
    }
    if (!def || typeof def.cmd !== 'string' || def.cmd.trim().length === 0) {
      throw new Error(`manifest tool "${name}" must specify a non-empty "cmd"`);
    }
    const argTemplates = Array.isArray(def.args) ? def.args : [];
    const parse = def.parse === 'json' ? 'json' : 'text';
    const timeout = Number.isInteger(def.timeout) && def.timeout > 0 ? def.timeout : 180000;
    const paramsSpec = def.params && typeof def.params === 'object' ? def.params : {};

    const fn = async (input = {}, opts) => {
      const signal = opts?.signal;
      const argv = resolveArgv(name, argTemplates, paramsSpec, input);
      if (parse === 'json') {
        return execJson(name, def.cmd, argv, { timeout, signal });
      }
      return (await execTool(name, def.cmd, argv, { timeout, signal })).trim();
    };

    flat.set(name, fn);
    catalog.push({
      name,
      source: sourceLabel,
      description: typeof def.description === 'string' ? def.description : `Run ${def.cmd}`,
      params: Object.fromEntries(
        Object.entries(paramsSpec).map(([k, spec]) => [
          k,
          `${spec.type ?? 'string'}${spec.required ? ' (required)' : spec.default !== undefined ? ` (default: ${spec.default})` : ' (optional)'}`,
        ]),
      ),
      parse,
    });
  }

  return { flat, catalog };
}

export function loadManifest(manifestPath) {
  const fullPath = resolve(manifestPath);
  const raw = readFileSync(fullPath, 'utf8');
  const parsed = JSON.parse(raw);
  return createManifestTools(parsed, `manifest:${basename(fullPath)}`);
}
