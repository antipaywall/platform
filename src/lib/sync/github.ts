// Talking to GitHub for the sync: what to search for, reading repos in batches, and stopping
// cleanly before the rate limit runs out so the next run picks up where this one stopped.

import type { RepoFacts } from './filter';

export type HelpIssue = { number: number; title: string; url: string; labels: string[]; comments: number; updatedAt: string };

export class RateLimited extends Error {}
/** GitHub's own servers failed or timed out (5xx). Worth a retry with a smaller request. */
export class GithubServerError extends Error {}

/** Tracks how many requests GitHub says are left, keeping a reserve. */
export class GithubBudget {
  private remaining = Infinity;
  constructor(private readonly reserve = 50) {}
  update(headers: Headers): void {
    const left = Number(headers.get('x-ratelimit-remaining'));
    if (headers.has('x-ratelimit-remaining') && Number.isFinite(left)) this.remaining = left;
  }
  get exhausted(): boolean {
    return this.remaining < this.reserve;
  }
  check(): void {
    if (this.exhausted) throw new RateLimited('GitHub rate limit reserve reached');
  }
}

const SUFFIX = ' archived:false fork:false';

/** The repository searches that find a paid product's open-source alternatives. */
export function searchQueries(p: { slug: string; topics: readonly string[]; search_terms: readonly string[] }): string[] {
  return [...new Set([
    ...p.topics.filter((t) => t !== `${p.slug}-alternative`).map((t) => `topic:${t}${SUFFIX}`),
    ...p.search_terms.map((t) => `"${t.replace(/"/g, '')}" in:name,description${SUFFIX}`),
    `topic:${p.slug}-alternative${SUFFIX}`,
  ])];
}

const REPO_FIELDS = `
  databaseId nameWithOwner url description homepageUrl
  repositoryTopics(first: 20) { nodes { topic { name } } }
  licenseInfo { spdxId name }
  stargazerCount forkCount isArchived isFork pushedAt createdAt
  issues(states: OPEN) { totalCount }
  helpWanted: issues(states: OPEN, labels: ["help wanted"]) { totalCount }
  goodFirst: issues(states: OPEN, labels: ["good first issue"]) { totalCount }
  latestRelease { tagName publishedAt }`;

// These nested connections are expensive. Fetch them only after the catalog is saved.
const HELP_FIELDS = `
  helpIssues: issues(states: OPEN, labels: ["help wanted", "good first issue"], first: 10, orderBy: { field: UPDATED_AT, direction: DESC }) {
    nodes { number title url comments { totalCount } updatedAt labels(first: 5) { nodes { name } } }
  }`;

const gqlString = (s: string) => JSON.stringify(s);

type RepoBatch = {
  repos: RepoFacts[];
  issues: Map<string, HelpIssue[]>;
  failed: string[];
  missing: string[];
};

function emptyBatch(): RepoBatch {
  return { repos: [], issues: new Map(), failed: [], missing: [] };
}

