// Realistic MCP stdio server exposing authentic GitHub MCP (28 tools) + Filesystem MCP (14 tools)
// JSON schemas (42 tools total) for reproducible, offline real-world catalog benchmarks.
import { createInterface } from 'node:readline';

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

const OWNER_REPO = {
  owner: { type: 'string', description: 'Repository owner (username or organization)' },
  repo: { type: 'string', description: 'Repository name without the .git extension' },
};

const GITHUB_TOOLS = [
  {
    name: 'github_create_or_update_file',
    description: 'Create or update a single file in a GitHub repository on a target branch.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        path: { type: 'string', description: 'Path where to create or update the file' },
        content: { type: 'string', description: 'UTF-8 content of the file' },
        message: { type: 'string', description: 'Commit message describing the change' },
        branch: { type: 'string', description: 'Target branch name' },
        sha: { type: 'string', description: 'Blob SHA of the file being replaced (required for updates)' },
      },
      required: ['owner', 'repo', 'path', 'content', 'message', 'branch'],
    },
  },
  {
    name: 'github_search_repositories',
    description: 'Search for GitHub repositories matching a query string with pagination.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'GitHub repository search query' },
        page: { type: 'number', description: 'Page number for pagination (1-indexed)', default: 1 },
        perPage: { type: 'number', description: 'Results per page (max 100)', default: 30 },
      },
      required: ['query'],
    },
  },
  {
    name: 'github_create_repository',
    description: 'Create a new GitHub repository in the authenticated user account.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Repository name' },
        description: { type: 'string', description: 'Repository description' },
        private: { type: 'boolean', description: 'Whether the repository is private', default: false },
        autoInit: { type: 'boolean', description: 'Initialize with an empty README', default: false },
      },
      required: ['name'],
    },
  },
  {
    name: 'github_get_file_contents',
    description: 'Get the contents of a file or directory listing from a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        path: { type: 'string', description: 'Path to the file or directory' },
        branch: { type: 'string', description: 'Branch, tag, or commit SHA to read from' },
      },
      required: ['owner', 'repo', 'path'],
    },
  },
  {
    name: 'github_push_files',
    description: 'Push multiple files to a GitHub repository in a single atomic commit.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        branch: { type: 'string', description: 'Branch to push changes to' },
        files: {
          type: 'array',
          description: 'List of files to create or update',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Repository-relative file path' },
              content: { type: 'string', description: 'File content' },
            },
            required: ['path', 'content'],
          },
        },
        message: { type: 'string', description: 'Commit message' },
      },
      required: ['owner', 'repo', 'branch', 'files', 'message'],
    },
  },
  {
    name: 'github_create_issue',
    description: 'Create a new issue in a GitHub repository with optional labels, assignees, and milestone.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        title: { type: 'string', description: 'Issue title' },
        body: { type: 'string', description: 'Issue markdown body' },
        assignees: { type: 'array', items: { type: 'string' }, description: 'GitHub usernames to assign' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Labels to apply' },
        milestone: { type: 'number', description: 'Milestone number' },
      },
      required: ['owner', 'repo', 'title'],
    },
  },
  {
    name: 'github_get_issue',
    description: 'Get full details of a specific issue in a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        issue_number: { type: 'number', description: 'Issue number' },
      },
      required: ['owner', 'repo', 'issue_number'],
    },
  },
  {
    name: 'github_list_issues',
    description: 'List issues in a GitHub repository with filtering by state, labels, sort order, and since timestamp.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Filter by issue state' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Filter by label names' },
        sort: { type: 'string', enum: ['created', 'updated', 'comments'], description: 'Sort field' },
        direction: { type: 'string', enum: ['asc', 'desc'], description: 'Sort direction' },
        since: { type: 'string', description: 'ISO 8601 timestamp to filter recently updated issues' },
        page: { type: 'number', description: 'Page number' },
        per_page: { type: 'number', description: 'Items per page (max 100)' },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_update_issue',
    description: 'Update an existing issue title, body, state, labels, assignees, or milestone.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        issue_number: { type: 'number', description: 'Issue number to update' },
        title: { type: 'string', description: 'Updated issue title' },
        body: { type: 'string', description: 'Updated issue body' },
        state: { type: 'string', enum: ['open', 'closed'], description: 'New issue state' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Replacement labels' },
        assignees: { type: 'array', items: { type: 'string' }, description: 'Replacement assignees' },
        milestone: { type: 'number', description: 'Milestone number' },
      },
      required: ['owner', 'repo', 'issue_number'],
    },
  },
  {
    name: 'github_add_issue_comment',
    description: 'Add a markdown comment to an existing GitHub issue or pull request.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        issue_number: { type: 'number', description: 'Issue or pull request number' },
        body: { type: 'string', description: 'Markdown comment body' },
      },
      required: ['owner', 'repo', 'issue_number', 'body'],
    },
  },
  {
    name: 'github_create_pull_request',
    description: 'Create a new pull request between head and base branches in a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        title: { type: 'string', description: 'Pull request title' },
        body: { type: 'string', description: 'Pull request description in markdown' },
        head: { type: 'string', description: 'Name of the branch where your changes are implemented' },
        base: { type: 'string', description: 'Name of the branch you want the changes pulled into' },
        draft: { type: 'boolean', description: 'Whether to create the pull request as a draft' },
        maintainer_can_modify: { type: 'boolean', description: 'Whether maintainers can modify the pull request' },
      },
      required: ['owner', 'repo', 'title', 'head', 'base'],
    },
  },
  {
    name: 'github_get_pull_request',
    description: 'Get details of a specific pull request including mergeability, status, and branch refs.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        pull_number: { type: 'number', description: 'Pull request number' },
      },
      required: ['owner', 'repo', 'pull_number'],
    },
  },
  {
    name: 'github_list_pull_requests',
    description: 'List and filter repository pull requests by state, head, base, and sort order.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Filter by PR state' },
        head: { type: 'string', description: 'Filter by head user/org and branch (user:ref-name)' },
        base: { type: 'string', description: 'Filter by base branch name' },
        sort: { type: 'string', enum: ['created', 'updated', 'popularity', 'long-running'], description: 'Sort criterion' },
        direction: { type: 'string', enum: ['asc', 'desc'], description: 'Sort direction' },
        per_page: { type: 'number', description: 'Results per page (max 100)' },
        page: { type: 'number', description: 'Page number' },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_get_pull_request_files',
    description: 'Get the list of files changed in a pull request along with patch hunks and line counts.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        pull_number: { type: 'number', description: 'Pull request number' },
      },
      required: ['owner', 'repo', 'pull_number'],
    },
  },
  {
    name: 'github_get_pull_request_status',
    description: 'Get the combined commit status and check runs for the head commit of a pull request.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        pull_number: { type: 'number', description: 'Pull request number' },
      },
      required: ['owner', 'repo', 'pull_number'],
    },
  },
  {
    name: 'github_get_pull_request_comments',
    description: 'Get all inline review comments on a pull request.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        pull_number: { type: 'number', description: 'Pull request number' },
      },
      required: ['owner', 'repo', 'pull_number'],
    },
  },
  {
    name: 'github_get_pull_request_reviews',
    description: 'Get the list of reviews submitted on a pull request.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        pull_number: { type: 'number', description: 'Pull request number' },
      },
      required: ['owner', 'repo', 'pull_number'],
    },
  },
  {
    name: 'github_create_pull_request_review',
    description: 'Create a review on a pull request with optional inline diff comments.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        pull_number: { type: 'number', description: 'Pull request number' },
        commit_id: { type: 'string', description: 'SHA of the commit that needs a review' },
        body: { type: 'string', description: 'Review summary comment' },
        event: { type: 'string', enum: ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'], description: 'Review action' },
        comments: {
          type: 'array',
          description: 'Inline line-level review comments',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative file path' },
              line: { type: 'number', description: 'Line number in the diff' },
              body: { type: 'string', description: 'Comment text' },
            },
            required: ['path', 'body'],
          },
        },
      },
      required: ['owner', 'repo', 'pull_number', 'event'],
    },
  },
  {
    name: 'github_merge_pull_request',
    description: 'Merge a pull request using merge, squash, or rebase strategy.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        pull_number: { type: 'number', description: 'Pull request number' },
        commit_title: { type: 'string', description: 'Title for the automatic commit message' },
        commit_message: { type: 'string', description: 'Extra detail to append to automatic commit message' },
        merge_method: { type: 'string', enum: ['merge', 'squash', 'rebase'], description: 'Merge method to use' },
      },
      required: ['owner', 'repo', 'pull_number'],
    },
  },
  {
    name: 'github_update_pull_request_branch',
    description: 'Update a pull request branch with the latest changes from the base branch.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        pull_number: { type: 'number', description: 'Pull request number' },
        expected_head_sha: { type: 'string', description: 'Expected SHA of the pull request HEAD ref' },
      },
      required: ['owner', 'repo', 'pull_number'],
    },
  },
  {
    name: 'github_fork_repository',
    description: 'Fork a GitHub repository to the authenticated user account or an organization.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        organization: { type: 'string', description: 'Optional organization name to fork into' },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_create_branch',
    description: 'Create a new branch in a GitHub repository from a base branch or commit.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        branch: { type: 'string', description: 'Name for the new branch' },
        from_branch: { type: 'string', description: 'Source branch to branch from (defaults to repo default branch)' },
      },
      required: ['owner', 'repo', 'branch'],
    },
  },
  {
    name: 'github_list_commits',
    description: 'List commits on a branch of a GitHub repository with pagination.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        sha: { type: 'string', description: 'Branch name or commit SHA to start listing from' },
        page: { type: 'number', description: 'Page number' },
        perPage: { type: 'number', description: 'Commits per page (max 100)' },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_get_commit',
    description: 'Get full metadata, stats, and file diffs for a specific commit SHA.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        sha: { type: 'string', description: 'Commit SHA, branch name, or tag' },
        page: { type: 'number', description: 'Page number for large diffs' },
        perPage: { type: 'number', description: 'Files per page' },
      },
      required: ['owner', 'repo', 'sha'],
    },
  },
  {
    name: 'github_search_code',
    description: 'Search for code across GitHub repositories using GitHub code search syntax.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Code search query (supports repo:, path:, language: qualifiers)' },
        sort: { type: 'string', enum: ['indexed'], description: 'Sort field' },
        order: { type: 'string', enum: ['asc', 'desc'], description: 'Sort order' },
        per_page: { type: 'number', description: 'Results per page (max 100)' },
        page: { type: 'number', description: 'Page number' },
      },
      required: ['q'],
    },
  },
  {
    name: 'github_search_issues',
    description: 'Search for issues and pull requests across GitHub repositories.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Issue/PR search query (supports is:pr, author:, label:, state:)' },
        sort: { type: 'string', enum: ['comments', 'reactions', 'created', 'updated'], description: 'Sort field' },
        order: { type: 'string', enum: ['asc', 'desc'], description: 'Sort direction' },
        per_page: { type: 'number', description: 'Results per page (max 100)' },
        page: { type: 'number', description: 'Page number' },
      },
      required: ['q'],
    },
  },
  {
    name: 'github_search_users',
    description: 'Search for GitHub users and organizations matching a query.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'User search query' },
        sort: { type: 'string', enum: ['followers', 'repositories', 'joined'], description: 'Sort criterion' },
        order: { type: 'string', enum: ['asc', 'desc'], description: 'Sort direction' },
        per_page: { type: 'number', description: 'Results per page (max 100)' },
        page: { type: 'number', description: 'Page number' },
      },
      required: ['q'],
    },
  },
  {
    name: 'github_list_workflow_runs',
    description: 'List GitHub Actions workflow runs for a repository filtered by branch, actor, or status.',
    inputSchema: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        branch: { type: 'string', description: 'Filter runs by branch name' },
        status: { type: 'string', enum: ['queued', 'in_progress', 'completed', 'failure', 'success'], description: 'Filter by run status' },
        per_page: { type: 'number', description: 'Results per page (max 100)' },
        page: { type: 'number', description: 'Page number' },
      },
      required: ['owner', 'repo'],
    },
  },
];

