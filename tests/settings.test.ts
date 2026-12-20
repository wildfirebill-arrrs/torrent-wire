import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { FeedResponse, SearchResponse, SettingsDto, SettingsUpdateResponse, StatusResponse } from '../shared/types';
import { normalizeReleaseGroup, normalizeReleaseGroups } from '../shared/settings';
import { createApp, type AppContext } from '../server/app';
import { extractReleaseGroup, isReleaseGroupAllowed } from '../server/feed';
import { FeedScheduler } from '../server/scheduler';
import { SecretBox } from '../server/secret-box';
import { DataStore, type RefreshRun } from '../server/store';
import { listenApp, sendJson, sendXml, startStub, waitFor } from './helpers';

const dirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'torrent-wire-settings-'));
  dirs.push(dir);
  return dir;
}

function tempStore(autoRefresh = true): DataStore {
  const store = new DataStore(tempDir(), new SecretBox(randomBytes(32)));
  store.config.settings.autoRefresh = autoRefresh;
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

function emptyRun(trigger: RefreshRun['trigger'], startedAtMs: number): RefreshRun {
  const finished = Date.now();
  return {
    id: `run-${startedAtMs}`,
    trigger,
    startedAt: new Date(startedAtMs).toISOString(),
    finishedAt: new Date(finished).toISOString(),
    durationMs: finished - startedAtMs,
    newCount: 0,
    results: [],
  };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Release group detection and filtering', () => {
  it('reads the trailing group token and ignores codec, source and format suffixes', () => {
    expect(extractReleaseGroup('Dune.Part.Two.2024.2160p.UHD.BluRay.x265-GRP')).toBe('GRP');
    expect(extractReleaseGroup('Show.S01E01.1080p.WEB-DL.x264-NTb')).toBe('NTb');
    expect(extractReleaseGroup('Album.2026.FLAC-GROUP_NAME')).toBe('GROUP_NAME');
    expect(extractReleaseGroup('Movie.2026.1080p.WEB-DL')).toBeNull();
    expect(extractReleaseGroup('Show.S01E02.1080p.x265')).toBeNull();
    expect(extractReleaseGroup('Movie.2026.2160p.REMUX')).toBeNull();
    expect(extractReleaseGroup('Ubuntu.24.04.Desktop.amd64')).toBeNull();
    expect(extractReleaseGroup('Release.With.No.Group')).toBeNull();
    expect(extractReleaseGroup('Release-2026')).toBeNull();
  });

  it('applies all, hide and only modes by group name without case sensitivity', () => {
    const title = 'Dune.Part.Two.2024.2160p.BluRay.x265-GRP';
    const plain = 'Ubuntu.24.04.Desktop.amd64';
    expect(isReleaseGroupAllowed(title, 'all', ['GRP'])).toBe(true);
    expect(isReleaseGroupAllowed(title, 'hide', ['grp'])).toBe(false);
    expect(isReleaseGroupAllowed(plain, 'hide', ['grp'])).toBe(true);
    expect(isReleaseGroupAllowed(title, 'hide', ['NTb'])).toBe(true);
    expect(isReleaseGroupAllowed(title, 'only', ['grp'])).toBe(true);
    expect(isReleaseGroupAllowed(title, 'only', ['NTb'])).toBe(false);
    expect(isReleaseGroupAllowed(plain, 'only', ['GRP'])).toBe(false);
  });

  it('normalizes group input by trimming dashes and dropping duplicates', () => {
    expect(normalizeReleaseGroup('  --NTb ')).toBe('NTb');
    expect(normalizeReleaseGroups(['NTb', '-ntb', 'FLUX', ' flux ', ''])).toEqual(['NTb', 'FLUX']);
  });
});

