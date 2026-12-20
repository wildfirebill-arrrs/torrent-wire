import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { FEED_INTERVAL_MS, type RefreshTrigger } from '../shared/types';
import { FeedScheduler } from '../server/scheduler';
import { DataStore, type RefreshRun } from '../server/store';
import { SecretBox } from '../server/secret-box';
import { waitFor } from './helpers';

const dirs: string[] = [];

function tempStore(): DataStore {
  const dir = mkdtempSync(path.join(tmpdir(), 'torrent-wire-scheduler-'));
  dirs.push(dir);
  const store = new DataStore(dir, new SecretBox(randomBytes(32)));
  store.config.indexers.push({
    id: 'indexer-1',
    name: 'Test',
    kind: 'torznab',
    baseUrl: 'http://127.0.0.1:1',
    apiPath: '/api',
    apiKey: 'secret-key',
    categories: [],
    feedQuery: '',
    enabled: true,
    prowlarrId: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  return store;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('FeedScheduler', () => {
  it('uses a fixed 5 minute default interval', () => {
    expect(FEED_INTERVAL_MS).toBe(300_000);
  });

  it('runs one refresh at a time, runs on the interval, and schedules the next run after finishing', async () => {
    const store = tempStore();
    let active = 0;
    let maxActive = 0;
    const triggers: RefreshTrigger[] = [];
    const refreshFn = async (trigger: RefreshTrigger, startedAtMs: number): Promise<RefreshRun> => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      triggers.push(trigger);
      await new Promise((resolve) => setTimeout(resolve, 30));
      const finished = Date.now();
      const run: RefreshRun = {
        id: `run-${triggers.length}`,
        trigger,
        startedAt: new Date(startedAtMs).toISOString(),
        finishedAt: new Date(finished).toISOString(),
        durationMs: finished - startedAtMs,
        newCount: 0,
        results: [],
      };
      active -= 1;
      store.state.lastRefreshAt = run.finishedAt;
      store.state.runs.unshift(run);
      return run;
    };

    const scheduler = new FeedScheduler(store, refreshFn, 120, () => Date.now());
    scheduler.start();
    const first = scheduler.trigger('manual');
    const second = scheduler.trigger('manual');
    expect(first).toBe(second);
    await first;
    expect(triggers).toEqual(['startup']);
    expect(scheduler.isRefreshing).toBe(false);

    await waitFor(() => triggers.filter((trigger) => trigger === 'schedule').length >= 1, 1500);
    scheduler.stop();
    await new Promise((resolve) => setTimeout(resolve, 180));

    expect(maxActive).toBe(1);
    expect(triggers[0]).toBe('startup');
    expect(triggers[1]).toBe('schedule');
    expect(triggers.filter((trigger) => trigger === 'schedule')).toHaveLength(1);
    const nextMs = Date.parse(store.state.nextRefreshAt ?? '');
    const lastFinishedMs = Date.parse(store.state.runs[0]!.finishedAt);
    expect(Number.isFinite(nextMs)).toBe(true);
    expect(nextMs).toBeGreaterThan(lastFinishedMs);
    expect(nextMs).toBeLessThanOrEqual(lastFinishedMs + 120 + 10);
    expect(store.state.refreshing).toBe(false);
  });

  it('arms the next cycle when there are no enabled indexers', async () => {
    const store = tempStore();
    store.config.indexers = [];
    let calls = 0;
    const scheduler = new FeedScheduler(store, async () => {
      calls += 1;
      throw new Error('should not run');
    }, 5000, () => Date.now());
    scheduler.start();
    const nextMs = Date.parse(store.state.nextRefreshAt ?? '');
    expect(Number.isFinite(nextMs)).toBe(true);
    expect(nextMs).toBeGreaterThan(Date.now());
    expect(calls).toBe(0);
    scheduler.stop();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(0);
  });
});