/** A null or omitted result alone cannot establish that a repository is gone. */
export async function fetchRepoBatch(
  names: string[],
  token: string,
  budget: GithubBudget,
  f: typeof fetch = fetch,
  includeIssues = true,
  reportFailure?: (name: string, reason: string) => void,
): Promise<RepoBatch> {
  if (names.length > 50) throw new Error('A batch holds at most 50 repos');
  budget.check();
  const parts = names.map((n, i) => {
    const [owner, name] = n.split('/');
    return `r${i}: repository(owner: ${gqlString(owner)}, name: ${gqlString(name)}) { ${REPO_FIELDS} ${includeIssues ? HELP_FIELDS : ''} }`;
  });
  const res = await f('https://api.github.com/graphql', {
    method: 'POST', signal: AbortSignal.timeout(30_000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'antipaywall-sync' },
    body: JSON.stringify({ query: `query { ${parts.join('\n')} }` }),
  });
  budget.update(res.headers);
  if (res.status === 403 || res.status === 429) throw new RateLimited(`GitHub answered ${res.status}`);
  if (res.status >= 500) throw new GithubServerError(`GitHub GraphQL answered ${res.status}`);
  if (!res.ok) throw new Error(`GitHub GraphQL answered ${res.status}`);
  const body = (await res.json()) as {
    data?: Record<string, any> | null;
    errors?: { type?: string; path?: (string | number)[]; message?: string }[];
  };
  const errors = body.errors ?? [];
  if (errors.some((e) => e.type === 'RATE_LIMITED' || /rate limit/i.test(e.message ?? ''))) {
    throw new RateLimited('GraphQL rate limit');
  }
  // Unscoped errors make the entire response unreliable. For scoped errors keep healthy siblings.
  if (!body.data || errors.some((e) => !e.path?.length)) {
    throw new Error(`GitHub GraphQL: ${errors.map((e) => e.message).join('; ') || 'missing data'}`);
  }
  const result = emptyBatch();
  const { repos, issues } = result;
  for (const [i, name] of names.entries()) {
    const alias = 'r' + i;
    const r = body.data[alias];
    const problems = errors.filter((e) => e.path?.[0] === alias);
    if (r === null && problems.length === 1 && problems[0].type === 'NOT_FOUND' && problems[0].path?.length === 1) {
      result.missing.push(name);
      continue;
    }
    if (problems.length || !r || typeof r.databaseId !== 'number' || !r.nameWithOwner ||
        !r.url || !r.createdAt || (!includeIssues && !validMetadata(r))) {
      // Record only GitHub's error category and field, never the response body or headers.
      const problem = problems[0];
      const reason = problem
        ? [problem.type ?? 'GraphQL error', ...(problem.path?.slice(1) ?? [])].join('.').replace(/[^A-Za-z0-9_. -]/g, '').slice(0, 100)
        : r ? 'incomplete metadata' : 'missing response';
      reportFailure?.(name, reason);
      result.failed.push(name);
      continue;
    }
    repos.push({
      githubId: r.databaseId,
      fullName: String(r.nameWithOwner),
      url: String(r.url),
      description: r.description ? String(r.description).slice(0, 400) : null,
      homepage: typeof r.homepageUrl === 'string' && /^https?:\/\//.test(r.homepageUrl) ? r.homepageUrl : null,
      topics: (r.repositoryTopics?.nodes ?? []).map((n: any) => String(n.topic.name)),
      licenseSpdx: r.licenseInfo?.spdxId && r.licenseInfo.spdxId !== 'NOASSERTION' ? String(r.licenseInfo.spdxId) : null,
      licenseName: r.licenseInfo?.name ? String(r.licenseInfo.name) : null,
      stars: Number(r.stargazerCount) || 0,
      forks: Number(r.forkCount) || 0,
      openIssues: Number(r.issues?.totalCount) || 0,
      helpWanted: Number(r.helpWanted?.totalCount) || 0,
      goodFirst: Number(r.goodFirst?.totalCount) || 0,
      archived: Boolean(r.isArchived),
      fork: Boolean(r.isFork),
      pushedAt: String(r.pushedAt ?? r.createdAt),
      createdAt: String(r.createdAt),
      latestReleaseTag: r.latestRelease?.tagName ?? null,
      latestReleaseAt: r.latestRelease?.publishedAt ?? null,
    });
    if (!includeIssues || !Array.isArray(r.helpIssues?.nodes)) continue;
    issues.set(
      String(r.nameWithOwner),
      (r.helpIssues?.nodes ?? [])
        .filter((i: any) => typeof i?.url === 'string' && i.url.startsWith('https://github.com/'))
        .map((i: any) => ({
          number: Number(i.number), title: String(i.title).slice(0, 200), url: String(i.url),
          labels: (i.labels?.nodes ?? []).map((l: any) => String(l.name)), comments: Number(i.comments?.totalCount) || 0, updatedAt: String(i.updatedAt),
        })),
    );
  }
  return result;
}

// Never let an incomplete answer synthesize a missing license, zero stars or empty issue list.
function validMetadata(r: Record<string, any>): boolean {
  return Object.hasOwn(r, 'licenseInfo') &&
    (r.licenseInfo === null || typeof r.licenseInfo?.name === 'string') &&
    typeof r.isArchived === 'boolean' && typeof r.isFork === 'boolean' &&
    Number.isFinite(r.stargazerCount) && Number.isFinite(r.forkCount) &&
    Array.isArray(r.repositoryTopics?.nodes) && Object.hasOwn(r, 'latestRelease') &&
    Object.hasOwn(r, 'pushedAt') && [r.issues, r.helpWanted, r.goodFirst].every((v) => Number.isFinite(v?.totalCount));
}

