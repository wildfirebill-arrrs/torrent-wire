import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import type { RefreshResult, RefreshRun, RefreshTrigger } from './store';
import type { TorznabClient } from './torznab';
import type { DataStore, IndexerConfig, IndexerHealth } from './store';
import { makeReleaseId, storedReleaseFromParsed } from './feed';
import { asErrorMessage, redactSecrets } from './errors';

const MAX_RELEASES = 4000;
const MAX_RELEASE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_RUNS = 40;
const FEED_LIMIT = 60;

export class RefreshService {
  constructor(
    private readonly store: DataStore,
    private readonly torznab: TorznabClient,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async run(trigger: RefreshTrigger, startedAtMs: number): Promise<RefreshRun> {
    const startedIso = new Date(startedAtMs).toISOString();
    const indexers = this.store.config.indexers.filter((indexer) => indexer.enabled);
    const results = await Promise.all(indexers.map((indexer) => this.refreshOne(indexer)));
    this.pruneReleases();
    const finishedMs = this.now();
    const run: RefreshRun = {
      id: randomUUID(),
      trigger,
      startedAt: startedIso,
      finishedAt: new Date(finishedMs).toISOString(),
      durationMs: Math.max(0, Math.round(finishedMs - startedAtMs)),
      newCount: results.reduce((total, result) => total + result.added, 0),
      results,
    };
    this.store.state.runs.unshift(run);
    if (this.store.state.runs.length > MAX_RUNS) this.store.state.runs.length = MAX_RUNS;
    this.store.state.lastRefreshAt = run.finishedAt;
    this.store.state.lastRefreshStartedAt = startedIso;
    return run;
  }

  private async refreshOne(indexer: IndexerConfig): Promise<RefreshResult> {
    const startedPerf = performance.now();
    const attemptIso = new Date(this.now()).toISOString();
    const previous = this.store.state.indexerHealth[indexer.id];
    const secrets = [indexer.apiKey];
    try {
      const { releases } = await this.torznab.search(indexer, { limit: FEED_LIMIT });
      const latencyMs = Math.round(performance.now() - startedPerf);
      let added = 0;
      let updated = 0;
      const byId = new Map(this.store.state.releases.map((release) => [release.id, release]));

      for (const parsed of releases) {
        const id = makeReleaseId(indexer.id, parsed.guid);
        const existing = byId.get(id);
        if (existing) {
          existing.guid = parsed.guid;
          existing.title = parsed.title;
          existing.downloadUrl = parsed.downloadUrl;
          existing.publishedAt = parsed.publishedAt;
          existing.lastSeenAt = attemptIso;
          existing.categoryIds = parsed.categoryIds;
          existing.categoryLabel = parsed.categoryLabel;
          existing.sizeBytes = parsed.sizeBytes;
          existing.seeders = parsed.seeders;
          existing.leechers = parsed.leechers;
          existing.files = parsed.files;
          existing.detailsUrl = parsed.detailsUrl;
          updated += 1;
        } else {
          const stored = storedReleaseFromParsed(indexer.id, parsed, attemptIso);
          this.store.state.releases.push(stored);
          byId.set(stored.id, stored);
          added += 1;
        }
      }

      const health: IndexerHealth = {
        ok: true,
        lastAttemptAt: attemptIso,
        lastSuccessAt: new Date(this.now()).toISOString(),
        lastError: null,
        lastCount: releases.length,
        latencyMs,
      };
      this.store.state.indexerHealth[indexer.id] = health;
      return {
        indexerId: indexer.id,
        indexerName: indexer.name,
        ok: true,
        found: releases.length,
        added,
        updated,
        durationMs: latencyMs,
        error: null,
      };
    } catch (error) {
      const durationMs = Math.round(performance.now() - startedPerf);
      const message = redactSecrets(asErrorMessage(error), secrets);
      const health: IndexerHealth = {
        ok: false,
        lastAttemptAt: attemptIso,
        lastSuccessAt: previous?.lastSuccessAt ?? null,
        lastError: message,
        lastCount: previous?.lastCount ?? null,
        latencyMs: durationMs,
      };
      this.store.state.indexerHealth[indexer.id] = health;
      return {
        indexerId: indexer.id,
        indexerName: indexer.name,
        ok: false,
        found: 0,
        added: 0,
        updated: 0,
        durationMs,
        error: message,
      };
    }
  }

  pruneReleases(): void {
    const now = this.now();
    const cutoff = now - MAX_RELEASE_AGE_MS;
    const kept = this.store.state.releases.filter((release) => {
      const seen = Date.parse(release.lastSeenAt);
      const first = Date.parse(release.firstSeenAt);
      const stamp = Number.isFinite(seen) ? seen : Number.isFinite(first) ? first : now;
      return stamp >= cutoff;
    });
    kept.sort((a, b) => {
      const aSeen = Date.parse(a.lastSeenAt) || 0;
      const bSeen = Date.parse(b.lastSeenAt) || 0;
      return bSeen - aSeen;
    });
    this.store.state.releases = kept.slice(0, MAX_RELEASES);
  }
}
