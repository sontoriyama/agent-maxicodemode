// Typed bindings for local code-mode programs. Read-only by convention.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_TOKEN_RE = /^(?!-)[A-Za-z0-9_.-]+$/;
const ALLOWED_PR_STATES = new Set(['open', 'closed', 'merged', 'all']);

export class ToolCallError extends Error {
  constructor(toolName, message) {
    super(message);
    this.name = 'ToolCallError';
    this.toolName = toolName;
  }
}

function assertPositiveInt(toolName, field, value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new ToolCallError(toolName, `${field} must be a positive integer`);
  }
  return n;
}

function assertRepo(toolName, repo) {
  if (typeof repo !== 'string' || !REPO_RE.test(repo) || repo.startsWith('-')) {
    throw new ToolCallError(toolName, 'repo must be a valid owner/name string');
  }
  return repo;
}

function assertFields(toolName, fields) {
  if (!Array.isArray(fields) || fields.length === 0 || !fields.every((f) => typeof f === 'string' && SAFE_TOKEN_RE.test(f))) {
    throw new ToolCallError(toolName, 'fields must be a non-empty array of field names');
  }
  return fields;
}

function extractErrorDetail(err, cmd) {
  const candidates = [err?.stderr, err?.stdout, err?.message];
  let detail = '';
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      detail = c.trim().split(/\r?\n/).pop() || '';
      if (detail) break;
    }
  }
  const meta = [];
  if (err?.killed && err?.signal) meta.push(`killed:${err.signal}`);
  if (err?.code !== undefined && err?.code !== null) meta.push(`code:${err.code}`);
  const suffix = meta.length > 0 ? ` (${meta.join(', ')})` : '';
  return (detail || `${cmd} failed`) + suffix;
}

export async function execTool(toolName, cmd, args, { timeout = 180000 } = {}) {
  try {
    const { stdout } = await execFileAsync(cmd, args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout,
      windowsHide: true,
    });
    return stdout;
  } catch (e) {
    throw new ToolCallError(toolName, extractErrorDetail(e, cmd));
  }
}

export async function execJson(toolName, cmd, args, opts) {
  const out = await execTool(toolName, cmd, args, opts);
  try {
    return JSON.parse(out);
  } catch {
    throw new ToolCallError(toolName, `invalid JSON from ${cmd}`);
  }
}

export const PR_FIELDS = [
  'number', 'state', 'isDraft', 'reviewDecision', 'mergeable', 'mergeStateStatus',
  'createdAt', 'updatedAt', 'labels', 'reviews', 'comments',
  'statusCheckRollup', 'reviewRequests',
];

export const ISSUE_FIELDS = ['number', 'state', 'labels', 'createdAt', 'updatedAt', 'comments'];

export const gh = {
  async prStatus({ repo, number, fields = PR_FIELDS } = {}) {
    const validRepo = assertRepo('gh.prStatus', repo);
    const validNumber = assertPositiveInt('gh.prStatus', 'number', number);
    const validFields = assertFields('gh.prStatus', fields);
    return execJson('gh.prStatus', 'gh', [
      'pr', 'view', String(validNumber), '-R', validRepo, '--json', validFields.join(','),
    ]);
  },

  async issueStatus({ repo, number, fields = ISSUE_FIELDS } = {}) {
    const validRepo = assertRepo('gh.issueStatus', repo);
    const validNumber = assertPositiveInt('gh.issueStatus', 'number', number);
    const validFields = assertFields('gh.issueStatus', fields);
    return execJson('gh.issueStatus', 'gh', [
      'issue', 'view', String(validNumber), '-R', validRepo, '--json', validFields.join(','),
    ]);
  },

  async searchPRs({ author, state = 'open', limit = 50 } = {}) {
    if (typeof author !== 'string' || (author !== '@me' && !SAFE_TOKEN_RE.test(author))) {
      throw new ToolCallError('gh.searchPRs', 'author must be @me or a valid non-flag username');
    }
    if (!ALLOWED_PR_STATES.has(state)) {
      throw new ToolCallError('gh.searchPRs', 'state must be one of: open, closed, merged, all');
    }
    const validLimit = assertPositiveInt('gh.searchPRs', 'limit', limit);
    const args = [
      'search', 'prs', '--author', author, '--limit', String(validLimit),
      '--json', 'repository,number,title,state,closedAt,url',
    ];
    if (state === 'merged') args.push('--merged');
    else if (state !== 'all') args.push('--state', state);
    return execJson('gh.searchPRs', 'gh', args);
  },
};

export const engram = {
  // Optional third-party CLI binding (read-only). Keep writes on MCP mem_save.
  async search({ query, project, limit = 10, all = false } = {}) {
    if (typeof query !== 'string' || query.trim().length === 0) {
      throw new ToolCallError('engram.search', 'query must be a non-empty string');
    }
    const validLimit = assertPositiveInt('engram.search', 'limit', limit);
    const args = ['search', '--limit', String(validLimit)];
    if (all) args.push('--all');
    else if (project !== undefined && project !== null && project !== '') {
      if (typeof project !== 'string' || project.startsWith('-')) {
        throw new ToolCallError('engram.search', 'project must be a non-flag string');
      }
      args.push('--project', project);
    }
    args.push('--', query);
    return (await execTool('engram.search', 'engram', args)).trim();
  },
};

export const tools = { gh, engram };
