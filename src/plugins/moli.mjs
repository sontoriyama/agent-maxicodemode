// Optional Moli CLI read-only web fetch plugin.
import {
  assertHttpUrl,
  assertPositiveInt,
  execTool,
  ToolCallError,
} from '../core.mjs';

const ALLOWED_MOLI_DUMPS = new Set([
  'markdown',
  'json',
  'html',
  'semantic_tree',
  'semantic_tree_text',
]);

const ALLOWED_MOLI_WAITS = new Set([
  'domcontentloaded',
  'load',
  'networkidle',
  'domstable',
  'idle',
  'done',
]);

export const moli = {
  /** Fetch a web page via the moli CLI (default dump: markdown). */
  async fetch({ url, dump = 'markdown', wait, selector, timeoutMs, fail = false } = {}, opts) {
    const signal = opts?.signal;
    const validUrl = assertHttpUrl('moli.fetch', url);
    if (typeof dump !== 'string' || !ALLOWED_MOLI_DUMPS.has(dump)) {
      throw new ToolCallError('moli.fetch', `dump must be one of: ${[...ALLOWED_MOLI_DUMPS].join(', ')}`);
    }
    const args = ['fetch', '--dump', dump];
    if (wait !== undefined && wait !== null) {
      if (typeof wait !== 'string' || !ALLOWED_MOLI_WAITS.has(wait)) {
        throw new ToolCallError('moli.fetch', `wait must be one of: ${[...ALLOWED_MOLI_WAITS].join(', ')}`);
      }
      args.push('--wait', wait);
    }
    if (selector !== undefined && selector !== null) {
      if (typeof selector !== 'string' || selector.trim().length === 0 || selector.startsWith('-')) {
        throw new ToolCallError('moli.fetch', 'selector must be a non-empty, non-flag string');
      }
      args.push('--wait-selector', selector);
    }
    if (timeoutMs !== undefined && timeoutMs !== null) {
      const validTimeout = assertPositiveInt('moli.fetch', 'timeoutMs', timeoutMs);
      args.push('--timeout-ms', String(validTimeout));
    }
    if (fail) args.push('--fail');
    args.push('--', validUrl);
    return execTool('moli.fetch', 'moli', args, { signal });
  },
};

export const moliCatalog = [
  {
    name: 'moli.fetch',
    source: 'plugin:moli',
    description: 'Fetch a URL via moli CLI (use raw.githubusercontent.com for GitHub files)',
    params: {
      url: 'http(s) URL (required)',
      dump: 'markdown|json|html|semantic_tree|semantic_tree_text',
      wait: 'domcontentloaded|load|networkidle|domstable|idle|done',
      selector: 'CSS selector (optional)',
      timeoutMs: 'positive int (optional)',
      fail: 'boolean',
    },
    parse: 'text',
  },
];
