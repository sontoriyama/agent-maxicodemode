// Example program: batch PR status with bounded concurrency (default: 4 in flight).
// Usage:
//   agent-maxicodemode examples/pr-status.program.mjs '{"targets":[{"repo":"owner/repo","number":123}]}'

function summarizeChecks(rollup) {
  if (!Array.isArray(rollup) || rollup.length === 0) return 'none';
  const counts = {};
  for (const c of rollup) {
    const k = c.__typename === 'CheckRun'
      ? (c.status === 'COMPLETED' ? (c.conclusion || 'unknown') : c.status)
      : (c.state || 'unknown');
    counts[k] = (counts[k] || 0) + 1;
  }
  return Object.entries(counts).map(([k, v]) => `${k}:${v}`).join(' ');
}

async function mapBounded(items, concurrency, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

export async function run({ tools, args }) {
  const targets = Array.isArray(args?.targets) ? args.targets : [];
  const concurrency = Number.isInteger(args?.concurrency) && args.concurrency > 0 ? args.concurrency : 4;

  if (targets.length === 0) {
    return {
      when: new Date().toISOString(),
      results: [],
      note: 'Pass {"targets":[{"repo":"owner/repo","number":123}]} as jsonArgs',
    };
  }

  const results = await mapBounded(targets, concurrency, async (target) => {
    try {
      const d = await tools.gh.prStatus(target);
      return {
        repo: target.repo,
        number: d.number ?? target.number,
        state: d.state,
        draft: d.isDraft,
        review: d.reviewDecision ?? null,
        mergeable: d.mergeable ?? null,
        mergeState: d.mergeStateStatus ?? null,
        checks: summarizeChecks(d.statusCheckRollup),
        comments: d.comments?.length ?? 0,
        reviews: d.reviews?.length ?? 0,
      };
    } catch (e) {
      return { repo: target.repo, number: target.number, error: e.message };
    }
  });

  return { when: new Date().toISOString(), results };
}
