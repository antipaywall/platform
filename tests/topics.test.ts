import { describe, expect, it } from 'vitest';
import { starsGained, topicName } from '../src/lib/topics';

const now = new Date('2026-11-12T00:00:00Z');

describe('starsGained', () => {
  it('reads growth over the last 30 days from the points', () => {
    const gained = starsGained([['2026-10-01', 100], ['2026-11-12', 160]], 30, now);
    expect(gained).toBeGreaterThanOrEqual(40);
    expect(gained).toBeLessThanOrEqual(60);
  });
  it('is never negative', () => {
    expect(starsGained([['2026-10-01', 200], ['2026-11-12', 150]], 30, now)).toBe(0);
  });
  it('is zero with one point', () => {
    expect(starsGained([['2026-11-12', 150]], 30, now)).toBe(0);
  });
  it('counts all growth when every point is inside the window', () => {
    expect(starsGained([['2026-11-01', 10], ['2026-11-12', 30]], 30, now)).toBe(20);
  });
});

describe('topicName', () => {
  it('turns a GitHub topic into words', () => {
    expect(topicName('video-conferencing')).toBe('Video conferencing');
    expect(topicName('e-commerce')).toBe('E commerce');
  });
});

it('shares a public topic scan across concurrent and subsequent reads', async () => {
  const { listTopics } = await import('../src/lib/topics');
  const { vi } = await import('vitest');
  const from = vi.fn((table: string) => ({
    select: () => ({
      eq: () => ({
        order: () => table === 'topics'
          ? Promise.resolve({ data: [{ slug: 'forms', name: 'Forms', blurb: '' }] })
          : { range: async () => ({ data: [{ topics: ['forms'] }] }) },
      }),
    }),
  }));
  const db = { from } as unknown as import('@supabase/supabase-js').SupabaseClient;
  const [first, second] = await Promise.all([listTopics(db), listTopics(db)]);
  expect(second).toEqual(first);
  expect((await listTopics(db))[0].count).toBe(1);
  expect(from.mock.calls.map(([table]) => table)).toEqual(['topics', 'projects']);
});
