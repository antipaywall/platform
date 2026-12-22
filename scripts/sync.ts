// Keep listed projects fresh first. Search for additions in the remaining budget, then
// update optional help issues and contributor counts.
//
// Anyone can run it against their own Supabase:
//   SUPABASE_URL=… SUPABASE_SECRET_KEY=… GITHUB_TOKEN=… pnpm sync
//   pnpm sync --dry-run          (reads GitHub, writes nothing, prints counts)
//   pnpm sync --links-only       (a few minutes: only adds the hand-made links in catalog/links.yml;
//                                 searches nothing, removes nothing, unlists nothing)
//   pnpm sync --only-new         (searches only for products with no free alternatives linked yet,
//                                 such as ones just added to the catalog; every other product keeps its links)
//   SYNC_SEARCH_MINUTES=25       (search time, capped to leave room for writes)
// Production runs daily in GitHub Actions. No production connection is needed for the tests.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { loadCatalog, type Product } from '../src/lib/catalog';
import { passesFilter, type RepoFacts } from '../src/lib/sync/filter';
import { factsFromSearchItem, fetchReposResilient, GithubBudget, isIndexable, RateLimited, searchQueries, type HelpIssue, type SearchItem } from '../src/lib/sync/github';
import { linkSource, type FoundBy } from '../src/lib/sync/link';
import { parseIdeaFile } from '../src/lib/ideaFile';
import { applyIdeaFile } from '../src/lib/ideasSync';
import { refreshMetadata, refreshOutcome, linksToPrune, rotate } from '../src/lib/sync/refresh';
import { dedupeLinks, fetchAllRows, relinkable, searchOrder } from '../src/lib/sync/plan';

const DRY = process.argv.includes('--dry-run');
/** Only the hand-made links: no searches, and every product keeps the links it has. */
const LINKS_ONLY = process.argv.includes('--links-only');
/** Search only for products that have no links yet. */
const ONLY_NEW = process.argv.includes('--only-new');
const MINUTE = 60 * 1000;
const SEARCH_MS = Math.max(1, Number(process.env.SYNC_SEARCH_MINUTES) || 25) * MINUTE;
const TOKEN = process.env.GITHUB_TOKEN ?? '';
const SEARCH_PER_QUERY = 50;
/** At most this many projects per paid product, most-starred first. */
const MAX_PER_PRODUCT = 40;
const CONTRIBUTOR_REFRESH_DAYS = 7;
const DAY = 24 * 3600 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const core = new GithubBudget(100);
const search = new GithubBudget(2);
const graph = new GithubBudget(100);
const headers = (accept = 'application/vnd.github+json') => ({ accept, authorization: `Bearer ${TOKEN}`, 'user-agent': 'antipaywall-sync' });

async function gh(url: string, accept?: string, budget = core): Promise<Response> {
  budget.check();
  const res = await fetch(url, { headers: headers(accept), signal: AbortSignal.timeout(30_000) });
  budget.update(res.headers);
  if (res.status === 403 || res.status === 429) {
    if (res.headers.get('x-ratelimit-remaining') === '0' || res.status === 429) throw new RateLimited(`GitHub answered ${res.status}`);
  }
  return res;
}

function must<T>(r: { data: T; error: { message: string } | null }, what: string): T {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
}

async function upsertCatalog(db: SupabaseClient, products: Product[], topics: { slug: string; name: string; blurb: string }[]) {
  const rows = products.map((p) => ({
    slug: p.slug, name: p.name, category: p.category, price_cents: p.price?.cents ?? null, price_period: p.price?.period ?? null,
    words: p.words, topics: p.topics, search_terms: p.search_terms, aliases: p.aliases, excludes: p.excludes, blurb: p.blurb,
    updated_at: new Date().toISOString(),
  }));
  must(await db.from('products').upsert(rows, { onConflict: 'slug' }), 'products');
  must(await db.from('topics').upsert(topics.map((t) => ({ ...t, tracked: true })), { onConflict: 'slug' }), 'topics');
}

