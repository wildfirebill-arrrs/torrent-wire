import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FEED_INTERVAL_MS } from '../shared/types';
import type { DownloaderCategoryDefaults, HealthDto, IndexerKind, DownloaderType, RefreshTrigger, RefreshRunDto, ReleaseGroupMode, SendRecordDto, SendStatus, SendTransfer, SettingsDto } from '../shared/types';
import { DEFAULT_REFRESH_INTERVAL_MINUTES, defaultSettings, isValidRefreshIntervalMinutes, isValidReleaseGroup, normalizeReleaseGroup, normalizeReleaseGroups } from '../shared/settings';
import { SecretBox } from './secret-box';

export interface IndexerConfig {
  id: string;
  name: string;
  kind: IndexerKind;
  baseUrl: string;
  apiPath: string;
  apiKey: string;
  categories: number[];
  feedQuery: string;
  enabled: boolean;
  prowlarrId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface DownloaderConfig {
  id: string;
  name: string;
  type: DownloaderType;
  url: string;
  username: string;
  password: string;
  /** The qBittorrent instance ID behind qui. Null for other client types. */
  quiInstanceId: number | null;
  quiInstanceName: string;
  category: string;
  categoryDefaults: DownloaderCategoryDefaults;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProwlarrConfig {
  url: string;
  apiKey: string;
}

export interface AppConfig {
  version: 1;
  indexers: IndexerConfig[];
  downloaders: DownloaderConfig[];
  prowlarr: ProwlarrConfig;
  settings: SettingsDto;
}

export interface StoredRelease {
  id: string;
  indexerId: string;
  guid: string;
  title: string;
  /** An HTTP(S) .torrent URL or a magnet URI. Encrypted on disk. */
  downloadUrl: string;
  publishedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  categoryIds: number[];
  categoryLabel: string | null;
  sizeBytes: number | null;
  seeders: number | null;
  leechers: number | null;
  files: number | null;
  detailsUrl: string | null;
}

export interface IndexerHealth extends HealthDto {}

export interface RefreshResult {
  indexerId: string;
  indexerName: string;
  ok: boolean;
  found: number;
  added: number;
  updated: number;
  durationMs: number;
  error: string | null;
}

export interface RefreshRun {
  id: string;
  trigger: RefreshTrigger;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  newCount: number;
  results: RefreshResult[];
}

export interface SendRecord {
  id: string;
  createdAt: string;
  title: string;
  indexerId: string;
  indexerName: string;
  downloaderId: string;
  downloaderName: string;
  downloaderType: DownloaderType;
  category: string | null;
  status: SendStatus;
  transfer: SendTransfer | null;
  remoteId: string | null;
  durationMs: number;
  error: string | null;
}

export interface StoredState {
  version: 1;
  releases: StoredRelease[];
  lastRefreshAt: string | null;
  lastRefreshStartedAt: string | null;
  nextRefreshAt: string | null;
  refreshing: boolean;
  runs: RefreshRun[];
  sends: SendRecord[];
  indexerHealth: Record<string, IndexerHealth>;
  downloaderHealth: Record<string, IndexerHealth>;
}

export const emptyHealth = (): IndexerHealth => ({
  ok: null,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastError: null,
  lastCount: null,
  latencyMs: null,
});

function defaultConfig(): AppConfig {
  return {
    version: 1,
    indexers: [],
    downloaders: [],
    prowlarr: { url: '', apiKey: '' },
    settings: defaultSettings(),
  };
}

function loadSettings(raw: unknown): SettingsDto {
  const base = defaultSettings();
  if (!raw || typeof raw !== 'object') return base;
  const value = raw as Partial<SettingsDto>;
  const mode: ReleaseGroupMode = value.releaseGroupMode === 'hide' || value.releaseGroupMode === 'only' || value.releaseGroupMode === 'all' ? value.releaseGroupMode : base.releaseGroupMode;
  const minutes =
    typeof value.refreshIntervalMinutes === 'number' && isValidRefreshIntervalMinutes(value.refreshIntervalMinutes)
      ? Math.round(value.refreshIntervalMinutes)
      : DEFAULT_REFRESH_INTERVAL_MINUTES;
  const rawGroups = Array.isArray(value.releaseGroups)
    ? value.releaseGroups.filter((group): group is string => typeof group === 'string' && isValidReleaseGroup(normalizeReleaseGroup(group)))
    : [];
  const releaseGroups = normalizeReleaseGroups(rawGroups);
  return {
    autoRefresh: typeof value.autoRefresh === 'boolean' ? value.autoRefresh : base.autoRefresh,
    refreshIntervalMinutes: minutes,
    releaseGroupMode: mode === 'only' && releaseGroups.length === 0 ? 'all' : mode,
    releaseGroups,
  };
}

function loadCategoryDefaults(raw: unknown): DownloaderCategoryDefaults {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as DownloaderCategoryDefaults) : {};
  const clean = (input: unknown): Record<string, string> => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
    const result: Record<string, string> = {};
    for (const [key, entry] of Object.entries(input as Record<string, unknown>)) {
      if (typeof entry !== 'string') continue;
      const category = entry.trim();
      if (!category || category.length > 80) continue;
      result[key] = category;
    }
    return result;
  };
  return { byIndexer: clean(value.byIndexer), byMediaType: clean(value.byMediaType) };
}

