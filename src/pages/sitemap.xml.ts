import type { APIRoute } from 'astro';
import { coverPath, investigations, storyIds, storyPath } from '../data/investigations';
import { site } from '../config/site';
import { attempt, listBuilders } from '../lib/db';
import { fromSync, sitemapData, sitemapPaths } from '../lib/opendata';
import { profilePath } from '../lib/profiles';
import { adminClient } from '../lib/supabase';

// The public pages: paid products, tracked topics, projects open to search engines, gaps that
// aren't merged into another, and builders' profiles. If the database can't be read, the fixed
// pages are still listed.
export const GET: APIRoute = async () => {
  const db = adminClient();
  const [data, builders] = await Promise.all([
    db ? sitemapData(db).catch(() => null) : Promise.resolve(null),
    attempt(() => listBuilders(5000)),
  ]);
  const paths = [
    ...sitemapPaths(data ?? { products: [], topics: [], projects: [], gaps: [] }),
    ...(builders ?? []).map((b) => profilePath(b)),
  ];
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  // The date the GitHub numbers on a page last changed: the last good sync.
  const synced = data?.syncedAt ? data.syncedAt.slice(0, 10) : null;
  const stories = new Map(storyIds.map(id => [storyPath(id), id]));
  const urls = [...new Set(paths)].map(p => {
    const id = stories.get(p);
    const lastmod = id ? investigations[id].date : fromSync(p) ? synced : null;
    const image = id ? `<image:image><image:loc>${esc(new URL(coverPath(id) + '.jpg', site.origin).href)}</image:loc></image:image>` : '';
    return `  <url><loc>${esc(new URL(p, site.origin).href)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}${image}</url>`;
  }).join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${urls}\n</urlset>\n`;
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400' } });
};
