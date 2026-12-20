import { createHmac, randomBytes } from 'node:crypto';
import type { APIRoute } from 'astro';
import { checkLicense, licenseTarget, LicenseCheckError, type LicenseComparison } from '../../lib/licenseCheck';

// Per function instance. No GitHub token, account, stored IP address or database.
// Share concurrent requests for one public project and bound archive reads in flight.
const cache = new Map<string, { at: number; result: LicenseComparison }>();
const inflight = new Map<string, Promise<LicenseComparison>>();
const recent = new Map<string, number[]>();
const salt = randomBytes(32);
const minute = 60_000;

function takeSlot(ip: string, now: number): boolean {
  const key = createHmac('sha256', salt).update(ip).digest('hex');
  for (const [k, times] of recent) if (times[times.length - 1] <= now - minute) recent.delete(k);
  if (recent.size >= 1024 && !recent.has(key)) return false;
  const hits = (recent.get(key) ?? []).filter(t => t > now - minute);
  if (hits.length >= 6) return false;
  recent.set(key, [...hits, now]);
  return true;
}

const json = (body: LicenseComparison | { error: string }, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

export const GET: APIRoute = async (context) => {
  if (context.request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Open the license checker on Antipaywall.' }, 403);
  try {
    const target = licenseTarget(context.url.searchParams.get('q') ?? '');
    const key = JSON.stringify(target);
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && now - cached.at < 15 * minute) return json(cached.result);
    const pending = inflight.get(key);
    if (pending) return json(await pending);
    if (inflight.size >= 3 || !takeSlot(context.clientAddress || 'unknown', now)) {
      return json({ error: 'Too many lookups. Wait a minute and try again.' }, 429);
    }
    const work = checkLicense(target);
    inflight.set(key, work);
    try {
      const result = await work;
      if (cache.size >= 128) cache.delete(cache.keys().next().value!);
      cache.set(key, { at: now, result });
      return json(result);
    } finally {
      inflight.delete(key);
    }
  } catch (error) {
    if (error instanceof LicenseCheckError) return json({ error: error.message }, error.status);
    return json({ error: 'The license checker is temporarily unavailable.' }, 503);
  }
};
