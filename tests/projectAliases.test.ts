import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { projectRedirect } from '../src/lib/projectAliases';

type Project = { github_id: number; full_name: string; listed: boolean };
const project = (github_id: number, full_name: string, listed = true) => ({ github_id, full_name, listed });

// Exercise the Supabase query filters without connecting to a database.
function catalog(projects: Project[], aliases: Record<string, number | null> = {}, failure?: string) {
  return createClient('https://example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (url) => {
        const { pathname, searchParams: params } = new URL(String(url));
        if (pathname.endsWith('/project_aliases')) {
          if (failure) return Response.json({ code: failure, message: 'alias query failed' }, { status: 404 });
          const name = params.get('old_name')?.slice(3) ?? '';
          return Response.json(Object.hasOwn(aliases, name) ? [{ github_id: aliases[name] }] : []);
        }
        if (!pathname.endsWith('/projects')) throw new Error('Unexpected query');
        return Response.json(projects.filter((p) => {
          if (params.has('full_name')) return params.get('full_name') === 'ilike.' + p.full_name.toLowerCase().replace(/_/g, '\\_');
          return params.get('github_id') === 'eq.' + p.github_id && params.get('listed') === 'eq.' + p.listed;
        }));
      },
    },
  });
}

describe('project redirects', () => {
  const original = 'inkeep/open-knowledge';
  const moved = project(1258203278, 'inkeep/openknowledge');

  it.each([undefined, 'PGRST205', '42P01'])('recognizes historic names during a rolling migration (%s)', async (error) => {
    expect(await projectRedirect(catalog([moved], {}, error), original.toUpperCase())).toBe('/projects/inkeep/openknowledge');
  });

  it('resolves any number of moves in one hop, including a later transfer of a historic project', async () => {
    const db = catalog([project(moved.github_id, 'Other/Current')], { 'inkeep/openknowledge': moved.github_id });
    expect(await projectRedirect(db, original)).toBe('/projects/Other/Current');
    expect(await projectRedirect(db, moved.full_name)).toBe('/projects/Other/Current');
  });

  it('prefers the most recent owner of a reused name and respects a retired alias', async () => {
    const projects = [moved, project(9, 'Someone/Fork')];
    expect(await projectRedirect(catalog(projects, { [original]: 9 }), original)).toBe('/projects/Someone/Fork');
    expect(await projectRedirect(catalog(projects, { [original]: null }), original)).toBeNull();
  });

  it.each([true, false])('never redirects a currently occupied name (listed=%s)', async (listed) => {
    const db = catalog([project(1, 'New/Name'), project(2, 'Old/Repo_Name', listed)], { 'old/repo_name': 1 });
    expect(await projectRedirect(db, 'old/Repo_Name')).toBeNull();
  });

  it('ignores unknown sources, missing targets and targets that are no longer listed', async () => {
    expect(await projectRedirect(catalog([moved]), 'unknown/name')).toBeNull();
    expect(await projectRedirect(catalog([]), original)).toBeNull();
    expect(await projectRedirect(catalog([{ ...moved, listed: false }]), original)).toBeNull();
  });

  it.each(['Other/..', './Repo', '//external.test', 'old/name~replaced-1', 'foo/bar?other', 'foo/bar/baz', original])('rejects invalid or circular targets (%s)', async (full_name) => {
    expect(await projectRedirect(catalog([{ ...moved, full_name }]), original)).toBeNull();
  });

  it('propagates real database failures for a retryable page response', async () => {
    await expect(projectRedirect(catalog([moved], {}, '57014'), original)).rejects.toThrow('alias query failed');
  });
});
