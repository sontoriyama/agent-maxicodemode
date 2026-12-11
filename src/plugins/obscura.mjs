// Optional Obscura CLI read-only web fetch/scrape plugin.
// Note: obscura blocks loopback/private-network URLs unless allowPrivateNetwork: true.
import {
  assertHttpUrl,
  assertPositiveInt,
  execTool,
  ToolCallError,
} from '../core.mjs';

const ALLOWED_OBSCURA_DUMPS = new Set([
  'markdown',
  'text',
  'html',
  'links',
  'original',
  'assets',
  'cookies',
]);

const ALLOWED_SCRAPE_FORMATS = new Set(['json', 'text', 'markdown']);

export const obscura = {
  /** Fetch a web page via the obscura CLI (default dump: markdown). */
  async fetch({
    url,
    dump = 'markdown',
    wait,
    stealth = false,
    selector,
    timeout,
    allowPrivateNetwork = false,
  } = {}, opts) {
    const signal = opts?.signal;
    const validUrl = assertHttpUrl('obscura.fetch', url);
    if (typeof dump !== 'string' || !ALLOWED_OBSCURA_DUMPS.has(dump)) {
      throw new ToolCallError('obscura.fetch', `dump must be one of: ${[...ALLOWED_OBSCURA_DUMPS].join(', ')}`);
    }
    const args = ['fetch', '--dump', dump];
    if (wait !== undefined && wait !== null) {
      const waitNum = Number(wait);
      if (!Number.isFinite(waitNum) || waitNum < 0) {
        throw new ToolCallError('obscura.fetch', 'wait must be a non-negative number (seconds)');
      }
      args.push('--wait', String(waitNum));
    }
    if (stealth) args.push('--stealth');
    if (selector !== undefined && selector !== null) {
      if (typeof selector !== 'string' || selector.trim().length === 0 || selector.startsWith('-')) {
        throw new ToolCallError('obscura.fetch', 'selector must be a non-empty, non-flag string');
      }
      args.push('--selector', selector);
    }
    if (timeout !== undefined && timeout !== null) {
      const validTimeout = assertPositiveInt('obscura.fetch', 'timeout', timeout);
      args.push('--timeout', String(validTimeout));
    }
    if (allowPrivateNetwork) args.push('--allow-private-network');
    args.push('--', validUrl);
    return execTool('obscura.fetch', 'obscura', args, { signal });
  },

  /** Scrape multiple URLs concurrently via the obscura CLI. */
  async scrape({
    urls,
    format = 'json',
    concurrency,
    stealth = false,
    timeout,
    allowPrivateNetwork = false,
  } = {}, opts) {
    const signal = opts?.signal;
    if (!Array.isArray(urls) || urls.length === 0) {
      throw new ToolCallError('obscura.scrape', 'urls must be a non-empty array of http(s) URLs');
    }
    const validUrls = urls.map((u) => assertHttpUrl('obscura.scrape', u));
    if (typeof format !== 'string' || !ALLOWED_SCRAPE_FORMATS.has(format)) {
      throw new ToolCallError('obscura.scrape', `format must be one of: ${[...ALLOWED_SCRAPE_FORMATS].join(', ')}`);
    }
    const args = ['scrape', '--format', format];
    if (concurrency !== undefined && concurrency !== null) {
      const validConcurrency = assertPositiveInt('obscura.scrape', 'concurrency', concurrency);
      args.push('--concurrency', String(validConcurrency));
    }
    if (stealth) args.push('--stealth');
    if (timeout !== undefined && timeout !== null) {
      const validTimeout = assertPositiveInt('obscura.scrape', 'timeout', timeout);
      args.push('--timeout', String(validTimeout));
    }
    if (allowPrivateNetwork) args.push('--allow-private-network');
    args.push('--', ...validUrls);
    return execTool('obscura.scrape', 'obscura', args, { signal });
  },
};

export const obscuraCatalog = [
  {
    name: 'obscura.fetch',
    source: 'plugin:obscura',
    description: 'Fetch a URL via obscura CLI (blocks loopback unless allowPrivateNetwork: true)',
    params: {
      url: 'http(s) URL (required)',
      dump: 'markdown|text|html|links|original|assets|cookies',
      wait: 'non-negative seconds (optional)',
      stealth: 'boolean',
      selector: 'CSS selector (optional)',
      timeout: 'positive seconds (optional)',
      allowPrivateNetwork: 'boolean',
    },
    parse: 'text',
  },
  {
    name: 'obscura.scrape',
    source: 'plugin:obscura',
    description: 'Scrape multiple URLs via obscura CLI (blocks loopback unless allowPrivateNetwork: true)',
    params: {
      urls: 'http(s) URL[] (required)',
      format: 'json|text|markdown',
      concurrency: 'positive int (optional)',
      stealth: 'boolean',
      timeout: 'positive seconds (optional)',
      allowPrivateNetwork: 'boolean',
    },
    parse: 'text',
  },
];