describe('Settings scheduler behavior', () => {
  it('does not run on a timer when auto refresh is off, but manual refresh still works', async () => {
    const store = tempStore(false);
    const triggers: string[] = [];
    const scheduler = new FeedScheduler(
      store,
      async (trigger, startedAtMs) => {
        triggers.push(trigger);
        const run = emptyRun(trigger, startedAtMs);
        store.state.lastRefreshAt = run.finishedAt;
        return run;
      },
      20,
      () => Date.now(),
    );
    scheduler.start();
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(triggers).toEqual([]);
    expect(store.state.nextRefreshAt).toBeNull();

    await scheduler.trigger('manual');
    expect(triggers).toEqual(['manual']);
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(triggers).toEqual(['manual']);
    expect(store.state.nextRefreshAt).toBeNull();
    scheduler.stop();
  });

  it('arms a timer when auto refresh turns on and clears it when it turns off', async () => {
    const store = tempStore(false);
    let calls = 0;
    const scheduler = new FeedScheduler(
      store,
      async (trigger, startedAtMs) => {
        calls += 1;
        const run = emptyRun(trigger, startedAtMs);
        store.state.lastRefreshAt = run.finishedAt;
        return run;
      },
      20,
      () => Date.now(),
    );
    scheduler.start();
    expect(store.state.nextRefreshAt).toBeNull();

    store.config.settings.autoRefresh = true;
    store.state.lastRefreshAt = new Date().toISOString();
    scheduler.applySettings();
    expect(store.state.nextRefreshAt).not.toBeNull();
    await waitFor(() => calls >= 1, 1000);
    scheduler.stop();
  });

  it('recomputes the next run from the last refresh and the new interval', async () => {
    const store = tempStore(false);
    const scheduler = new FeedScheduler(
      store,
      async (trigger, startedAtMs) => emptyRun(trigger, startedAtMs),
      undefined,
      () => Date.now(),
    );
    scheduler.start();
    expect(store.state.nextRefreshAt).toBeNull();

    const lastMs = Date.now() - 1000;
    store.config.settings.autoRefresh = true;
    store.config.settings.refreshIntervalMinutes = 15;
    store.state.lastRefreshAt = new Date(lastMs).toISOString();
    scheduler.applySettings();
    const nextMs = Date.parse(store.state.nextRefreshAt ?? '');
    expect(Number.isFinite(nextMs)).toBe(true);
    expect(Math.abs(nextMs - (lastMs + 15 * 60_000))).toBeLessThanOrEqual(50);

    store.config.settings.autoRefresh = false;
    scheduler.applySettings();
    expect(store.state.nextRefreshAt).toBeNull();
    scheduler.stop();
  });
});

