import { describe, expect, it, vi } from 'vitest';
import { fetchRepoBatch, fetchReposResilient, GithubBudget } from '../src/lib/sync/github';
import { linksToPrune, refreshMetadata, refreshOutcome, rotate } from '../src/lib/sync/refresh';
import { searchOrder } from '../src/lib/sync/plan';

function metadata(name: string) {
  const counts = { totalCount: 2 };
  return {
    databaseId: Number(name.split('/')[1]) + 1, nameWithOwner: name, url: 'https://github.com/' + name,
    isFork: false, isArchived: false, repositoryTopics: { nodes: [] }, licenseInfo: { spdxId: 'MIT', name: 'MIT' },
    stargazerCount: 100, forkCount: 0, pushedAt: '2026-12-19', createdAt: '2026-10-01',
    issues: counts, helpWanted: counts, goodFirst: counts, latestRelease: null,
  };
}

const queue = (n: number) => Array.from({ length: n }, (_, i) => `org/${i}`);
function mocked(points: number, limitAfter?: number) {
  const queries: string[] = [];
  const f = (async (_url, init) => {
    const q: string = JSON.parse(String(init?.body)).query;
    queries.push(q);
    if (limitAfter !== undefined && queries.length > limitAfter) return new Response(null, { status: 429 });
    const names = [...q.matchAll(/owner: "([^"]+)", name: "([^"]+)"/g)].map((m) => m[1] + '/' + m[2]);
    const data = Object.fromEntries(names.map((name, i) => ['r' + i, metadata(name)]));
    return Response.json({ data }, { headers: { 'x-ratelimit-remaining': String(--points) } });
  }) as typeof fetch;
  return { queries, f };
}

describe('metadata checkpoints', () => {
  it('saves a 5,088-project directory in bounded chunks without the costly issue details', async () => {
    const { f, queries } = mocked(1000);
    const writes: number[] = [];
    const result = await refreshMetadata(queue(5088), 'test', new GithubBudget(100), Infinity, async (repos) => {
      writes.push(repos.length);
      if (writes.length === 1) expect(queries).toHaveLength(4);
    }, f);
    expect(result).toEqual({ read: 5088, failed: [], deferred: 0, stopped: '' });
    expect(writes).toHaveLength(51);
    expect(writes.at(-1)).toBe(88);
    expect(queries).toHaveLength(204);
    expect(queries.every((q) => q.includes('licenseInfo') && !q.includes('helpIssues:'))).toBe(true);
  });

  it('checkpoints part of the last chunk, retries oldest rows first and never fabricates missing projects', async () => {
    const first = mocked(5);
    const dates = new Map(queue(160).map((n) => [n, 0]));
    const oldestFirst = () => [...dates].sort(([, a], [, b]) => a - b).map(([n]) => n);
    const writes: string[][] = [];
    const refresh = (f: typeof fetch) => refreshMetadata(oldestFirst(), 'test', new GithubBudget(1), Infinity, async (repos, missing) => {
      expect(missing).toEqual([]);
      writes.push(repos.map((r) => r.fullName));
      for (const r of repos) dates.set(r.fullName, writes.length);
    }, f);
    expect(await refresh(first.f)).toEqual({ read: 125, deferred: 35, stopped: 'rate limit', failed: [] });
    expect(writes.map((w) => w.length)).toEqual([100, 25]);
    expect(first.queries).toHaveLength(5);
    const second = mocked(50);
    expect((await refresh(second.f)).read).toBe(160);
    expect(writes[2].slice(0, 35)).toEqual(queue(160).slice(125));
    expect([...dates.values()].every((x) => x > 0)).toBe(true);
  });

  it('keeps successful reads on an HTTP 429 and defers the remaining queue', async () => {
    const { f, queries } = mocked(100, 1);
    const out = await fetchReposResilient(queue(85), 'test', new GithubBudget(), f);
    expect(queries).toHaveLength(2);
    expect(out.repos).toHaveLength(25);
    expect(out.deferred).toEqual(queue(85).slice(25));
    expect(out.missing).toEqual([]);
    expect(out.stopped).toBe('rate limit');
  });

  it('treats GraphQL throttling inside HTTP 200 as a deferred batch', async () => {
    const f = async () => Response.json({ data: null, errors: [{ type: 'RATE_LIMITED' }] });
    const result = await refreshMetadata(queue(130), 'test', new GithubBudget(), Infinity, async () => {
      throw new Error('Nothing to save');
    }, f);
    expect(result).toEqual({ read: 0, deferred: 130, stopped: 'rate limit', failed: [] });
  });

  it('deduplicates names case-insensitively and starts no reads after the deadline', async () => {
    const { f, queries } = mocked(1000);
    const result = await refreshMetadata(['org/1', 'Org/1'], 'test', new GithubBudget(), 0, async () => {}, f);
    expect(result).toMatchObject({ read: 0, deferred: 1, stopped: 'time limit' });
    expect(queries).toEqual([]);
  });

  it('does not continue onto another chunk if a checkpoint write fails', async () => {
    const { f, queries } = mocked(1000);
    await expect(refreshMetadata(queue(125), 'test', new GithubBudget(), Infinity, async () => {
      throw new Error('database down');
    }, f)).rejects.toThrow('database down');
    expect(queries).toHaveLength(4);
  });
});