async function findCandidates(products: Product[], deadline = Infinity): Promise<{ found: Map<string, Map<string, Set<FoundBy>>>; failed: Set<string>; seen: Map<string, RepoFacts> }> {
  // What each search result already says about a repo, so junk is dropped without more requests.
  const seen = new Map<string, RepoFacts>();
  // product slug → repo full name → how it was found
  const found = new Map<string, Map<string, Set<FoundBy>>>();
  // Products with a search that didn't answer: their existing links are left alone this run.
  const failed = new Set<string>();
  const tagged = new Set<string>();
  // Many products share a search (topic:crm, "open source crm"): each one runs once per sync.
  const answered = new Map<string, string[]>();
  const runSearch = async (q: string): Promise<string[] | null> => {
    const known = answered.get(q);
    if (known) return known;
    if (Date.now() >= deadline) return null;
    const res = await gh(`https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${SEARCH_PER_QUERY}`, undefined, search);
    await sleep(2200); // 30 searches a minute
    if (!res.ok) return null;
    const body = (await res.json()) as { items?: SearchItem[]; incomplete_results?: boolean };
    if (body.incomplete_results || !Array.isArray(body.items)) return null;
    const names: string[] = [];
    for (const item of body.items ?? []) {
      const f = factsFromSearchItem(item);
      if (!f) return null;
      seen.set(f.fullName.toLowerCase(), f);
      names.push(f.fullName);
    }
    answered.set(q, names);
    return names;
  };
  for (const name of (await runSearch('topic:antipaywall archived:false fork:false')) ?? []) tagged.add(name);
  for (const p of products) {
    // Out of time: this product isn't searched, so it keeps the links it has.
    if (Date.now() >= deadline) break;
    const byRepo = new Map<string, Set<FoundBy>>();
    for (const q of searchQueries(p)) {
      const how: FoundBy = q.startsWith(`topic:${p.slug}-alternative`) ? 'tag' : q.startsWith('topic:') ? 'topic' : 'search';
      const names = await runSearch(q);
      if (!names) failed.add(p.slug);
      for (const name of names ?? []) {
        const set = byRepo.get(name) ?? new Set();
        set.add(how);
        byRepo.set(name, set);
      }
    }
    found.set(p.slug, byRepo);
    console.log(`${p.slug}: ${byRepo.size} candidates`);
  }
  found.set('', new Map([...tagged].map((n) => [n, new Set<FoundBy>(['tag'])])));
  return { found, failed, seen };
}

/** The products this run searches for, in order. */
async function productsToSearch(db: SupabaseClient | null, products: Product[]): Promise<Product[]> {
  if (!db) return ONLY_NEW ? [] : products;
  const linked = await fetchAllRows<{ product_id: string }>((a, b) => db.from('project_products').select('product_id').order('product_id').order('project_id').range(a, b));
  const ids = must(await db.from('products').select('id, slug'), 'products read') as { id: string; slug: string }[];
  const has = new Set(linked.map((l) => l.product_id));
  const unlinked = new Set(ids.filter((p) => !has.has(p.id)).map((p) => p.slug));
  for (const p of products) if (!ids.some((i) => i.slug === p.slug)) unlinked.add(p.slug);
  const day = Math.floor(Date.now() / (24 * 3600 * 1000));
  const ordered = searchOrder(products, unlinked, day);
  return ONLY_NEW ? ordered.filter((p) => unlinked.has(p.slug)) : ordered;
}

async function contributorsOf(fullName: string): Promise<number | null> {
  const res = await gh(`https://api.github.com/repos/${fullName}/contributors?per_page=1&anon=0`);
  if (!res.ok) return null;
  const last = /[?&]page=(\d+)>; rel="last"/.exec(res.headers.get('link') ?? '');
  if (last) return Number(last[1]);
  const body = (await res.json().catch(() => [])) as unknown[];
  return Array.isArray(body) ? body.length : null;
}