describe('Settings API', () => {
  const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <channel>
    <title>Settings Stub</title>
    <torznab:response offset="0" total="3" />
    <item>
      <title>Dune.Part.Two.2024.2160p.UHD.BluRay.x265-NTb</title>
      <guid isPermaLink="false">dune-1</guid>
      <link>http://stub.local/torrents/dune.torrent</link>
      <pubDate>Sat, 19 Dec 2026 12:00:00 +0000</pubDate>
      <category>Movies &gt; UHD</category>
      <enclosure url="http://stub.local/torrents/dune.torrent" length="64424509440" type="application/x-bittorrent" />
      <torznab:attr name="category" value="2045" />
      <torznab:attr name="size" value="64424509440" />
      <torznab:attr name="grabs" value="42" />
    </item>
    <item>
      <title>Signal.S01E01.1080p.WEB-DL.x264-FLUX</title>
      <guid isPermaLink="false">signal-1</guid>
      <link>http://stub.local/torrents/signal.torrent</link>
      <pubDate>Sat, 19 Dec 2026 11:00:00 +0000</pubDate>
      <category>TV &gt; HD</category>
      <enclosure url="http://stub.local/torrents/signal.torrent" length="2000000000" type="application/x-bittorrent" />
      <torznab:attr name="category" value="5040" />
      <torznab:attr name="size" value="2000000000" />
      <torznab:attr name="grabs" value="10" />
    </item>
    <item>
      <title>Ubuntu.24.04.LTS.Desktop.amd64</title>
      <guid isPermaLink="false">ubuntu-1</guid>
      <link>http://stub.local/torrents/ubuntu.torrent</link>
      <pubDate>Fri, 18 Dec 2026 08:30:00 +0000</pubDate>
      <category>PC &gt; ISO</category>
      <enclosure url="http://stub.local/torrents/ubuntu.torrent" length="6000000000" type="application/x-bittorrent" />
      <torznab:attr name="category" value="4020" />
      <torznab:attr name="size" value="6000000000" />
      <torznab:attr name="grabs" value="7" />
    </item>
  </channel>
</rss>`;

  async function setup(options: { restartFrom?: { dataDir: string; secretKey: Buffer }; withStub?: boolean } = {}) {
    const localStub = options.withStub
      ? await startStub((req, res) => {
          if (req.method === 'GET' && req.url.pathname === '/api') {
            sendXml(res, 200, RSS);
            return;
          }
          sendJson(res, 404, { error: 'Stub route not found' });
        })
      : null;
    const secretKey = options.restartFrom?.secretKey ?? randomBytes(32);
    const dataDir = options.restartFrom?.dataDir ?? tempDir();
    const ctx: AppContext = createApp({ dataDir, secretKey, staticDir: null });
    const server = await listenApp(ctx.app);
    const cleanup = async (): Promise<void> => {
      await ctx.stop();
      await server.close();
      if (localStub) await localStub.close();
    };
    cleanups.push(cleanup);
    async function call<T>(pathname: string, init: { method?: string; body?: unknown } = {}) {
      const response = await fetch(`${server.url}${pathname}`, {
        method: init.method ?? 'GET',
        headers: init.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
      const text = await response.text();
      let data: unknown = text;
      try {
        data = JSON.parse(text);
      } catch {
        // Keep plain text when the response is not JSON.
      }
      return { status: response.status, data: data as T, text };
    }
    return { ctx, dataDir, secretKey, call, stubUrl: localStub?.url };
  }

  it('saves settings, changes the status interval, filters the feed at once and persists after restart', async () => {
    const client = await setup({ withStub: true });
    const { call, ctx, dataDir, secretKey, stubUrl } = client;

    // Defaults.
    const defaults = await call<SettingsDto>('/api/settings');
    expect(defaults.status).toBe(200);
    expect(defaults.data).toEqual({ autoRefresh: true, refreshIntervalMinutes: 5, releaseGroupMode: 'all', releaseGroups: [] });
    const statusBefore = await call<StatusResponse>('/api/status');
    expect(statusBefore.data.refresh.intervalMs).toBe(300_000);
    expect(statusBefore.data.settings).toEqual(defaults.data);

    // Add an indexer and pull a first edition.
    const indexer = await call('/api/indexers', {
      method: 'POST',
      body: { name: 'Settings Geek', kind: 'torznab', baseUrl: stubUrl, apiPath: '/api', apiKey: 'settings-key-12345678', categories: [2000, 5000] },
    });
    expect(indexer.status).toBe(201);
    const refreshed = await call('/api/refresh', { method: 'POST' });
    expect(refreshed.status).toBe(200);

    const feedAll = await call<FeedResponse>('/api/feed');
    expect(feedAll.data.total).toBe(3);
    expect(feedAll.data.hiddenByGroup).toBe(0);
    expect(feedAll.data.items.map((item) => item.releaseGroup).sort()).toEqual(['FLUX', 'NTb', null].sort());

    // Hide one group: the feed changes without another refresh.
    const hidden = await call<SettingsUpdateResponse>('/api/settings', {
      method: 'PUT',
      body: { releaseGroupMode: 'hide', releaseGroups: ['-ntb', 'NTb'] },
    });
    expect(hidden.status).toBe(200);
    expect(hidden.data.settings).toEqual({ autoRefresh: true, refreshIntervalMinutes: 5, releaseGroupMode: 'hide', releaseGroups: ['ntb'] });
    const feedHidden = await call<FeedResponse>('/api/feed');
    expect(feedHidden.data.total).toBe(2);
    expect(feedHidden.data.hiddenByGroup).toBe(1);
    expect(feedHidden.data.items.some((item) => item.releaseGroup === 'NTb')).toBe(false);

    // Search also reports hidden results and leaves hidden releases out of the items.
    const search = await call<SearchResponse>('/api/search', { method: 'POST', body: { query: 'Dune' } });
    expect(search.status).toBe(200);
    expect(search.data.hiddenByGroup).toBe(1);
    expect(search.data.items.some((item) => item.releaseGroup === 'NTb')).toBe(false);

    // Only listed: keep FLUX, hide the rest.
    const only = await call<SettingsUpdateResponse>('/api/settings', {
      method: 'PUT',
      body: { releaseGroupMode: 'only', releaseGroups: ['FLUX'] },
    });
    expect(only.status).toBe(200);
    const feedOnly = await call<FeedResponse>('/api/feed');
    expect(feedOnly.data.total).toBe(1);
    expect(feedOnly.data.hiddenByGroup).toBe(2);
    expect(feedOnly.data.items[0]!.releaseGroup).toBe('FLUX');

    // Change the interval and turn auto refresh off.
    const updated = await call<SettingsUpdateResponse>('/api/settings', {
      method: 'PUT',
      body: { autoRefresh: false, refreshIntervalMinutes: 15, releaseGroupMode: 'all', releaseGroups: [] },
    });
    expect(updated.status).toBe(200);
    expect(updated.data.settings).toEqual({ autoRefresh: false, refreshIntervalMinutes: 15, releaseGroupMode: 'all', releaseGroups: [] });
    expect(updated.data.status.refresh.intervalMs).toBe(900_000);
    expect(updated.data.status.refresh.nextRefreshAt).toBeNull();
    const statusOff = await call<StatusResponse>('/api/status');
    expect(statusOff.data.settings.autoRefresh).toBe(false);
    expect(statusOff.data.refresh.nextRefreshAt).toBeNull();

    // Saved on disk in plain settings, not as secrets.
    const configFile = JSON.parse(readFileSync(path.join(dataDir, 'config.json'), 'utf8')) as { settings: SettingsDto };
    expect(configFile.settings).toEqual({ autoRefresh: false, refreshIntervalMinutes: 15, releaseGroupMode: 'all', releaseGroups: [] });

    // Manual refresh still works while auto refresh is off and does not arm a timer.
    const manual = await call<{ status: StatusResponse }>('/api/refresh', { method: 'POST' });
    expect(manual.status).toBe(200);
    expect(manual.data.status.refresh.nextRefreshAt).toBeNull();

    // Restart against the same data folder and check persistence.
    await ctx.stop();
    const restarted = await setup({ restartFrom: { dataDir, secretKey } });
    const persisted = await restarted.call<SettingsDto>('/api/settings');
    expect(persisted.data).toEqual({ autoRefresh: false, refreshIntervalMinutes: 15, releaseGroupMode: 'all', releaseGroups: [] });
    const persistedStatus = await restarted.call<StatusResponse>('/api/status');
    expect(persistedStatus.data.refresh.intervalMs).toBe(900_000);
    expect(persistedStatus.data.refresh.nextRefreshAt).toBeNull();
  });

  it('rejects invalid settings with clear messages', async () => {
    const { call } = await setup();
    const badInterval = await call<{ error: string }>('/api/settings', { method: 'PUT', body: { refreshIntervalMinutes: 0 } });
    expect(badInterval.status).toBe(400);
    expect(badInterval.data.error).toMatch(/Refresh interval must be at least 1 minute/i);
    const fractional = await call<{ error: string }>('/api/settings', { method: 'PUT', body: { refreshIntervalMinutes: 2.5 } });
    expect(fractional.status).toBe(400);
    expect(fractional.data.error).toMatch(/whole number/i);
    const badMode = await call<{ error: string }>('/api/settings', { method: 'PUT', body: { releaseGroupMode: 'some' } });
    expect(badMode.status).toBe(400);
    const badGroup = await call<{ error: string }>('/api/settings', { method: 'PUT', body: { releaseGroups: ['bad group!'] } });
    expect(badGroup.status).toBe(400);
    expect(badGroup.data.error).toMatch(/not a valid release group/i);
    const onlyEmpty = await call<{ error: string }>('/api/settings', { method: 'PUT', body: { releaseGroupMode: 'only', releaseGroups: [] } });
    expect(onlyEmpty.status).toBe(400);
    expect(onlyEmpty.data.error).toMatch(/at least one release group/i);
    const tooMany = await call<{ error: string }>('/api/settings', {
      method: 'PUT',
      body: { releaseGroups: Array.from({ length: 51 }, (_, index) => `GRP${index}`) },
    });
    expect(tooMany.status).toBe(400);
    expect(tooMany.data.error).toMatch(/50 release groups or fewer/i);

    // Nothing invalid was saved.
    const current = await call<SettingsDto>('/api/settings');
    expect(current.data).toEqual({ autoRefresh: true, refreshIntervalMinutes: 5, releaseGroupMode: 'all', releaseGroups: [] });
  });
});

afterAll(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
