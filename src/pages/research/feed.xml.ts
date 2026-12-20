import type { APIRoute } from 'astro';
import { site } from '../../config/site';
import { coverPath, investigations, storyIds, storyPath } from '../../data/investigations';
import { deskSummary } from '../../lib/researchSeo';

const escapeXml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export const GET: APIRoute = () => {
  const items = storyIds.map(id => {
    const { title, summary, section, date } = investigations[id];
    const url = new URL(storyPath(id), site.origin).href;
    return `<item>
      <title>${escapeXml(title)}</title>
      <link>${url}</link><guid>${url}</guid>
      <category>${escapeXml(section)}</category>
      <pubDate>${new Date(date).toUTCString()}</pubDate>
      <description>${escapeXml(summary)}</description>
      <media:content url="${site.origin}${coverPath(id)}.jpg" type="image/jpeg" medium="image" width="1200" height="630"/>
    </item>`;
  });
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Antipaywall Research</title>
    <link>${site.origin}/research</link>
    <atom:link href="${site.origin}/research/feed.xml" rel="self" type="application/rss+xml"/>
    <description>${escapeXml(deskSummary)}</description>
    <language>en</language>
    ${items.join('\n')}
  </channel>
</rss>`, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
};