async function saveProjects(db: SupabaseClient, listed: Map<string, RepoFacts>, rejected: { r: RepoFacts; reason: string }[], now: Date) {
  // Projects: listed ones and turned-away ones (with the reason), keyed by GitHub id.
  const rowOf = (r: RepoFacts, ok: boolean, reason: string | null) => ({
    github_id: r.githubId, full_name: r.fullName, owner: r.fullName.split('/')[0], name: r.fullName.split('/')[1], url: r.url,
    description: r.description, homepage: r.homepage, topics: r.topics, license_spdx: r.licenseSpdx, license_name: r.licenseName,
    stars: r.stars, forks: r.forks, open_issues: r.openIssues, help_wanted: r.helpWanted, good_first: r.goodFirst,
    archived: r.archived, pushed_at: r.pushedAt, created_on_github: r.createdAt, latest_release_tag: r.latestReleaseTag,
    latest_release_at: r.latestReleaseAt, synced_at: now.toISOString(), listed: ok, reject_reason: reason,
  });
  const rows = [...[...listed.values()].map((r) => rowOf(r, true, null)), ...rejected.map(({ r, reason }) => rowOf(r, false, reason))];
  const ids = new Map<string, string>();
  for (let i = 0; i < rows.length; i += 200) {
    const batch = rows.slice(i, i + 200);
    // An owner can delete a repository and make a new one with the same name. The old row, with
    // the old GitHub id, still holds the name; it is renamed out of the way and unlisted, so one
    // replaced repository can never stop the whole run.
    const held = must(await db.from('projects').select('id, github_id, full_name').in('full_name', batch.map((r) => r.full_name)), 'projects read') as { id: string; github_id: number; full_name: string }[];
    const idByName = new Map(batch.map((r) => [r.full_name.toLowerCase(), r.github_id]));
    for (const old of held) {
      if (idByName.get(old.full_name.toLowerCase()) === old.github_id) continue;
      must(await db.from('projects').update({ full_name: `${old.full_name}~replaced-${old.github_id}`, listed: false, reject_reason: 'gone' }).eq('id', old.id), 'projects rename');
    }
    let saved: { id: string; full_name: string }[];
    const together = await db.from('projects').upsert(batch, { onConflict: 'github_id' }).select('id, full_name');
    if (!together.error) saved = together.data ?? [];
    else {
      // One row the batch could not save (a name still held another way, say) is skipped and
      // reported; the rest of the run goes on.
      saved = [];
      for (const row of batch) {
        const one = await db.from('projects').upsert(row, { onConflict: 'github_id' }).select('id, full_name');
        if (one.error) console.warn(`  skipped ${row.full_name}: ${one.error.message}`);
        else saved.push(...(one.data ?? []));
      }
    }
    for (const s of saved as { id: string; full_name: string }[]) ids.set(s.full_name.toLowerCase(), s.id);
  }

  const day = now.toISOString().slice(0, 10);
  const snapshots = [...listed.values()].filter((r) => ids.has(r.fullName.toLowerCase())).map((r) => ({ project_id: ids.get(r.fullName.toLowerCase())!, day, stars: r.stars, forks: r.forks }));
  for (let i = 0; i < snapshots.length; i += 500) must(await db.from('project_snapshots').upsert(snapshots.slice(i, i + 500), { onConflict: 'project_id,day' }), 'snapshots');

  return ids;
}

/** Save known issue counts in metadata first. Hydrate an issue list only for a project
 * with open tasks. On a partial answer, preserve its current rows, including on retries. */
async function refreshIssues(
  db: SupabaseClient, projects: Map<string, RepoFacts>, ids: Map<string, string>, deadline: number,
) {
  if (Date.now() >= deadline) return 'help details deferred for time';
  const names: string[] = [];
  const complete = new Map<string, HelpIssue[]>();
  for (const [key, r] of projects) {
    if (r.helpWanted || r.goodFirst) names.push(r.fullName);
    else complete.set(ids.get(key)!, []);
  }
  // Rotate which projects get the first chance if the details budget runs out.
  const order = rotate(names.sort(), Math.floor(Date.now() / DAY));
  const read = await fetchReposResilient(order, TOKEN, graph, fetch, 3000, { deadline });
  for (const r of read.repos) {
    const key = r.fullName.toLowerCase();
    const list = read.issues.get(r.fullName);
    if (projects.get(key)?.githubId === r.githubId && list) complete.set(ids.get(key)!, list);
  }
  // Upsert before removing old rows. No DELETE per project unless an issue actually disappeared.
  const previous = await fetchAllRows<{ project_id: string; number: number }>((a, b) => db
    .from('help_issues').select('project_id, number').order('project_id').order('number').range(a, b));
  const rows = [...complete].flatMap(([project_id, list]) => list.map((i) => ({
    project_id, number: i.number, title: i.title, url: i.url, labels: i.labels, comments: i.comments, updated_at: i.updatedAt,
  })));
  for (let i = 0; i < rows.length; i += 250) {
    must(await db.from('help_issues').upsert(rows.slice(i, i + 250), { onConflict: 'project_id,number' }), 'issues');
  }
  const obsolete = new Map<string, number[]>();
  for (const { project_id, number } of previous) {
    const current = complete.get(project_id);
    if (!current || current.some((i) => i.number === number)) continue;
    const list = obsolete.get(project_id) ?? [];
    list.push(number);
    obsolete.set(project_id, list);
  }
  for (const [id, numbers] of obsolete) {
    if (Date.now() >= deadline + 2 * MINUTE) return 'help cleanup deferred for time';
    must(await db.from('help_issues').delete().eq('project_id', id).in('number', numbers), 'issues prune');
  }
  return `${complete.size}/${projects.size} issue lists current${read.stopped ? ' (' + read.stopped + ')' : ''}`;
}