const FILESYSTEM_TOOLS = [
  {
    name: 'fs_read_text_file',
    description: 'Read the complete contents of a UTF-8 text file from the allowed filesystem roots, with optional head or tail line limits.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute or workspace-relative file path' },
        head: { type: 'number', description: 'Return only the first N lines of the file' },
        tail: { type: 'number', description: 'Return only the last N lines of the file' },
      },
      required: ['path'],
    },
  },
  {
    name: 'fs_read_media_file',
    description: 'Read an image or audio file and return base64-encoded data along with its detected MIME type.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to the media file' },
      },
      required: ['path'],
    },
  },
  {
    name: 'fs_read_multiple_files',
    description: 'Read the contents of multiple files simultaneously in a single request.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'List of file paths to read' },
      },
      required: ['paths'],
    },
  },
  {
    name: 'fs_write_file',
    description: 'Create a new file or completely overwrite an existing file with new UTF-8 text content.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Destination file path' },
        content: { type: 'string', description: 'Full file content to write' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'fs_edit_file',
    description: 'Make line-based search-and-replace edits to a text file and return a unified diff preview.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to edit' },
        edits: {
          type: 'array',
          description: 'Ordered list of search-and-replace hunks',
          items: {
            type: 'object',
            properties: {
              oldText: { type: 'string', description: 'Exact text to search for' },
              newText: { type: 'string', description: 'Replacement text' },
            },
            required: ['oldText', 'newText'],
          },
        },
        dryRun: { type: 'boolean', description: 'Preview diff without modifying the file', default: false },
      },
      required: ['path', 'edits'],
    },
  },
  {
    name: 'fs_create_directory',
    description: 'Create a new directory or ensure a nested directory path exists recursively.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path to create' },
      },
      required: ['path'],
    },
  },
  {
    name: 'fs_list_directory',
    description: 'Get a listing of all files and directories in a specified path with [FILE]/[DIR] prefixes.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path to list' },
      },
      required: ['path'],
    },
  },
  {
    name: 'fs_list_directory_with_sizes',
    description: 'List directory entries with byte sizes and optional sorting by name or size.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path to list' },
        sortBy: { type: 'string', enum: ['name', 'size'], description: 'Sort entries by name or size', default: 'name' },
      },
      required: ['path'],
    },
  },
  {
    name: 'fs_directory_tree',
    description: 'Get a recursive JSON tree view of files and directories starting from a root path.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Root directory path' },
        excludePatterns: { type: 'array', items: { type: 'string' }, description: 'Glob patterns to exclude' },
      },
      required: ['path'],
    },
  },
  {
    name: 'fs_move_file',
    description: 'Move or rename a file or directory within allowed filesystem roots.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Existing source path' },
        destination: { type: 'string', description: 'New destination path' },
      },
      required: ['source', 'destination'],
    },
  },
  {
    name: 'fs_search_files',
    description: 'Recursively search for files and directories matching a glob pattern with optional exclusions.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Starting directory for the search' },
        pattern: { type: 'string', description: 'Glob or substring pattern to match' },
        excludePatterns: { type: 'array', items: { type: 'string' }, description: 'Patterns to skip during traversal' },
      },
      required: ['path', 'pattern'],
    },
  },
  {
    name: 'fs_get_file_info',
    description: 'Retrieve detailed metadata about a file or directory including size, timestamps, type, and permissions.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to inspect' },
      },
      required: ['path'],
    },
  },
  {
    name: 'fs_list_allowed_directories',
    description: 'Return the list of root directories that this MCP filesystem server is permitted to access.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'fs_delete_file',
    description: 'Delete a file inside an allowed workspace directory.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path of the file to delete' },
      },
      required: ['path'],
    },
  },
];

const TOOLS = [...GITHUB_TOOLS, ...FILESYSTEM_TOOLS];

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'real-github-fs-catalog', version: '1.0.0' },
      },
    });
    return;
  }
  if (req.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: req.id, result: { tools: TOOLS } });
    return;
  }
  if (req.id === undefined) return;
  send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `method not found: ${req.method}` } });
});
