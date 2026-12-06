// Tool registry and public exports for agent-maxicodemode.
// Built-in plugins (gh, engram) are decoupled into src/plugins/ and can be
// selectively enabled or replaced via declarative CLI manifests.
import {
  assertFields,
  assertPositiveInt,
  assertRepo,
  execJson,
  execTool,
  mapBounded,
  REPO_RE,
  SAFE_TOKEN_RE,
  ToolCallError,
} from './core.mjs';
import { createManifestTools, loadManifest } from './manifest.mjs';
import { engram, engramCatalog } from './plugins/engram.mjs';
import { gh, ghCatalog, ISSUE_FIELDS, PR_FIELDS } from './plugins/gh.mjs';

const BUILTIN_PLUGINS = {
  gh: { namespace: 'gh', api: gh, catalog: ghCatalog },
  engram: { namespace: 'engram', api: engram, catalog: engramCatalog },
};

function setNested(root, dottedName, fn) {
  const parts = dottedName.split('.');
  let cursor = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (!Object.prototype.hasOwnProperty.call(cursor, seg) || typeof cursor[seg] !== 'object' || cursor[seg] === null) {
      cursor[seg] = {};
    }
    cursor = cursor[seg];
  }
  cursor[parts.at(-1)] = fn;
}

export function createRegistry({ plugins = ['gh', 'engram'], manifestPath, manifest } = {}) {
  const registry = {};
  const flat = new Map();
  const catalog = [];

  for (const name of plugins) {
    const key = String(name).trim();
    if (!key || key === 'none') continue;
    const plugin = BUILTIN_PLUGINS[key];
    if (!plugin) {
      throw new Error(`unknown plugin: ${key} (available: ${Object.keys(BUILTIN_PLUGINS).join(', ')})`);
    }
    registry[plugin.namespace] = plugin.api;
    for (const [fnName, fn] of Object.entries(plugin.api)) {
      flat.set(`${plugin.namespace}.${fnName}`, fn);
    }
    catalog.push(...plugin.catalog);
  }

  const loadedManifest = manifest
    ? createManifestTools(manifest, 'manifest:inline')
    : manifestPath
      ? loadManifest(manifestPath)
      : null;

  if (loadedManifest) {
    for (const [dottedName, fn] of loadedManifest.flat.entries()) {
      setNested(registry, dottedName, fn);
      flat.set(dottedName, fn);
    }
    catalog.push(...loadedManifest.catalog);
  }

  registry.describe = (filter) => {
    if (!filter) return catalog.map((item) => ({ ...item }));
    const needle = String(filter).toLowerCase();
    return catalog
      .filter((item) =>
        item.name.toLowerCase().includes(needle)
        || item.description.toLowerCase().includes(needle)
        || item.source.toLowerCase().includes(needle),
      )
      .map((item) => ({ ...item }));
  };

  registry.call = async (toolName, input = {}) => {
    const fn = flat.get(toolName);
    if (!fn) {
      throw new ToolCallError(String(toolName), `unknown tool: ${toolName}`);
    }
    return fn(input);
  };

  return registry;
}

export const tools = createRegistry();

export {
  assertFields,
  assertPositiveInt,
  assertRepo,
  createManifestTools,
  engram,
  execJson,
  execTool,
  gh,
  ISSUE_FIELDS,
  loadManifest,
  mapBounded,
  PR_FIELDS,
  REPO_RE,
  SAFE_TOKEN_RE,
  ToolCallError,
};
