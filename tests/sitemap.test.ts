import { createClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { getProductPage, isProductIndexable } from '../src/lib/products';
import { adminClient } from '../src/lib/supabase';
import { GET } from '../src/pages/sitemap.xml';

vi.mock('../src/lib/supabase', () => ({ adminClient: vi.fn() }));

// Exercise the actual PostgREST filters and pagination, replacing only the network.
function catalog(failTable?: string) {
  const requests: URL[] = [];
  const db = createClient('https://catalog.example', 'test-key', {
    accessToken: async () => null,
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        requests.push(url);
        const table = url.pathname.split('/').pop()!;
        if (table === failTable) return Response.json({ message: 'read failed' }, { status: 400 });
        const offset = Number(url.searchParams.get('offset'));
        if (table === 'products' && url.searchParams.has('slug')) return Response.json([{ id: 'a', slug: 'paid' }]);
        if (table === 'products') return Response.json([
          { id: 'a', slug: 'paid', category: 'Other' },
          { id: 'b', slug: 'requested', category: 'Design' },
          { id: 'c', slug: 'empty', category: 'Design' },
          { id: 'd', slug: 'later', category: 'Design' },
        ]);
        if (table === 'project_products') return Response.json(offset === 0
          ? Array.from({ length: 1000 }, () => ({ product_id: 'a' }))
          : [{ product_id: 'd' }]);
        if (table === 'gap_products') return Response.json([{ product_id: 'b' }]);
        if (table === 'people') return Response.json([{ username: 'builder', handle: 'old', provider: 'github' }]);
        if (table === 'projects') return Response.json([{ full_name: 'user/repo', indexable: true }]);
        return Response.json([]);
      },
    },
  });
  return { db, requests };
}

const render = () => GET({} as Parameters<typeof GET>[0]);

describe('sitemap', () => {
  it('includes alternatives and open requests across pages, with dates only on the dated articles', async () => {
    const { db, requests } = catalog();
    vi.mocked(adminClient).mockReturnValue(db);
    const response = await render();
    const xml = await response.text();
    expect(response.status).toBe(200);
    for (const slug of ['paid', 'requested', 'later']) expect(xml).toContain(`/free-alternatives/${slug}</loc>`);
    expect(xml).not.toContain('/free-alternatives/empty');
    expect(xml).toContain('/free-alternatives/category/design');
    expect(xml).not.toContain('/free-alternatives/category/other');
    expect(xml).toContain('/builders/builder');
    expect(xml).toContain('/projects/user/repo</loc></url>');
    expect(xml).toContain('/research/anthropic</loc><lastmod>');
    expect(xml).toContain('/free-alternatives/paid</loc></url>');
    const queries = (name: string) => requests.filter((url) => url.pathname.endsWith('/' + name)).map((u) => u.searchParams);
    const links = queries('project_products');
    expect(links.map((q) => q.get('offset'))).toEqual(['0', '1000']);
    expect(links[0].get('select')).toContain('projects!inner');
    expect(links[0].get('projects.listed')).toBe('eq.true');
    expect(links[0].get('order')).toBe('product_id.asc,project_id.asc');
    const [gaps] = queries('gap_products');
    expect(gaps.get('select')).toContain('ideas!inner');
    expect(gaps.get('ideas.status')).toBe('eq.listed');
    expect(gaps.get('ideas.merged_into')).toBe('is.null');
    expect(queries('people')[0].get('is_builder')).toBe('eq.true');
    expect(queries('sync_log')).toHaveLength(0);
  });

  it.each(['products', 'project_products', 'gap_products', 'topics', 'projects', 'ideas', 'people', null])(
    'returns an uncached 503 without a complete snapshot (%s)', async (table) => {
      vi.mocked(adminClient).mockReturnValue(table ? catalog(table).db : null);
      const response = await render();
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('retry-after')).toBe('60');
      expect(await response.text()).not.toContain('<urlset');
    },
  );
});

describe('product page indexing', () => {
  it('allows either kind of content and excludes only truly empty pages', () => {
    expect(isProductIndexable(false, false)).toBe(false);
    expect(isProductIndexable(true, false)).toBe(true);
    expect(isProductIndexable(false, true)).toBe(true);
    expect(isProductIndexable(true, true)).toBe(true);
  });

  it.each(['project_products', 'gap_products'])('propagates a failed %s read to the temporary error page', async (table) => {
    const { db } = catalog(table);
    await expect(getProductPage(db, 'paid', { userId: null, personId: null, visitor: undefined })).rejects.toThrow('read failed');
  });
});

it('reports the oldest displayed project check even when a newer partial sync exists', async () => {
  const { oldestCheck } = await import('../src/lib/products');
  const rows = [
    { id: 'a', synced_at: '2026-12-22T00:00:00Z' },
    { id: 'b', synced_at: '2026-11-16T00:00:00Z' },
    { id: 'hidden', synced_at: '2026-10-01T00:00:00Z' },
  ];
  expect(oldestCheck(rows.slice(0, 2), rows)).toBe('2026-11-16T00:00:00.000Z');
  expect(oldestCheck([], rows)).toBeNull();
  expect(oldestCheck([{ id: 'unknown' }], rows)).toBeNull();
});