export async function runSync() {
  if (!TOKEN) throw new Error('GITHUB_TOKEN is required');
  const now = new Date();
  // The workflow has one hour. Leave room after every network phase for persistence.
  const searchUntil = now.getTime() + 35 * MINUTE;
  const readUntil = now.getTime() + 41 * MINUTE;
  const issuesUntil = now.getTime() + 49 * MINUTE;
  const contributorsUntil = now.getTime() + 54 * MINUTE;
  const catalog = loadCatalog();
  const db = DRY ? null : createClient(process.env.SUPABASE_URL ?? '', process.env.SUPABASE_SECRET_KEY ?? '', { auth: { persistSession: false } });
  if (!DRY && (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY)) throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY are required (or pass --dry-run)');

  const run = db ? must(await db.from('sync_log').insert({ kind: 'github' }).select('id').single(), 'sync_log') : null;
  // A finished row with null ok is partial. An untouched row has no finished_at.
  const finish = async (ok: boolean | null, note: string) => {
    console.log(`${ok === null ? 'Partial' : ok ? 'Finished' : 'Stopped'}: ${note}`);
    if (db && run) must(await db.from('sync_log').update({ finished_at: new Date().toISOString(), ok, note }).eq('id', run.id), 'finish log');
  };

  try {
    if (db) await upsertCatalog(db, catalog.products, catalog.topics);

    const manual = catalog.links.filter((l) => l.action === 'add');
    // A completed batch writes its own checkpoint. A rate limit or interrupted Actions
    // runner leaves previously saved chunks intact, and deferred rows retain their old dates.
    const existing = db && !LINKS_ONLY
      ? await fetchAllRows<{ full_name: string }>((a, b) => db.from('projects').select('full_name')
          .eq('listed', true).order('synced_at').order('full_name').range(a, b))
      : [];
    const listed = new Map<string, RepoFacts>();
    const ids = new Map<string, string>();
    let unlisted = 0;
    let rejectedCount = 0;
    let unsaved = 0;
    let read = 0;
    const unavailable: string[] = [];
    const save = async (facts: RepoFacts[], missing: string[]) => {
      const accepted = new Map<string, RepoFacts>();
      const rejected: { r: RepoFacts; reason: string }[] = [];
      for (const r of facts) {
        const verdict = passesFilter(r, catalog.blocklist, now);
        if (verdict.ok) accepted.set(r.fullName.toLowerCase(), r);
        else rejected.push({ r, reason: verdict.reason });
      }
      rejectedCount += rejected.length;
      if (db) {
        const written = await saveProjects(db, accepted, LINKS_ONLY ? [] : rejected, new Date());
        for (const [name, id] of written) ids.set(name, id);
        unsaved += [...accepted.keys(), ...(LINKS_ONLY ? [] : rejected.map(({ r }) => r.fullName.toLowerCase()))]
          .filter((name) => !written.has(name)).length;
        // Only explicit repository-level NOT_FOUND answers enter this list. The exact
        // full_name is safe here because initial reads use the stored spelling.
        if (!LINKS_ONLY && missing.length) {
          const removed = must(await db.from('projects').update({ listed: false, reject_reason: 'gone' })
            .eq('listed', true).in('full_name', missing).select('id'), 'unlist');
          unlisted += removed?.length ?? 0;
        }
      }
      for (const [name, r] of accepted) if (!db || ids.has(name)) listed.set(name, r);
    };
    const first = [...existing.map((r) => r.full_name), ...manual.map((l) => l.project)];
    const attempted = new Set(first.map((name) => name.toLowerCase()));
    const refresh = async (names: string[], phase: string) => {
      const result = await refreshMetadata(names, TOKEN, graph, readUntil, save);
      read += result.read;
      unavailable.push(...result.failed);
      console.log(`${phase}: ${result.read} read, ${result.failed.length} unavailable, ${result.deferred} deferred`);
      if (result.failed.length) console.warn(`Kept previous data for ${result.failed.slice(0, 25).join(', ')}`);
      if (result.stopped) throw new Error(`${phase} ${result.stopped}: ${ids.size} saved, ${result.deferred} deferred`);
    };
    await refresh(first, 'Existing and curated projects');

    // With no searches, every product counts as "not searched", so none of its links are replaced.
    const { found, failed, seen } = LINKS_ONLY
      ? { found: new Map<string, Map<string, Set<FoundBy>>>(), failed: new Set(catalog.products.map((p) => p.slug)), seen: new Map<string, RepoFacts>() }
      : await findCandidates(await productsToSearch(db, catalog.products), Math.min(searchUntil, Date.now() + SEARCH_MS)).then((r) => {
          // Products left out of this run (--only-new) keep their links too.
          for (const p of catalog.products) if (!r.found.has(p.slug)) r.failed.add(p.slug);
          return r;
        });
    const removed = new Set(catalog.links.filter((l) => l.action === 'remove').map((l) => `${l.product}|${l.project.toLowerCase()}`));

    // Judge each search result on what the search already said: the junk filter, then whether it
    // really stands in for the product. Only repos that pass are read in full.
    const names = new Set<string>();
    const productBySlug = new Map(catalog.products.map((p) => [p.slug, p]));
    for (const [slug, byRepo] of found) {
      const p = productBySlug.get(slug);
      const ok = [...byRepo.entries()]
        .map(([n, how]) => ({ n, how, f: listed.get(n.toLowerCase()) ?? seen.get(n.toLowerCase()) }))
        .filter(({ f }) => f && passesFilter(f, catalog.blocklist, now).ok)
        .filter(({ f, how }) => !p || linkSource(f!, p, [...how]) !== null)
        .sort((a, b) => b.f!.stars - a.f!.stars)
        .slice(0, MAX_PER_PRODUCT);
      for (const { n } of ok) if (!attempted.has(n.toLowerCase())) names.add(n);
      // Keep only what passed, so links below are built from the same short list.
      found.set(slug, new Map(ok.map(({ n, how }) => [n, how])));
    }
    await refresh([...names], 'New candidates');

    // product slug → [repo key, source]
    const links: { product: string; repo: string; source: 'topic' | 'search' | 'tag' | 'catalog'; score: number }[] = [];
    for (const p of catalog.products) {
      for (const [name, how] of found.get(p.slug) ?? []) {
        const key = name.toLowerCase();
        const r = listed.get(key);
        if (!r || removed.has(`${p.slug}|${key}`)) continue;
        const source = linkSource(r, p, [...how]);
        if (source) links.push({ product: p.slug, repo: key, source, score: how.size });
      }
    }
    for (const l of manual) if (listed.has(l.project.toLowerCase())) links.push({ product: l.product, repo: l.project.toLowerCase(), source: 'catalog', score: 10 });
    console.log(`${listed.size} listed, ${rejectedCount} turned away, ${links.length} product links`);

    if (!db && unavailable.length) throw new Error(`dry run: ${unavailable.length} unresolved`);
    if (!db) return finish(true, `dry run: ${listed.size} listed, ${rejectedCount} turned away, ${links.length} links`);

    const products = must(await db.from('products').select('id, slug'), 'products read') as { id: string; slug: string }[];
    const productId = new Map(products.map((p) => [p.slug, p.id]));
    const linkRows = dedupeLinks(links
      .filter((l) => productId.has(l.product) && ids.has(l.repo))
      .map((l) => ({ project_id: ids.get(l.repo)!, product_id: productId.get(l.product)!, source: l.source, score: l.score })));
    // Links are rebuilt from this run's searches and links.yml, which is the source of truth for
    // hand-made ones. A product whose searches didn't all answer keeps yesterday's links.
    const fresh = new Set(relinkable(catalog.products.map((p) => p.slug), failed).map((s) => productId.get(s)).filter(Boolean) as string[]);
    const previous = await fetchAllRows<{ project_id: string; product_id: string; source: string }>((a, b) => db
      .from('project_products').select('project_id, product_id, source').order('product_id').order('project_id').range(a, b));
    const curated = new Set(previous.filter((l) => l.source === 'pr').map((l) => `${l.product_id}/${l.project_id}`));
    const keep = linkRows.filter((l) => (fresh.has(l.product_id) || l.source === 'catalog') && !curated.has(`${l.product_id}/${l.project_id}`));
    for (let i = 0; i < keep.length; i += 500) must(await db.from('project_products').upsert(keep.slice(i, i + 500), { onConflict: 'project_id,product_id' }), 'links');
    // Add known-good links even if one repository could not be read. Prune only
    // when every repository in the input set was accounted for and saved.
    for (const [pid, obsolete] of linksToPrune(previous, keep, unsaved || unavailable.length ? new Set() : fresh)) {
      for (let i = 0; i < obsolete.length; i += 100) {
        must(await db.from('project_products').delete().eq('product_id', pid).neq('source', 'pr').in('project_id', obsolete.slice(i, i + 100)), 'unlink');
      }
    }
    if (failed.size && !LINKS_ONLY) console.log(`Kept links for ${failed.size} deferred or incomplete product searches`);

    // Merges proposed in the catalog, applied once each.
    for (const m of catalog.merges) {
      const pair = must(await db.from('ideas').select('id, slug').in('slug', [m.from, m.into]), 'merge ideas') as { id: string; slug: string }[];
      const from = pair.find((p) => p.slug === m.from)?.id;
      const into = pair.find((p) => p.slug === m.into)?.id;
      if (!from || !into) continue;
      const seen = must(await db.from('merge_log').select('id').eq('from_idea', from).eq('into_idea', into).limit(1), 'merge seen') as unknown[];
      if (!seen.length) must(await db.rpc('merge_gap', { p_from: from, p_into: into, p_source: 'pr', p_reason: m.reason, p_by: null }), 'merge');
    }

    // The ideas repo is the source of truth for ideas. The App's events keep the site in step; this
    // re-reads any file whose version differs, in case an event was missed.
    await syncIdeasRepo(db).catch((e) => console.log(`Ideas repo not read: ${e instanceof Error ? e.message : e}`));

    // Which pages search engines may see. Worked out before the slow steps below, so a run that
    // stops at the rate limit still keeps it right.
    const indexed = await markIndexable(db, now);
    const outcome = refreshOutcome(read, unavailable.length, unsaved);
    const ok = outcome === 'complete' ? true : null;
    const pending = unavailable.length ? `${unavailable.length} unavailable, existing links retained. ` : '';
    if (pending) console.warn(`::warning::Partial GitHub refresh. ${pending}Unresolved: ${unavailable.join(', ')}`);
    const summary = `${pending}${listed.size} listed, ${rejectedCount} turned away, ${unlisted} unlisted, ${keep.length} links saved, ${fresh.size} products searched, ${indexed} indexable`;
    // Record the metadata checkpoint before optional enrichment.
    await finish(ok, LINKS_ONLY ? `${pending}links only: ${keep.length} hand-made links, ${indexed} indexable` : summary);
    if (LINKS_ONLY) return;

    const issues = await refreshIssues(db, listed, ids, issuesUntil);
    console.log(issues);

    // Slower details, refreshed on their own schedule. Stopping at the rate limit here is normal:
    // the next run carries on where this one left off.
    let contributorReads = 0;
    try {
      const stale = await fetchAllRows<{ id: string; full_name: string; stars: number; star_points_at: string | null; contributors_at: string | null }>((a, b) =>
        db.from('projects').select('id, full_name, stars, star_points_at, contributors_at').eq('listed', true).order('stars', { ascending: false }).range(a, b));
      // Star history comes from the daily counts saved above (project_snapshots): GitHub no longer
      // lists who starred a repo or when, so there is nothing older to fetch.
      for (const p of stale.filter((p) => !p.contributors_at || now.getTime() - Date.parse(p.contributors_at) > CONTRIBUTOR_REFRESH_DAYS * DAY)) {
        if (Date.now() >= contributorsUntil) break;
        const n = await contributorsOf(p.full_name);
        contributorReads++;
        if (n !== null) must(await db.from('projects').update({ contributors: n, contributors_at: now.toISOString() }).eq('id', p.id), 'contributors');
      }
      await finish(ok, `${summary}, ${issues}, ${contributorReads} contributor counts`);
    } catch (e) {
      if (!(e instanceof RateLimited)) throw e;
      await markIndexable(db, now);
      await finish(ok, `${summary}, ${issues}, ${contributorReads} contributor counts; details stopped at the rate limit`);
    }
  } catch (e) {
    await finish(false, e instanceof Error ? e.message.slice(0, 300) : 'failed');
    throw e;
  }
}