describe('incomplete answers', () => {
  it('only unlists explicit repository-level NOT_FOUND responses', async () => {
    const f = async () => Response.json({
      data: { r0: metadata('org/0'), r1: null, r2: null, r3: null, r4: metadata('org/4'), r5: { ...metadata('org/5'), licenseInfo: undefined } },
      errors: [
        { path: ['r1'], type: 'NOT_FOUND' },
        { path: ['r2'], type: 'FORBIDDEN' },
        { path: ['r4', 'licenseInfo'], type: 'NOT_FOUND' },
      ],
    });
    const result = await fetchRepoBatch(queue(7), 'test', new GithubBudget(), f, false);
    expect(result.repos.map((r) => r.fullName)).toEqual(['org/0']);
    expect(result.failed).toEqual(queue(7).slice(2));
    expect(result.missing).toEqual(['org/1']);
    expect(result.issues.size).toBe(0);
  });

  it('keeps PR links, unsurveyed products and new rows while pruning stale pairs only', () => {
    const link = (product_id: string, project_id: string, source = 'search') => ({ product_id, project_id, source });
    const before = [link('a','1'), link('a','2'), link('a','3','pr'), link('b','1')];
    expect(linksToPrune(before, [], new Set()).size).toBe(0);
    expect(linksToPrune(before, [link('a','2')], new Set(['a']))).toEqual(new Map([['a',['1']]]));
  });

  it('rotates discovery and detail windows so unmatched products do not starve existing matches', () => {
    const products = queue(1000).map((slug) => ({ slug }));
    const unlinked = new Set(queue(500));
    const first = searchOrder(products, unlinked, 0);
    const next = searchOrder(products, unlinked, 1);
    expect(first.slice(0,2).map((p) => p.slug)).toEqual(['org/0','org/500']);
    expect(next[0].slug).not.toBe(first[0].slug);
    expect(next[1].slug).not.toBe(first[1].slug);
    expect(rotate(queue(1000), 1)[0]).not.toBe(rotate(queue(1000), 2)[0]);
  });
});

