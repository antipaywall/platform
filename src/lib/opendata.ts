// The open data: everything that decides what the directory shows, free to download (CC0), so
// anyone could rerun the matching, check our work, or carry the whole thing on without us.
// Gaps go out without anything about who posted or backed them.

import { categorySlug } from './seo';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demandFor } from './gaps';
import { isProductIndexable } from './products';
import { fetchAllRows } from './sync/plan';

export const OPEN_FILES = ['products', 'topics', 'projects', 'gaps', 'merges'] as const;
export type OpenFile = (typeof OPEN_FILES)[number];

export function publicGap(row: { slug: string; title: string; pitch: string; missing: string; build_status: string; words: string[]; created_at: string }, demand: { want: number } | undefined, mergedIntoSlug: string | null, products: string[]) {
  return {
    slug: row.slug, title: row.title, pitch: row.pitch, missing: row.missing, build_status: row.build_status,
    want: demand?.want ?? 0, merged_into_slug: mergedIntoSlug, products, words: row.words ?? [], created_at: row.created_at,
  };
}

const STATIC = ['/research', '/research/anthropic', '/research/license-changes', '/licenses/mitnc', '/tools/license-check', '/about', '/wall', '/help-build', '/first-contribution', '/open-source-ready', '/explore', '/', '/free-alternatives', '/topics', '/hackathon', '/hackathon/about', '/hackathon/join', '/hackathon/join/build', '/hackathon/join/panel', '/hackathon/join/organize', '/ideas', '/hackathon/pool', '/hackathon/fund', '/hackathon/sponsor', '/builders', '/hackathon/rules', '/hackathon/faq', '/privacy', '/terms'];

export function sitemapPaths(d: { products: string[]; categories?: string[]; topics: { slug: string; tracked: boolean }[]; projects: { full_name: string; indexable: boolean }[]; gaps: string[] }): string[] {
  return [
    ...STATIC,
    ...(d.categories ?? []).map((s) => `/free-alternatives/category/${s}`),
    ...d.products.map((s) => `/free-alternatives/${s}`),
    ...d.topics.filter((t) => t.tracked).map((t) => `/topics/${t.slug}`),
    ...d.projects.filter((p) => p.indexable).map((p) => `/projects/${p.full_name}`),
    ...d.gaps.map((s) => `/ideas/${s}`),
  ];
}

export async function openData(db: SupabaseClient, file: OpenFile): Promise<unknown[]> {
  if (file === 'products') {
    const { data, error } = await db.from('products').select('slug, name, category, price_cents, price_period, words, topics, search_terms, aliases, excludes, blurb').order('slug');
    if (error) throw new Error(error.message);
    return data ?? [];
  }
  if (file === 'topics') {
    const { data, error } = await db.from('topics').select('slug, name, blurb, tracked').order('slug');
    if (error) throw new Error(error.message);
    return data ?? [];
  }
  if (file === 'projects') {
    const data = await fetchAllRows<any>((a, b) => db
      .from('projects')
      .select('full_name, url, description, homepage, topics, license_spdx, stars, forks, open_issues, help_wanted, good_first, contributors, pushed_at, created_on_github, latest_release_tag, star_points, project_products(source, products(slug))')
      .eq('listed', true)
      .order('stars', { ascending: false })
      .order('full_name')
      .range(a, b));
    return data.map((p: any) => {
      const { project_products, ...rest } = p;
      return { ...rest, products: (project_products ?? []).map((l: any) => ({ slug: l.products?.slug, source: l.source })).filter((l: any) => l.slug) };
    });
  }
  if (file === 'gaps') {
    const rows = await fetchAllRows<any>((a, b) => db.from('ideas').select('id, slug, title, pitch, missing, build_status, words, created_at, merged_into, gap_products(products(slug))').eq('status', 'listed').order('created_at').order('id').range(a, b));
    const slugOf = new Map(rows.map((r) => [r.id, r.slug]));
    const demand = await demandFor(db, rows.map((r) => r.id));
    return rows.map((r) => publicGap(r, demand.get(r.id), r.merged_into ? slugOf.get(r.merged_into) ?? null : null, (r.gap_products ?? []).map((g: any) => g.products?.slug).filter(Boolean)));
  }
  const { data, error } = await db.from('merge_log').select('source, reason, created_at, undone_at, from:from_idea(slug), into:into_idea(slug)').order('created_at');
  if (error) throw new Error(error.message);
  return (data ?? []).map((m: any) => ({ from: m.from?.slug, into: m.into?.slug, source: m.source, reason: m.reason, created_at: m.created_at, undone_at: m.undone_at }));
}

export async function sitemapData(db: SupabaseClient) {
  // Scan links in batches. A listed alternative can be useful on a product page even when
  // its own project page isn't indexable, so don't infer product coverage from the project URLs.
  const [products, projectLinks, gapLinks, topics, projects, gaps, builders] = await Promise.all([
    fetchAllRows<{ id: string; slug: string; category: string }>((a, b) =>
      db.from('products').select('id, slug, category').order('slug').range(a, b)),
    fetchAllRows<{ product_id: string }>((a, b) =>
      db.from('project_products').select('product_id, projects!inner(listed)').eq('projects.listed', true)
        .order('product_id').order('project_id').range(a, b)),
    fetchAllRows<{ product_id: string }>((a, b) =>
      db.from('gap_products').select('product_id, ideas!inner(status, merged_into)').eq('ideas.status', 'listed').is('ideas.merged_into', null)
        .order('product_id').order('idea_id').range(a, b)),
    fetchAllRows<{ slug: string; tracked: boolean }>((a, b) =>
      db.from('topics').select('slug, tracked').order('slug').range(a, b)),
    fetchAllRows<{ full_name: string; indexable: boolean }>((a, b) => db.from('projects').select('full_name, indexable').eq('listed', true).eq('indexable', true).order('full_name').range(a, b)),
    fetchAllRows<{ slug: string }>((a, b) => db.from('ideas').select('slug').eq('status', 'listed').is('merged_into', null).order('slug').range(a, b)),
    fetchAllRows<{ handle: string; username: string | null; provider: string }>((a, b) =>
      db.from('people').select('handle, username, provider').eq('is_builder', true).order('id').range(a, b)),
  ]);
  const withProject = new Set(projectLinks.map((l) => l.product_id));
  const withGap = new Set(gapLinks.map((l) => l.product_id));
  return {
    products: products.filter((p) => isProductIndexable(withProject.has(p.id), withGap.has(p.id))).map((p) => p.slug),
    // "Other" is not a kind of software anyone searches for, so its page stays out.
    categories: [...new Set(products.filter((p) => p.category && p.category !== 'Other').map((p) => categorySlug(p.category)))],
    topics,
    projects,
    gaps: gaps.map((g) => g.slug),
    builders,
  };
}
