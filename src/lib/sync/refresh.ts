import { fetchRepoBatch, fetchReposResilient, GithubBudget, GithubServerError, RateLimited } from './github';
import type { RepoFacts } from './filter';

/** Each durable write advances projects.synced_at. The next run reads oldest first, so
 * even a job interrupted mid-refresh picks up the rows that have waited longest.
 * Load the ordered queue before writing to it, never page a changing sort order. */
export async function refreshMetadata(
  names: string[],
  token: string,
  budget: GithubBudget,
  deadline: number,
  save: (repos: RepoFacts[], missing: string[]) => Promise<void>,
  f: typeof fetch = fetch,
) {
  const unique = new Map<string, string>();
  for (const name of names) if (!unique.has(name.toLowerCase())) unique.set(name.toLowerCase(), name);
  const queue = [...unique.values()];
  const progress = { read: 0, failed: [] as string[], deferred: 0, stopped: '' };
  for (let offset = 0; offset < queue.length; offset += 100) {
    const part = queue.slice(offset, offset + 100);
    const result = await fetchReposResilient(part, token, budget, f, 3000, { includeIssues: false, deadline });
    if (result.repos.length || result.missing.length) await save(result.repos, result.missing);
    progress.read += result.repos.length;
    progress.failed.push(...result.failed);
    if (result.stopped) {
      progress.stopped = result.stopped;
      progress.deferred = result.deferred.length + queue.length - offset - part.length;
      break;
    }
  }
  // GitHub can reject individual fields inside a successful batch. Retry only
  // those repositories in isolation. Never treat a contradictory retry as deletion.
  if (progress.stopped || progress.failed.length === 0) return progress;
  const pending = progress.failed;
  progress.failed = [];
  for (const [i, name] of pending.entries()) {
    if (i >= MAX_ISOLATED_RETRIES || Date.now() >= deadline || budget.exhausted) {
      progress.failed.push(...pending.slice(i));
      break;
    }
    let retry;
    try {
      retry = await fetchRepoBatch([name], token, budget, f, false,
        (repo, reason) => console.warn(`Metadata retry for ${repo}: ${reason}`));
    } catch (e) {
      if (e instanceof RateLimited) {
        progress.failed.push(...pending.slice(i));
        progress.stopped = 'rate limit';
        break;
      }
      if (!(e instanceof GithubServerError) && !(e instanceof Error && e.name === 'TimeoutError')) throw e;
    }
    if (retry?.repos.length) {
      await save(retry.repos, []);
      progress.read++;
    } else {
      progress.failed.push(name);
    }
  }
  return progress;
}

// One ordinary batch worth of extra calls at most per phase. Don't let a
// broad outage consume the whole allowance or silently pass as a partial run.
const MAX_ISOLATED_RETRIES = 25;

export function refreshOutcome(read: number, unavailable: number, unsaved: number): 'complete' | 'partial' {
  if (unsaved) throw new Error(`${unsaved} project writes failed. Kept existing links.`);
  if (!unavailable) return 'complete';
  if (unavailable > MAX_ISOLATED_RETRIES || unavailable / (read + unavailable) > 0.01) {
    throw new Error(`${unavailable} projects unavailable after ${read} successful reads. Kept existing links.`);
  }
  return 'partial';
}

type Link = { project_id: string; product_id: string; source: string };

/** Only prune obsolete links after all replacement rows were saved for a complete search.
 * An interrupted refresh is additive. PR links stay under manual control. */
export function linksToPrune(previous: Link[], saved: Link[], complete: Set<string>) {
  const keep = new Set(saved.map((l) => `${l.product_id}/${l.project_id}`));
  const groups = new Map<string, string[]>();
  for (const row of previous) {
    if (!complete.has(row.product_id) || row.source === 'pr' || keep.has(`${row.product_id}/${row.project_id}`)) continue;
    const list = groups.get(row.product_id) ?? [];
    list.push(row.project_id);
    groups.set(row.product_id, list);
  }
  return groups;
}

/** Time-boxed enrichments also need to reach the tail of a large queue. */
export function rotate<T>(items: T[], day: number): T[] {
  if (!items.length) return [];
  const at = Math.floor((day % 7) * items.length / 7);
  return [...items.slice(at), ...items.slice(0, at)];
}
