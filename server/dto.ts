import type {
  DownloaderDto,
  HealthDto,
  IndexerDto,
  ProwlarrConfigDto,
  RefreshRunDto,
  SendRecordDto,
  SettingsDto,
  StatusResponse,
} from '../shared/types';
import type { DataStore, DownloaderConfig, IndexerConfig, RefreshRun, SendRecord } from './store';
import { emptyHealth } from './store';

export type FetchLike = typeof fetch;

export function healthFor(health: HealthDto | undefined): HealthDto {
  return health ? { ...health } : emptyHealth();
}

export function secretHint(secret: string): string | null {
  if (!secret) return null;
  return secret.length >= 8 ? `••••${secret.slice(-4)}` : '••••';
}

export function indexerToDto(indexer: IndexerConfig, health?: HealthDto): IndexerDto {
  return {
    id: indexer.id,
    name: indexer.name,
    kind: indexer.kind,
    baseUrl: indexer.baseUrl,
    apiPath: indexer.apiPath,
    categories: [...indexer.categories],
    feedQuery: indexer.feedQuery,
    enabled: indexer.enabled,
    hasApiKey: Boolean(indexer.apiKey),
    apiKeyHint: secretHint(indexer.apiKey),
    prowlarrId: indexer.prowlarrId,
    createdAt: indexer.createdAt,
    updatedAt: indexer.updatedAt,
    health: healthFor(health),
  };
}

export function downloaderToDto(downloader: DownloaderConfig, health?: HealthDto): DownloaderDto {
  return {
    id: downloader.id,
    name: downloader.name,
    type: downloader.type,
    url: downloader.url,
    username: downloader.username,
    quiInstanceId: downloader.quiInstanceId ?? null,
    quiInstanceName: downloader.quiInstanceName ?? '',
    category: downloader.category,
    categoryDefaults: {
      byIndexer: { ...(downloader.categoryDefaults?.byIndexer ?? {}) },
      byMediaType: { ...(downloader.categoryDefaults?.byMediaType ?? {}) },
    },
    enabled: downloader.enabled,
    hasPassword: Boolean(downloader.password),
    createdAt: downloader.createdAt,
    updatedAt: downloader.updatedAt,
    health: healthFor(health),
  };
}

export function prowlarrToDto(store: DataStore): ProwlarrConfigDto {
  const { url, apiKey } = store.config.prowlarr;
  return {
    configured: Boolean(url && apiKey),
    url,
    hasApiKey: Boolean(apiKey),
    apiKeyHint: secretHint(apiKey),
  };
}

export function runToDto(run: RefreshRun): RefreshRunDto {
  return {
    id: run.id,
    trigger: run.trigger,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.durationMs,
    newCount: run.newCount,
    results: run.results.map((result) => ({ ...result })),
  };
}

export function sendToDto(record: SendRecord): SendRecordDto {
  return { ...record };
}

export function settingsToDto(store: DataStore): SettingsDto {
  const settings = store.config.settings;
  return {
    autoRefresh: settings.autoRefresh,
    refreshIntervalMinutes: settings.refreshIntervalMinutes,
    releaseGroupMode: settings.releaseGroupMode,
    releaseGroups: [...settings.releaseGroups],
  };
}

export function statusFor(store: DataStore): StatusResponse {
  const settings = settingsToDto(store);
  const intervalMs = settings.refreshIntervalMinutes * 60_000;
  const enabledIndexers = store.config.indexers.filter((indexer) => indexer.enabled);
  let healthy = 0;
  let failing = 0;
  let unchecked = 0;
  for (const indexer of store.config.indexers) {
    const health = store.state.indexerHealth[indexer.id];
    if (!health || health.ok === null) unchecked += 1;
    else if (health.ok) healthy += 1;
    else failing += 1;
  }
  const enabledIds = new Set(store.config.indexers.map((indexer) => indexer.id));
  const releases = store.state.releases.filter((release) => enabledIds.has(release.indexerId)).length;
  const lastRun = store.state.runs[0];
  return {
    indexers: {
      total: store.config.indexers.length,
      enabled: enabledIndexers.length,
      healthy,
      failing,
      unchecked,
    },
    downloaders: {
      total: store.config.downloaders.length,
      enabled: store.config.downloaders.filter((downloader) => downloader.enabled).length,
    },
    refresh: {
      refreshing: store.state.refreshing,
      lastRefreshAt: store.state.lastRefreshAt,
      nextRefreshAt: settings.autoRefresh ? store.state.nextRefreshAt : null,
      intervalMs,
      releases,
      lastRun: lastRun ? runToDto(lastRun) : null,
    },
    prowlarr: {
      configured: Boolean(store.config.prowlarr.url && store.config.prowlarr.apiKey),
    },
    settings,
  };
}