it('saves metadata before discovery and fails the job truthfully if the allowance runs out', async () => {
  const writes: string[] = [];
  const finished: { ok: boolean; note: string }[] = [];
  const fakeGitHub = mocked(1);
  const stub: typeof fetch = (async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === 'https://api.github.com' && url.pathname === '/graphql') return fakeGitHub.f(input, init);
    if (url.origin !== 'https://example.invalid') throw new Error('Unexpected network request');
    const method = init?.method;
    const resource = url.pathname.split('/').at(-1);
    if (method === 'GET' && resource === 'projects') {
      if (url.searchParams.has('full_name')) return Response.json([]);
      expect(url.searchParams.get('order')).toBe('synced_at.asc,full_name.asc');
      return Response.json(queue(160).map((full_name) => ({ full_name })));
    }
    const data = JSON.parse(String(init?.body));
    if (resource === 'sync_log' && method === 'POST') return Response.json({ id: 1 });
    if (resource === 'sync_log' && method === 'PATCH') {
      finished.push(data);
      return Response.json([]);
    }
    if (method !== 'POST') throw new Error('Unexpected mutation');
    writes.push(resource + '/' + data.length);
    if (resource === 'projects') {
      expect(data.every((row: any) => row.listed && row.license_spdx === 'MIT' && row.synced_at)).toBe(true);
      return Response.json(data.map((row: any) => ({ id: String(row.github_id), full_name: row.full_name })));
    }
    return Response.json([]);
  }) as typeof fetch;
  vi.stubEnv('GITHUB_TOKEN', 'dummy');
  vi.stubEnv('SUPABASE_URL', 'https://example.invalid');
  vi.stubEnv('SUPABASE_SECRET_KEY', 'dummy');
  vi.stubGlobal('fetch', stub);
  vi.doMock('../src/lib/catalog', () => ({
    loadCatalog: () => ({ products: [], links: [], topics: [], blocklist: { repos: [], words: [] } }),
    isBlocked: () => false,
  }));
  try {
    const { runSync } = await import('../scripts/sync');
    await expect(runSync()).rejects.toThrow('rate limit: 25 saved, 135 deferred');
    expect(writes).toEqual(['products/0', 'topics/0', 'projects/25', 'project_snapshots/25']);
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ ok: false, note: expect.stringContaining('135 deferred') });
  } finally {
    vi.doUnmock('../src/lib/catalog');
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

describe('isolated metadata failures', () => {
  it('retries only the unavailable entry and checkpoints the good siblings first', async () => {
    const writes: string[][] = [];
    const replies = [
      { data: { r0: metadata('org/0'), r1: null, r2: metadata('org/2') }, errors: [{ type: 'FORBIDDEN', path: ['r1'] }] },
      { data: { r0: metadata('org/1') } },
    ];
    const requests: string[] = [];
    const result = await refreshMetadata(queue(3), 'test', new GithubBudget(), Infinity, async (r, missing) => {
      expect(missing).toEqual([]);
      writes.push(r.map(x => x.fullName));
    }, async (_, init) => {
      requests.push(JSON.parse(String(init?.body)).query);
      return Response.json(replies.shift());
    });
    expect(writes).toEqual([['org/0','org/2'],['org/1']]);
    expect(requests).toHaveLength(2);
    expect(requests[1].match(/repository\(/g)).toHaveLength(1);
    expect(requests[1]).toContain('name: "1"');
    expect(result).toEqual({ read: 3, failed: [], deferred: 0, stopped: '' });
  });

  it('never unlists a repository when an incomplete read and retry disagree', async () => {
    const save = vi.fn();
    const f = vi.fn().mockResolvedValueOnce(Response.json({ data: { r0: null } }))
      .mockResolvedValueOnce(Response.json({ data: { r0: null }, errors: [{ type: 'NOT_FOUND', path: ['r0'] }] }));
    const out = await refreshMetadata(queue(1), 'test', new GithubBudget(), Infinity, save, f);
    expect(save).not.toHaveBeenCalled();
    expect(out.failed).toEqual(['org/0']);
  });

  it('limits retries, redacts API error messages and stops on throttling', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let n = 0;
      const result = await refreshMetadata(queue(50), 'test', new GithubBudget(), Infinity, vi.fn(), async () => {
        n++;
        return Response.json({ data: {}, errors: [{ type: 'FORBIDDEN', path: ['r0','licenseInfo'], message: 'private message' }] });
      });
      expect(n).toBe(27);
      expect(result.failed).toHaveLength(50);
      expect(warn).toHaveBeenCalledWith('Metadata retry for org/0: FORBIDDEN.licenseInfo');
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private message');
      const f = vi.fn().mockResolvedValueOnce(Response.json({ data: {} })).mockResolvedValueOnce(new Response(null, { status: 429 }));
      expect(await refreshMetadata(queue(4), 'test', new GithubBudget(), Infinity, vi.fn(), f))
        .toMatchObject({ read: 0, stopped: 'rate limit', failed: queue(4) });
      expect(f).toHaveBeenCalledTimes(2);
    } finally { warn.mockRestore(); }
  });

  it('distinguishes a partial catalog from a full refresh, write errors and widespread failures', () => {
    expect(refreshOutcome(5020, 15, 0)).toBe('partial');
    expect(refreshOutcome(99, 1, 0)).toBe('partial');
    expect(refreshOutcome(5035, 0, 0)).toBe('complete');
    expect(() => refreshOutcome(5000, 0, 1)).toThrow('writes failed');
    expect(() => refreshOutcome(5000, 26, 0)).toThrow('unavailable');
    expect(() => refreshOutcome(98, 1, 0)).toThrow('unavailable');
  });
});
