import { AsyncLocalStorage } from 'node:async_hooks';

export const databaseDeadline = new AsyncLocalStorage<AbortSignal>();

/** The shared Supabase clients inherit the deadline of this homepage request only. */
export const databaseFetch: typeof fetch = (input, init) => {
  const signal = databaseDeadline.getStore();
  if (!signal) return fetch(input, init);
  const caller = init?.signal ?? (input instanceof Request ? input.signal : null);
  return fetch(input, { ...init, signal: caller ? AbortSignal.any([caller, signal]) : signal });
};