/** Re-reads idea files whose version on GitHub differs from the site's copy. */
async function syncIdeasRepo(db: SupabaseClient): Promise<void> {
  const res = await gh('https://api.github.com/repos/antipaywall/ideas/contents/ideas');
  if (res.status === 404) return; // The repo doesn't exist yet.
  if (!res.ok) throw new Error(`status ${res.status}`);
  const files = ((await res.json()) as { name: string; path: string; sha: string; download_url: string }[]).filter((f) => /^[a-z0-9-]+\.md$/.test(f.name));
  const known = await fetchAllRows<{ repo_path: string | null; repo_sha: string | null }>((a, b) => db.from('ideas').select('repo_path, repo_sha').not('repo_path', 'is', null).order('repo_path').range(a, b));
  const shaOf = new Map(known.map((k) => [k.repo_path, k.repo_sha]));
  let updated = 0;
  for (const f of files) {
    if (shaOf.get(f.path) === f.sha) continue;
    const text = await (await fetch(f.download_url)).text();
    try {
      await applyIdeaFile(db, parseIdeaFile(text, f.path), f.sha);
      updated++;
    } catch {
      console.log(`Skipped ${f.path}: not a valid idea file`);
    }
  }
  console.log(`Ideas repo: ${files.length} files, ${updated} updated`);
}