function defaultState(): StoredState {
  return {
    version: 1,
    releases: [],
    lastRefreshAt: null,
    lastRefreshStartedAt: null,
    nextRefreshAt: null,
    refreshing: false,
    runs: [],
    sends: [],
    indexerHealth: {},
    downloaderHealth: {},
  };
}

export function makeId(): string {
  return randomUUID();
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  renameSync(tmp, filePath);
}

/**
 * Local JSON persistence. Secrets and torrent download URLs are encrypted on disk.
 * The in-memory config is decrypted for use by the server; credentials never go to the browser.
 */
export class DataStore {
  readonly dataDir: string;
  readonly box: SecretBox;
  config: AppConfig;
  state: StoredState;
  private writeChain: Promise<void> = Promise.resolve();
  private readonly configPath: string;
  private readonly statePath: string;

  constructor(dataDir: string, box?: SecretBox) {
    this.dataDir = dataDir;
    mkdirSync(dataDir, { recursive: true });
    this.box = box ?? SecretBox.loadOrCreate(dataDir);
    this.configPath = path.join(dataDir, 'config.json');
    this.statePath = path.join(dataDir, 'state.json');
    this.config = this.loadConfig();
    this.state = this.loadState();
  }

  private loadConfig(): AppConfig {
    if (!existsSync(this.configPath)) return defaultConfig();
    const raw = JSON.parse(readFileSync(this.configPath, 'utf8')) as Partial<AppConfig>;
    const base = defaultConfig();
    const config: AppConfig = {
      version: 1,
      indexers: Array.isArray(raw.indexers) ? raw.indexers : [],
      downloaders: Array.isArray(raw.downloaders) ? raw.downloaders : [],
      prowlarr: { ...base.prowlarr, ...(raw.prowlarr ?? {}) },
      settings: loadSettings(raw.settings),
    };
    for (const indexer of config.indexers) {
      indexer.apiKey = this.box.open(indexer.apiKey);
      indexer.categories = Array.isArray(indexer.categories) ? indexer.categories : [];
      indexer.feedQuery = indexer.feedQuery ?? '';
      indexer.apiPath = indexer.apiPath || '/api';
    }
    for (const downloader of config.downloaders) {
      downloader.password = this.box.open(downloader.password);
      downloader.username = downloader.username ?? '';
      const instanceId = downloader.quiInstanceId;
      downloader.quiInstanceId =
        downloader.type === 'qui' && typeof instanceId === 'number' && Number.isInteger(instanceId) && instanceId > 0 ? instanceId : null;
      downloader.quiInstanceName =
        downloader.type === 'qui' && typeof downloader.quiInstanceName === 'string' ? downloader.quiInstanceName.trim().slice(0, 100) : '';
      downloader.category = downloader.category ?? '';
      downloader.categoryDefaults = loadCategoryDefaults(downloader.categoryDefaults);
    }
    config.prowlarr.apiKey = this.box.open(config.prowlarr.apiKey);
    return config;
  }

  private loadState(): StoredState {
    if (!existsSync(this.statePath)) return defaultState();
    const raw = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<StoredState>;
    const state: StoredState = { ...defaultState(), ...raw, version: 1 };
    state.releases = (Array.isArray(raw.releases) ? raw.releases : []).map((release) => ({
      ...release,
      downloadUrl: this.box.open(release.downloadUrl),
      seeders: release.seeders ?? null,
      leechers: release.leechers ?? null,
    }));
    state.runs = Array.isArray(raw.runs) ? raw.runs : [];
    state.sends = Array.isArray(raw.sends) ? raw.sends : [];
    state.indexerHealth = raw.indexerHealth ?? {};
    state.downloaderHealth = raw.downloaderHealth ?? {};
    // A refresh cannot survive a restart.
    state.refreshing = false;
    return state;
  }

  saveConfig(): Promise<void> {
    const snapshot = structuredClone(this.config);
    for (const indexer of snapshot.indexers) {
      indexer.apiKey = this.box.encrypt(indexer.apiKey);
    }
    for (const downloader of snapshot.downloaders) {
      downloader.password = this.box.encrypt(downloader.password);
    }
    snapshot.prowlarr.apiKey = this.box.encrypt(snapshot.prowlarr.apiKey);
    return this.enqueueWrite(this.configPath, snapshot);
  }

  saveState(): Promise<void> {
    const snapshot: StoredState = {
      ...this.state,
      releases: this.state.releases.map((release) => ({
        ...release,
        downloadUrl: release.downloadUrl ? this.box.encrypt(release.downloadUrl) : release.downloadUrl,
      })),
    };
    return this.enqueueWrite(this.statePath, snapshot);
  }

  private enqueueWrite(filePath: string, data: unknown): Promise<void> {
    const job = this.writeChain.catch(() => undefined).then(() => {
      writeJsonAtomic(filePath, data);
    });
    this.writeChain = job;
    return job;
  }

  allSecrets(): string[] {
    const secrets = new Set<string>();
    for (const indexer of this.config.indexers) if (indexer.apiKey) secrets.add(indexer.apiKey);
    for (const downloader of this.config.downloaders) {
      if (downloader.password) secrets.add(downloader.password);
    }
    if (this.config.prowlarr.apiKey) secrets.add(this.config.prowlarr.apiKey);
    return [...secrets];
  }
}

export type { RefreshRunDto, SendRecordDto, RefreshTrigger };
export { FEED_INTERVAL_MS };
