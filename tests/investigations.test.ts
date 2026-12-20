import { researchIndex, articleGraph } from '../src/lib/researchSeo';
import { coverPath, investigations, storyIds, storyPath } from '../src/data/investigations';
import { site } from '../src/config/site';
import { ldGraph } from '../src/lib/seo';
import { GET as feed } from '../src/pages/research/feed.xml';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { directoryCache, findProjects, parseDirectory } from '../src/lib/mitnc';
import evidence from '../src/research/records.json';
import { sitemapPaths } from '../src/lib/opendata';

const time = '2026-12-20T14:31:14Z';
const head = 'a'.repeat(40);
const record = {
  fork: false, license: 'MITNC', path: 'LICENSE', name: 'Example/first', stars: 3, language: 'Go',
  events: [{ type: 'Migrated', target: 'MITNC', previous: 'MIT', sha: 'b'.repeat(40), date: time }],
  head, checked: time,
};
const parse = (...repositories: unknown[]) => parseDirectory({ updated: time, repositories });

describe('MITNC observations', () => {
  it('requires a usable root file at a pinned revision and drops stale, forked or duplicate results', () => {
    const bad = [null, {}, ...[
      { name:'example/FIRST' }, { path:'../LICENSE' }, { head:'main' }, { checked:'n/a' },
      { stale:true }, { fork:true }, { license:'MIT' }, { name:'../first' }, { name:'org/..' },
      { name:'evil.com/first' }, { path:'LICENSE?redirect' },
    ].map((delta,i)=>({...record,name:'a/b'+i,...delta}))];
    expect(parse(record,...bad).entries).toEqual([expect.objectContaining({ name:record.name, previous:'MIT', head })]);
    expect(() => parse(...bad.slice(3))).toThrow();
    expect(() => parseDirectory({ updated:time })).toThrow();
  });
  it('keeps a current observation separate from an unverified past event', () => {
    const entries = parse({ ...record, events:[{ ...record.events[0], target:'MIT' }] }).entries;
    expect(entries[0]).toMatchObject({kind:'Unknown', previous:'', commit:null, date:null});
  });
  it('filters by name, URL, language and prior label and keeps filters when paging', () => {
    const {entries} = parse(record, ...Array.from({length:30},(_,i) => ({
      ...record, name:'example/repo'+i, stars:i+10, language:'Rust', events:[],
    })));
    const find = (q:string) => findProjects(entries,new URLSearchParams(q));
    expect(find('q=https://github.com/example/first.git').count).toBe(1);
    expect(find('q=mit&type=Migrated').count).toBe(1);
    expect(find('q=rust&sort=stars').matches[0].name).toBe('example/repo29');
    const second = find('q=rust&page=200&type=Unknown');
    expect(second.page).toBe(2);
    expect(second.matches.length).toBe(5);
    expect(second.href(1)).toContain('q=rust&type=Unknown');
    expect(find('q=nothing').count).toBe(0);
    expect(find('type=constructor&page=-9&sort=bad')).toMatchObject({page:1,order:'stars',kind:''});
  });
  it('shares one feed request, then keeps dated evidence on failure', async () => {
    const load = vi.fn().mockResolvedValueOnce(parse(record)).mockRejectedValue(new Error('offline'));
    const get = directoryCache(load);
    const first = await Promise.all([get(0),get(0)]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(await get(300000)).toBe(first[0]);
    expect(await get(901000)).toMatchObject({status:'cached',asOf:time,entries:first[0].entries});
    await get(950000);
    expect(load).toHaveBeenCalledTimes(2);
    const fallback = await directoryCache(load)();
    expect(fallback.status).toBe('examples');
    expect(fallback.entries.length).toBe(6);
    expect(fallback.entries.every(r=>r.head.length===40)).toBe(true);
  });
});

describe('research editions', () => {
  it('ships the figures behind both articles and indexes all five new pages', () => {
    const paths = sitemapPaths({products:[],projects:[],topics:[],gaps:[]});
    for (const p of ['/research','/research/anthropic','/research/license-changes','/licenses/mitnc','/tools/license-check']) {
      expect(paths).toContain(p);
    }
    expect(evidence.rows.map(rows=>rows.length)).toEqual([11,19,14,100,7,48,5]);
    expect(evidence.joint).toHaveLength(5);
    for (const name of evidence.files) expect(existsSync('public/research/claude/'+name)).toBe(true);
    for (const name of ['npm-comparison','antipaywall-license-evidence','claude-training-evidence']) {
      expect(readFileSync('public/research/'+name+'.zip').subarray(0,2).toString()).toBe('PK');
    }
    const changes=readFileSync('src/pages/research/license-changes.astro','utf8');
    expect(changes.match(/href="https:\/\/registry.npmjs.org\//g)).toHaveLength(52);
    expect(changes).not.toMatch(/file:\/\/\/|draft|\/Users\//i);
  });
});

describe('research discovery', () => {
  it('connects the feed, index, article, source data and share images', async () => {
    const rss = await feed({} as Parameters<typeof feed>[0]);
    expect(rss.headers.get('content-type')).toContain('application/rss+xml');
    const xml = await rss.text();
    const list = researchIndex().mainEntity.itemListElement;
    expect(list).toHaveLength(storyIds.length);
    for (const slug of storyIds) {
      const url = site.origin + storyPath(slug);
      const image = coverPath(slug) + '.jpg';
      const graph = JSON.parse(ldGraph(articleGraph(slug)))['@graph'];
      const story = graph.find((n: Record<string,string>) => n['@type'] === 'NewsArticle');
      expect(story).toMatchObject({
        url, mainEntityOfPage: url, headline: investigations[slug].title,
        author: { name: site.name }, image: [site.origin + image], isAccessibleForFree: true,
      });
      expect(list.find(row => row.url === url)?.image).toBe(story.image[0]);
      expect(xml).toContain('<link>' + url + '</link>');
      expect(xml).toContain(story.image[0]);
      for (const ext of ['.jpg','.webp','-760.webp']) expect(existsSync('public'+coverPath(slug)+ext)).toBe(true);
      for (const citation of investigations[slug].citations) {
        if (citation.startsWith('/')) expect(existsSync('public'+citation)).toBe(true);
      }
    }
  });
});
