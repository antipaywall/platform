import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, expect, it, vi } from 'vitest';
import { cachePublicCatalog } from '../src/lib/publicCatalogCache';

afterEach(() => vi.useRealTimers());

it('coalesces scans, preserves a recent good result on failure, and retries', async () => {
  vi.useFakeTimers();
  const db = {} as SupabaseClient;
  const load = vi.fn().mockResolvedValueOnce(['first']).mockRejectedValueOnce(Error('timeout')).mockResolvedValueOnce(['updated']);
  const read = cachePublicCatalog(load);
  expect(await Promise.all([read(db), read(db)])).toEqual([['first'], ['first']]);
  expect(load).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(300_001);
  expect(await read(db)).toEqual(['first']);
  expect(await read(db)).toEqual(['first']);
  expect(load).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(5001);
  expect(await read(db)).toEqual(['updated']);
});

it('propagates a cold failure during backoff without repeating the scan', async () => {
  const db = {} as SupabaseClient;
  const load = vi.fn().mockRejectedValue(Error('unavailable'));
  const read = cachePublicCatalog(load);
  await expect(read(db)).rejects.toThrow('unavailable');
  await expect(read(db)).rejects.toThrow('unavailable');
  expect(load).toHaveBeenCalledTimes(1);
});