const YEAR_MS = 365 * 24 * 3600 * 1000;

/** Whether a repo's page is open to search engines: it must carry something GitHub doesn't show. */
export function isIndexable(p: { productLinks: number; gapLinks: number; hasStarPoints: boolean; stars: number; pushedAt: string }, now: Date): boolean {
  if (p.productLinks > 0 || p.gapLinks > 0 || p.hasStarPoints) return true;
  return p.stars >= 200 && now.getTime() - Date.parse(p.pushedAt) < YEAR_MS;
}

/** A repository search result as GitHub returns it (the fields the sync reads). */
export type SearchItem = {
  id: number; full_name: string; html_url: string; description?: string | null; homepage?: string | null; topics?: string[];
  license?: { spdx_id?: string | null; name?: string | null } | null; stargazers_count?: number; forks_count?: number;
  open_issues_count?: number; archived?: boolean; fork?: boolean; pushed_at?: string; created_at?: string;
};

/**
 * Repo facts from a search result, so the junk filter and the product check run before any
 * further request. Help-wanted counts and releases come later, only for repos that pass.
 */
export function factsFromSearchItem(i: SearchItem): RepoFacts | null {
  if (typeof i?.id !== 'number' || typeof i.full_name !== 'string' || typeof i.html_url !== 'string' || !i.html_url.startsWith('https://github.com/')) return null;
  const spdx = i.license?.spdx_id && i.license.spdx_id !== 'NOASSERTION' ? i.license.spdx_id : null;
  return {
    githubId: i.id, fullName: i.full_name, url: i.html_url,
    description: i.description ? String(i.description).slice(0, 400) : null,
    homepage: typeof i.homepage === 'string' && /^https?:\/\//.test(i.homepage) ? i.homepage : null,
    topics: Array.isArray(i.topics) ? i.topics.map(String) : [],
    // NOASSERTION means GitHub found a license it couldn't name (often several licenses together):
    // it has one, so the name is kept and only the short code is left out.
    licenseSpdx: spdx, licenseName: i.license ? (i.license.name ?? 'Other') : null,
    stars: Number(i.stargazers_count) || 0, forks: Number(i.forks_count) || 0, openIssues: Number(i.open_issues_count) || 0,
    helpWanted: 0, goodFirst: 0, archived: Boolean(i.archived), fork: Boolean(i.fork),
    pushedAt: String(i.pushed_at ?? i.created_at ?? ''), createdAt: String(i.created_at ?? ''),
    latestReleaseTag: null, latestReleaseAt: null,
  };
}

/**
 * Reads repos in batches, tolerating GitHub timing out on a heavy query: a failed batch is tried
 * once more, then split in half, down to single repos. A single repo that still fails is left out
 * of this run and named in `failed`. On exhaustion, preserve completed reads and return the deferred names.
 */
export async function fetchReposResilient(
  names: string[],
  token: string,
  budget: GithubBudget,
  f: typeof fetch = fetch,
  pauseMs = 3000,
  options: { includeIssues?: boolean; deadline?: number } = {},
): Promise<RepoBatch & { deferred: string[]; stopped?: string }> {
  const out: RepoBatch & { deferred: string[]; stopped?: string } = { ...emptyBatch(), deferred: [] };
  const run = async (part: string[]): Promise<void> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (out.stopped || Date.now() >= (options.deadline ?? Infinity)) {
        out.stopped ??= 'time limit';
        out.deferred.push(...part);
        return;
      }
      try {
        const got = await fetchRepoBatch(part, token, budget, f, options.includeIssues);
        out.failed.push(...got.failed);
        out.missing.push(...got.missing);
        out.repos.push(...got.repos);
        for (const [k, v] of got.issues) out.issues.set(k, v);
        return;
      } catch (e) {
        if (e instanceof RateLimited) {
          out.stopped = 'rate limit';
          out.deferred.push(...part);
          return;
        }
        if (!(e instanceof GithubServerError) && !(e instanceof Error && e.name === 'TimeoutError')) throw e;
        if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
      }
    }
    if (part.length === 1) {
      out.failed.push(part[0]);
      return;
    }
    const mid = Math.ceil(part.length / 2);
    await run(part.slice(0, mid));
    await run(part.slice(mid));
  };
  for (let i = 0; i < names.length; i += 25) await run(names.slice(i, i + 25));
  return out;
}
