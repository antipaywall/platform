import type { SupabaseClient } from '@supabase/supabase-js';
import { databaseDeadline } from './databaseFetch';

type Entry<T> = { result: Promise<T>; refreshAfter: number; lastGood?: { value: T; at: number } };

/** Only for public aggregates shared by every visitor. Each warm instance keeps one scan per client. */
export function cachePublicCatalog<T>(load: (db: SupabaseClient) => Promise<T>) {
  const entries = new WeakMap<SupabaseClient, Entry<T>>();
  return (db: SupabaseClient): Promise<T> => {
    const previous = entries.get(db);
    if (previous && Date.now() < previous.refreshAfter) return previous.result;

    // The shared scan has its own deadline. A single homepage timing out must not cancel
    // a scan that other routes are waiting for. Infinity coalesces callers until it settles.
    const result = databaseDeadline.run(AbortSignal.timeout(10_000), () => load(db));
    const entry: Entry<T> = { result, refreshAfter: Infinity, lastGood: previous?.lastGood };
    entries.set(db, entry);
    entry.result = result.then((value) => {
      entry.lastGood = { value, at: Date.now() };
      entry.refreshAfter = Date.now() + 5 * 60_000;
      return value;
    }, (error) => {
      entry.refreshAfter = Date.now() + 5_000;
      if (entry.lastGood && Date.now() - entry.lastGood.at < 15 * 60_000) return entry.lastGood.value;
      throw error;
    });
    return entry.result;
  };
}
