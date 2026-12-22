// Paid products and their pages: "Free, open-source alternatives to X".

import type { SupabaseClient } from '@supabase/supabase-js';
import { cachePublicCatalog } from './publicCatalogCache';
import { dollars } from './format';
import { demandFor } from './gaps';
import { fetchAllRows } from './sync/plan';
import { demandKey, signalsOf, type PayPeriod, type SignalKind } from './signals';

export type Price = { cents: number; period: 'month' | 'year' | 'once' } | null;

export const productTitle = (name: string) => `Free, open-source alternatives to ${name}`;

/** Use the same threshold for the sitemap and the product page's robots tag. */
export function isProductIndexable(hasListedProject: boolean, hasUnmergedIdea: boolean): boolean {
  return hasListedProject || hasUnmergedIdea;
}

export function productDescription(name: string, count: number): string {
  const lead = count > 0 ? `${count} free, open-source alternatives to ${name}` : `Free, open-source alternatives to ${name}`;
  const full = `${lead}, pulled from GitHub, with what people say is still missing.`;
  return full.length <= 160 ? full : `${lead}, pulled from GitHub.`.slice(0, 160);
}

/** A price as a monthly amount, for "saved by switching". One-time prices don't count. */
export function monthlyCents(p: Price): number {
  if (!p) return 0;
  if (p.period === 'month') return p.cents;
  if (p.period === 'year') return Math.round(p.cents / 12);
  return 0;
}

/** List prices change, so the site always says "about". */
export function priceLabel(p: Price): string | null {
  if (!p) return null;
  return `about ${dollars(p.cents)} ${p.period === 'once' ? 'once' : `a ${p.period}`}`;
}

export const priceOf = (row: { price_cents: number | null; price_period: string | null }): Price =>
  row.price_cents != null && row.price_period ? { cents: row.price_cents, period: row.price_period as 'month' | 'year' | 'once' } : null;

export type ProductSummary = { id: string; slug: string; name: string; category: string; blurb: string; price: Price; freeOptions: number; /** Free alternatives we trust (see TRUSTED_SOURCES). */ trustedOptions: number; signals: number; /** Stars of the most-starred free alternative we trust (see TRUSTED_SOURCES); 0 when there is none. */ bestStars: number };

/** Below this many stars, a free alternative exists but few people rely on it yet. */
export const SOLID_STARS = 1000;
/**
 * Every kind of link now needs evidence (see src/lib/sync/link.ts): a hand-picked link with a
 * reason, or a repo that calls itself an alternative to the tool by name or tags itself for it.
 * So every source counts; the list stays so the rule is written down in one place.
 */
export const TRUSTED_SOURCES = ['catalog', 'search', 'tag', 'topic'] as const;

/** A rough monthly cost for ranking, counting a one-time price as spread over two years. */
const rankCents = (p: Price): number => (!p ? 0 : p.period === 'once' ? Math.round(p.cents / 24) : monthlyCents(p));

/**
 * The gaps the platform finds by itself: paid tools with no free alternative that many people
 * rely on. The ones people ask about lead, then the most expensive.
 */
export function findOpenGaps<T extends Pick<ProductSummary, 'bestStars' | 'signals' | 'price'>>(products: T[]): T[] {
  return products
    .filter((p) => p.bestStars < SOLID_STARS)
    .sort((a, b) => b.signals - a.signals || rankCents(b.price) - rankCents(a.price));
}

/** Every product with how many free options are listed for it and how many signals it has. */
async function loadProducts(db: SupabaseClient): Promise<ProductSummary[]> {
  const [products, links, sigs] = await Promise.all([
    db.from('products').select('id, slug, name, category, blurb, price_cents, price_period').order('name'),
    fetchAllRows<{ product_id: string; source: string; projects: unknown }>((a, b) => db.from('project_products').select('product_id, source, projects!inner(listed, stars)').eq('projects.listed', true).order('product_id').order('project_id').range(a, b)),
    fetchAllRows<{ subject_id: string }>((a, b) => db.from('signals').select('subject_id').eq('subject_kind', 'product').order('id').range(a, b)),
  ]);
  if (products.error) throw new Error(products.error.message);
  const free = new Map<string, number>();
  const best = new Map<string, number>();
  const trusted = new Map<string, number>();
  for (const l of links) {
    free.set(l.product_id, (free.get(l.product_id) ?? 0) + 1);
    // "Relied on" counts only matches we trust, the same rule the wall paints by: a broad topic
    // match with many stars is often a different tool.
    if ((TRUSTED_SOURCES as readonly string[]).includes(l.source)) trusted.set(l.product_id, (trusted.get(l.product_id) ?? 0) + 1);
    if ((TRUSTED_SOURCES as readonly string[]).includes(l.source)) best.set(l.product_id, Math.max(best.get(l.product_id) ?? 0, Number((l.projects as any)?.stars ?? (l.projects as any)?.[0]?.stars ?? 0)));
  }
  const sig = new Map<string, number>();
  for (const s of sigs) sig.set(s.subject_id, (sig.get(s.subject_id) ?? 0) + 1);
  return (products.data ?? []).map((p: any) => ({
    id: p.id, slug: p.slug, name: p.name, category: p.category, blurb: p.blurb, price: priceOf(p),
    freeOptions: free.get(p.id) ?? 0, trustedOptions: trusted.get(p.id) ?? 0, signals: sig.get(p.id) ?? 0, bestStars: best.get(p.id) ?? 0,
  }));
}

