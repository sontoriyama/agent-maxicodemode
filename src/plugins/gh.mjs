// Optional GitHub CLI (gh) read-only plugin.
import {
  assertFields,
  assertPositiveInt,
  assertRepo,
  execJson,
  SAFE_TOKEN_RE,
  ToolCallError,
} from '../core.mjs';

const ALLOWED_PR_STATES = new Set(['open', 'closed', 'merged', 'all']);

export const PR_FIELDS = [
  'number', 'state', 'isDraft', 'reviewDecision', 'mergeable', 'mergeStateStatus',
  'createdAt', 'updatedAt', 'labels', 'reviews', 'comments',
  'statusCheckRollup', 'reviewRequests',
];

export const ISSUE_FIELDS = ['number', 'state', 'labels', 'createdAt', 'updatedAt', 'comments'];

export const gh = {
  async prStatus({ repo, number, fields = PR_FIELDS } = {}, opts) {
    const signal = opts?.signal;
    const validRepo = assertRepo('gh.prStatus', repo);
    const validNumber = assertPositiveInt('gh.prStatus', 'number', number);
    const validFields = assertFields('gh.prStatus', fields);
    return execJson('gh.prStatus', 'gh', [
      'pr', 'view', String(validNumber), '-R', validRepo, '--json', validFields.join(','),
    ], { signal });
  },

  async issueStatus({ repo, number, fields = ISSUE_FIELDS } = {}, opts) {
    const signal = opts?.signal;
    const validRepo = assertRepo('gh.issueStatus', repo);
    const validNumber = assertPositiveInt('gh.issueStatus', 'number', number);
    const validFields = assertFields('gh.issueStatus', fields);
    return execJson('gh.issueStatus', 'gh', [
      'issue', 'view', String(validNumber), '-R', validRepo, '--json', validFields.join(','),
    ], { signal });
  },

  async searchPRs({ author, state = 'open', limit = 50 } = {}, opts) {
    const signal = opts?.signal;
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
    return execJson('gh.searchPRs', 'gh', args, { signal });
  },
};

export const ghCatalog = [
  {
    name: 'gh.prStatus',
    source: 'plugin:gh',
    description: 'Fetch GitHub PR status, reviews, comments, and CI rollup via gh CLI',
    params: { repo: 'owner/name (required)', number: 'positive int (required)', fields: 'string[] (optional)' },
    parse: 'json',
  },
  {
    name: 'gh.issueStatus',
    source: 'plugin:gh',
    description: 'Fetch GitHub issue status, labels, and comments via gh CLI',
    params: { repo: 'owner/name (required)', number: 'positive int (required)', fields: 'string[] (optional)' },
    parse: 'json',
  },
  {
    name: 'gh.searchPRs',
    source: 'plugin:gh',
    description: 'Search GitHub PRs by author and state via gh CLI',
    params: { author: '@me or username (required)', state: 'open|closed|merged|all', limit: 'positive int' },
    parse: 'json',
  },
];
