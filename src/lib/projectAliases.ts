import type { SupabaseClient } from '@supabase/supabase-js';

// Both names in each move resolved to the same public GitHub database ID on 2026-12-22.
// These predate the alias trigger. Use IDs so a second move still takes one hop.
const historicIds = new Map<string, number>([
  ['dakkshin/after-effects-mcp', 965232391],
  ['ucs-care-group/mailcraft', 1416150149],
  ['aidlx/ghostscan', 1065631155],
  ['besscroft/picimpact', 781262429],
  ['chen08209/flclash', 678716433],
  ['digitalsamba/claude-code-video-toolkit', 1113327297],
  ['ever-co/ever-demand', 146113277],
  ['ilien-dev/quiron', 1382486279],
  ['inkeep/open-knowledge', 1258203278],
  ['jhlee0409/claude-code-history-viewer', 1010094371],
  ['kgoedecke/doop', 1342943152],
  ['liuzhao1225/youdub-webui', 735872604],
  ['vynect/venom', 270530850],
]);

function validName(name: string): boolean {
  const parts = name.split('/');
  return parts.length === 2 && parts.every((s) => /^[\w.-]{1,100}$/.test(s) && s !== '.' && s !== '..');
}

/** Called only on a profile miss. Resolve one stable ID directly to its current public path. */
export async function projectRedirect(db: SupabaseClient, fullName: string): Promise<string | null> {
  if (!validName(fullName)) return null;
  const key = fullName.toLowerCase();
  const { data: alias, error } = await db.from('project_aliases').select('github_id').eq('old_name', key).maybeSingle();
  // The app can be deployed before the additive migration reaches the database.
  if (error && error.code !== 'PGRST205' && error.code !== '42P01') throw new Error(error.message);
  const githubId = alias ? alias.github_id : historicIds.get(key);
  if (!Number.isSafeInteger(githubId) || githubId <= 0) return null;

  const [occupant, target] = await Promise.all([
    // An old name can be reused, including by a project that's no longer public.
    db.from('projects').select('id').ilike('full_name', key.replace(/_/g, '\\_')).maybeSingle(),
    db.from('projects').select('full_name').eq('github_id', githubId).eq('listed', true).maybeSingle(),
  ]);
  if (occupant.error) throw new Error(occupant.error.message);
  if (target.error) throw new Error(target.error.message);
  const name = target.data?.full_name;
  if (occupant.data || !name || !validName(name) || name.toLowerCase() === key) return null;
  return `/projects/${name}`;
}