export const listProducts = cachePublicCatalog(loadProducts);

export type ProjectCard = {
  id: string; fullName: string; name: string; url: string; description: string | null; stars: number;
  license: string | null; pushedAt: string | null; helpWanted: number; users: number; mineUse: boolean; handPicked: boolean;
  contributors: number | null;
};

export type ProductPage = {
  product: { id: string; slug: string; name: string; category: string; blurb: string; price: Price; topics: string[] };
  projects: ProjectCard[];
  missing: { id: string; slug: string; title: string; want: number; hearted: boolean }[];
  issues: { project: string; title: string; url: string; labels: string[]; comments: number }[];
  demand: { use: number; switch: number; pay: number; avgPayMonthCents: number | null };
  mine: Map<SignalKind, { payCents: number | null; payPeriod: PayPeriod | null }>;
  following: boolean;
  followers: number;
  syncedAt: string | null;
};

export function oldestCheck(shown: { id: string }[], rows: { id: string; synced_at?: string }[]): string | null {
  const checks = new Map(rows.map((row) => [row.id, row.synced_at]));
  const times = shown.map(({ id }) => Date.parse(checks.get(id) ?? ''));
  return times.length && times.every(Number.isFinite) ? new Date(Math.min(...times)).toISOString() : null;
}

export async function getProductPage(
  db: SupabaseClient,
  slug: string,
  who: { userId: string | null; personId: string | null; visitor: string | undefined },
): Promise<ProductPage | null> {
  const { data: p, error } = await db.from('products').select('id, slug, name, category, blurb, price_cents, price_period, topics').eq('slug', slug).maybeSingle();
  if (error) throw new Error(error.message);
  if (!p) return null;

  const [links, gapLinks, demandRow, follow, followers] = await Promise.all([
    db.from('project_products').select('source, projects!inner(id, full_name, name, url, description, stars, license_spdx, license_name, pushed_at, help_wanted, contributors, listed, synced_at)').eq('product_id', p.id).eq('projects.listed', true).limit(500),
    db.from('gap_products').select('ideas!inner(id, slug, title, status, merged_into)').eq('product_id', p.id).eq('ideas.status', 'listed').is('ideas.merged_into', null),
    db.rpc('product_demand', { p_id: p.id }),
    who.personId ? db.from('follows').select('follower_id').eq('follower_id', who.personId).eq('subject_kind', 'tool').eq('subject_id', p.id).limit(1) : Promise.resolve({ data: [] }),
    db.from('follows').select('follower_id', { count: 'exact', head: true }).eq('subject_kind', 'tool').eq('subject_id', p.id),
  ]);

  // A failed read cannot tell us whether the page is empty. Let the route return a temporary 503.
  if (links.error) throw new Error(links.error.message);
  if (gapLinks.error) throw new Error(gapLinks.error.message);
  const rows = (links.data as any[]).filter((l) => l.projects).map((l) => ({ ...l.projects, handPicked: l.source === 'catalog' }));
  const ids = rows.map((r) => r.id as string);
  const [useRows, mineProjects, mineProduct, issues] = await Promise.all([
    ids.length ? db.from('signals').select('subject_id, user_id, visitor').eq('subject_kind', 'project').eq('kind', 'use').in('subject_id', ids) : Promise.resolve({ data: [] }),
    signalsOf(db, { userId: who.userId ?? undefined, visitor: who.visitor }, 'project', ids),
    signalsOf(db, { userId: who.userId ?? undefined, visitor: who.visitor }, 'product', [p.id]),
    ids.length ? db.from('help_issues').select('project_id, title, url, labels, comments, updated_at').in('project_id', ids).order('updated_at', { ascending: false }).limit(9) : Promise.resolve({ data: [] }),
  ]);
  const users = new Map<string, Set<string>>();
  for (const u of ((useRows as any).data ?? []) as any[]) {
    const set = users.get(u.subject_id) ?? new Set();
    set.add(demandKey(u.user_id, u.visitor));
    users.set(u.subject_id, set);
  }
  const nameOf = new Map(rows.map((r) => [r.id, r.full_name as string]));
  const projects: ProjectCard[] = rows
    .map((r) => ({
      id: r.id, fullName: r.full_name, name: r.name, url: r.url, description: r.description, stars: r.stars,
      license: r.license_spdx ?? (r.license_name ? 'Own license' : null), pushedAt: r.pushed_at, helpWanted: r.help_wanted, users: users.get(r.id)?.size ?? 0,
      mineUse: mineProjects.get(r.id)?.has('use') ?? false, handPicked: Boolean(r.handPicked), contributors: r.contributors ?? null,
    }))
    // People who use it first, then the well-known alternatives from the catalog, then stars.
    .sort((a, b) => b.users - a.users || Number(b.handPicked) - Number(a.handPicked) || b.stars - a.stars)
    .slice(0, 30);

  const gaps = (gapLinks.data as any[]).map((g) => g.ideas).filter(Boolean);
  const gapDemand = await demandFor(db, gaps.map((g) => g.id));
  let hearted = new Set<string>();
  if (gaps.length && (who.visitor || who.userId)) {
    const h = await db.from('idea_hearts').select('idea_id').in('idea_id', gaps.map((g) => g.id)).or([who.visitor ? `visitor.eq.${who.visitor}` : '', who.userId ? `user_id.eq.${who.userId}` : ''].filter(Boolean).join(','));
    hearted = new Set((h.data ?? []).map((r: any) => r.idea_id));
  }
  const d: any = demandRow.data ?? {};

  return {
    product: { id: p.id, slug: p.slug, name: p.name, category: p.category, blurb: p.blurb, price: priceOf(p), topics: p.topics ?? [] },
    projects,
    missing: gaps
      .map((g) => ({ id: g.id, slug: g.slug, title: g.title, want: gapDemand.get(g.id)?.want ?? 0, hearted: hearted.has(g.id) }))
      .sort((a, b) => b.want - a.want),
    issues: ((issues as any).data ?? []).map((i: any) => ({ project: nameOf.get(i.project_id) ?? '', title: i.title, url: i.url, labels: i.labels ?? [], comments: i.comments })),
    demand: { use: Number(d.use ?? 0), switch: Number(d.switch ?? 0), pay: Number(d.pay ?? 0), avgPayMonthCents: d.avg_pay_cents_month != null ? Number(d.avg_pay_cents_month) : null },
    mine: mineProduct.get(p.id) ?? new Map(),
    following: (((follow as any).data ?? []) as unknown[]).length > 0,
    followers: followers.count ?? 0,
    // A partial sync may leave some linked repositories older than others.
    syncedAt: oldestCheck(projects, rows),
  };
}

