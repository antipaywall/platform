import { afterEach, expect, it, vi } from 'vitest';
import { databaseFetch } from '../src/lib/databaseFetch';
import { renderHomepage } from '../src/lib/homepageAvailability';

afterEach(() => vi.unstubAllGlobals());

it('returns the original response when rendering succeeds', async () => {
  const response = new Response('directory');
  expect(await renderHomepage(async () => response)).toBe(response);
});

it('serves the fallback and cancels only the stalled homepage request', async () => {
  let stalled: AbortSignal | undefined;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/slow')) {
      stalled = init?.signal ?? undefined;
      return new Promise<Response>((_, reject) =>
        stalled?.addEventListener('abort', () => reject(stalled?.reason), { once: true }),
      );
    }
    expect(init?.signal).toBeUndefined();
    return new Response('ok');
  }));

  const slow = renderHomepage(() => databaseFetch('https://example.test/slow'), 25);
  expect(await (await databaseFetch('https://example.test/fast')).text()).toBe('ok');
  const response = await slow;
  expect(response.status).toBe(503);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(await response.text()).toContain('Browse the catalog on GitHub');
  expect(stalled?.aborted).toBe(true);
});