/** Sets `indexable` on every listed project from its links, the gaps that name it, and its history. */
async function markIndexable(db: SupabaseClient, now: Date): Promise<number> {
  const gapRepos = new Set<string>();
  const ideas = await fetchAllRows<{ existing_repos: { fullName?: string }[] }>((a, b) => db.from('ideas').select('existing_repos').eq('status', 'listed').order('created_at').range(a, b));
  for (const i of ideas) for (const r of i.existing_repos ?? []) if (r.fullName) gapRepos.add(r.fullName.toLowerCase());
  const linkCount = new Map<string, number>();
  const links = await fetchAllRows<{ project_id: string }>((a, b) => db.from('project_products').select('project_id').order('project_id').range(a, b));
  for (const l of links) linkCount.set(l.project_id, (linkCount.get(l.project_id) ?? 0) + 1);
  const projects = await fetchAllRows<{ id: string; full_name: string; stars: number; pushed_at: string; star_points_at: string | null; indexable: boolean }>((a, b) =>
    db.from('projects').select('id, full_name, stars, pushed_at, star_points_at, indexable').eq('listed', true).order('id').range(a, b));
  let count = 0;
  for (const p of projects) {
    const indexable = isIndexable({ productLinks: linkCount.get(p.id) ?? 0, gapLinks: gapRepos.has(p.full_name.toLowerCase()) ? 1 : 0, hasStarPoints: Boolean(p.star_points_at), stars: p.stars, pushedAt: p.pushed_at }, now);
    if (indexable) count++;
    if (indexable !== p.indexable) must(await db.from('projects').update({ indexable }).eq('id', p.id), 'indexable');
  }
  return count;
}

if (import.meta.main) runSync().catch((e) => {
  console.error(e);
  process.exit(1);
});