export type CategoryPage = {
  name: string;
  slug: string;
  products: (ProductSummary & { top: { name: string; fullName: string; stars: number }[] })[];
};

/**
 * One category of paid tools, each with its best-known free alternatives. The category is found
 * by its address; null when no product is in it.
 */
export async function getCategoryPage(db: SupabaseClient, slug: string, toSlug: (name: string) => string): Promise<CategoryPage | null> {
  const all = await listProducts(db);
  const products = all.filter((p) => toSlug(p.category) === slug);
  if (!products.length) return null;
  const links = await fetchAllRows<{ product_id: string; source: string; projects: any }>((a, b) =>
    db.from('project_products').select('product_id, source, projects!inner(full_name, name, stars, listed)').in('product_id', products.map((p) => p.id)).eq('projects.listed', true).order('product_id').order('project_id').range(a, b));
  const top = new Map<string, { name: string; fullName: string; stars: number }[]>();
  for (const l of links) {
    if (!(TRUSTED_SOURCES as readonly string[]).includes(l.source)) continue;
    const p = Array.isArray(l.projects) ? l.projects[0] : l.projects;
    if (!p) continue;
    top.set(l.product_id, [...(top.get(l.product_id) ?? []), { name: p.name, fullName: p.full_name, stars: Number(p.stars ?? 0) }]);
  }
  return {
    name: products[0].category,
    slug,
    products: products
      .map((p) => ({ ...p, top: (top.get(p.id) ?? []).sort((a, b) => b.stars - a.stars).slice(0, 3) }))
      .sort((a, b) => b.freeOptions - a.freeOptions || a.name.localeCompare(b.name)),
  };
}
