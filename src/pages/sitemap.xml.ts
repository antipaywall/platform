import type { APIRoute } from 'astro';
import { coverPath, investigations, storyIds, storyPath } from '../data/investigations';
import { site } from '../config/site';
import { sitemapData, sitemapPaths } from '../lib/opendata';
import { profilePath } from '../lib/profiles';
import { cachePublicCatalog } from '../lib/publicCatalogCache';
import { adminClient } from '../lib/supabase';

// Keep a recent complete snapshot on warm instances. Never cache a partial sitemap on failure.
const loadSitemap = cachePublicCatalog(sitemapData);

export const GET: APIRoute = async () => {
  const db = adminClient();
  const data = db && await loadSitemap(db).catch(() => null);
  if (!data) return new Response('Sitemap temporarily unavailable.', {
    status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '60' },
  });
  const paths = [...sitemapPaths(data), ...data.builders.map(profilePath)];
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  // Only stories have reliable per-page dates. A sync timestamp doesn't say which pages changed.
  const stories = new Map(storyIds.map(id => [storyPath(id), id]));
  const urls = [...new Set(paths)].map(p => {
    const id = stories.get(p);
    const lastmod = id ? investigations[id].date : null;
    const image = id ? `<image:image><image:loc>${esc(new URL(coverPath(id) + '.jpg', site.origin).href)}</image:loc></image:image>` : '';
    return `  <url><loc>${esc(new URL(p, site.origin).href)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}${image}</url>`;
  }).join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${urls}\n</urlset>\n`;
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400' } });
};
