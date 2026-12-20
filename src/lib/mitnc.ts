// The directory presents public observations, never a determination of legal rights.
// Keep third-party results in a short-lived server cache, separate from the CC0 alternatives catalog.
export const feed = 'https://nagisanzenin.github.io/mitnc-pulse/api/v1.json';
export const source = 'https://github.com/nagisanzenin/mitnc-pulse';
export const perPage = 25;
export const types = { Migrated: 'Switched licenses', Added: 'Added a license', Born: 'Started with MITNC', Unknown: 'History unclear' };
type Change = keyof typeof types;
type Observation = {
  name: string; path: string; head: string; checked: string; stars: number | null; language: string;
  kind: Change; previous: string; date: string | null; commit: string | null;
};
export type Directory = { asOf: string; entries: Observation[]; status: 'snapshot' | 'cached' | 'examples' };

const sha = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
const stamp = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(s) && Number.isFinite(Date.parse(s));
const field = (s: unknown) => typeof s === 'string' && s.length <= 58 ? s : '';

export function parseDirectory(payload: unknown): Directory {
  if (!payload || typeof payload !== 'object' || !('repositories' in payload) || !Array.isArray(payload.repositories)
      || !('updated' in payload) || !stamp(payload.updated)) throw Error('Invalid source');
  const entries: Observation[] = [];
  const seen = new Set<string>();
  for (const r of payload.repositories) {
    if (!r || r.fork !== false || r.stale || r.license !== 'MITNC' || !sha(r.head) || !stamp(r.checked)) continue;
    if (typeof r.name !== 'string' || !/^[a-z0-9-]{1,39}\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i.test(r.name)) continue;
    if (typeof r.path !== 'string' || !/^(?:licen[sc]e|copying)(?:[.-][a-z0-9_.-]{1,60})?$/i.test(r.path)) continue;
    const key = r.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const last = Array.isArray(r.events) ? r.events.at(-1) : null;
    const event = last?.target === 'MITNC' && sha(last.sha) && stamp(last.date) ? last : null;
    const kind = event && Object.hasOwn(types, event.type) ? event.type as Change : 'Unknown';
    entries.push({
      name: r.name, path: r.path, head: r.head, checked: r.checked, language: field(r.language),
      stars: Number.isSafeInteger(r.stars) && r.stars >= 0 ? r.stars : null, kind,
      previous: kind === 'Migrated' ? field(event.previous) : '',
      date: event?.date ?? null, commit: event?.sha ?? null,
    });
  }
  if (!entries.length) throw Error('Empty source');
  return { asOf: payload.updated, entries, status: 'snapshot' };
}

// Independently checked root files. Retain a small, dated reading list if the upstream feed is down.
const examples: Directory = {
  asOf: '2026-12-20', status: 'examples',
  entries: [
    ['fastapi-admin/fastapi-admin', 'd89f3f2b9d0315789118eafad20e733371c5cb17'],
    ['byJoey/cfnew', '17229b54d6682adf2d4e1473d801dd545fd08452'],
    ['first-fluke/oh-my-agent', 'a1f5296cc5a348dfe3ec9481457b3115d74860ac'],
    ['amikai/openings-mcp', 'af2d1126f7b27738da4cbc527266a7d90f764683'],
    ['alesha-pro/llm.asm', '6b0e278048a533e5d140116f80664a0762758928'],
    ['the-shop/mitnc', 'c60939f0d38bcd3368c16680de33d2cf96adb87a'],
  ].map(([name, head]) => ({
    name, head, checked: '2026-12-20', path: 'LICENSE', stars: null, language: '',
    kind: 'Unknown', previous: '', date: null, commit: null,
  })),
};

async function readFeed() {
  const response = await fetch(feed, { redirect: 'error', signal: AbortSignal.timeout(6500) });
  if (!response.ok || !response.body) throw Error('No directory');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let remaining = 24 * 1024 * 1024;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      remaining -= value.length;
      if (remaining < 0) throw Error('Directory too large');
      text += decoder.decode(value, { stream: true });
    }
    return parseDirectory(JSON.parse(text + decoder.decode()));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function directoryCache(load = readFeed) {
  let snapshot: Directory | undefined;
  let pending: Promise<Directory> | undefined;
  let next = 0;
  return async function read(now = Date.now()): Promise<Directory> {
    if (snapshot && now < next) return snapshot;
    if (!pending) {
      pending = load().then(result => {
        next = now + 15 * 60_000;
        snapshot = result;
        return result;
      }).catch(() => {
        next = now + 5 * 60_000;
        snapshot = snapshot && snapshot.status !== 'examples' ? { ...snapshot, status: 'cached' } : examples;
        return snapshot;
      }).finally(() => { pending = undefined; });
    }
    return pending;
  };
}
export const getDirectory = directoryCache();

export function findProjects(entries: Observation[], params: URLSearchParams) {
  const q = (params.get('q') ?? '').trim().slice(0, 120);
  const needle = q.replace(/^https?:\/\/(?:www\.)?github\.com\//i, '').replace(/\.git\/?$/,'').replace(/\/$/,'').toLowerCase();
  const type = params.get('type') || '';
  const kind = Object.hasOwn(types, type) ? type : '';
  const order = ['name', 'recent'].includes(params.get('sort') || '') ? params.get('sort')! : 'stars';
  const matches = entries.filter(r =>
    (!kind || r.kind === kind) &&
    (!needle || [r.name, r.language, r.previous].some(s => s.toLowerCase().includes(needle))));
  matches.sort((a,b) =>
    (order === 'stars' ? (b.stars ?? -1) - (a.stars ?? -1)
      : order === 'recent' ? (b.date || '').localeCompare(a.date || '') : 0) || a.name.localeCompare(b.name));
  const pages = Math.max(1, Math.ceil(matches.length / perPage));
  const page = Math.max(1, Math.min(pages, Math.floor(Number(params.get('page'))) || 1));
  const href = (n: number) => '/licenses/mitnc?' + new URLSearchParams({ q, type: kind, sort: order, page: String(n) }) + '#results';
  return { matches: matches.slice((page-1)*perPage, page*perPage), count: matches.length, q, kind, order, pages, page, href };
}
