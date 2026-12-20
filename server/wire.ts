import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import type {
  ActivityResponse,
  DownloaderCategoryDefaults,
  DownloaderCategoryInfoDto,
  DownloaderDto,
  DownloaderInput,
  HealthDto,
  IndexerDto,
  IndexerInput,
  ProwlarrAddResultDto,
  ProwlarrCatalogDetailDto,
  ProwlarrCatalogSummaryDto,
  ProwlarrConnectResponse,
  ProwlarrImportResultDto,
  ProwlarrIndexerDto,
  QuiInstanceDto,
  SearchResponse,
  SendRecordDto,
  SendResponse,
  SettingsDto,
  SettingsUpdateInput,
  SimpleOkResponse,
  StatusResponse,
} from '../shared/types';
import { CATEGORY_BUCKETS, normalizeTitle, pickPrimaryCategory, resolveDefaultCategory } from '../shared/categories';
import {
  isValidRefreshIntervalMinutes,
  isValidReleaseGroup,
  MAX_REFRESH_INTERVAL_MINUTES,
  MAX_RELEASE_GROUPS,
  MIN_REFRESH_INTERVAL_MINUTES,
  normalizeReleaseGroup,
  normalizeReleaseGroups,
} from '../shared/settings';
import { AppError, asErrorMessage, badRequest, conflict, notFound, redactSecrets, upstream } from './errors';
import { downloaderToDto, indexerToDto, prowlarrToDto, runToDto, sendToDto, settingsToDto, statusFor, type FetchLike } from './dto';
import { fetchDownloaderCategories, listQuiInstances as fetchQuiInstances, sendToDownloader, testDownloader } from './downloaders';
import { fetchTorrent, isMagnetUrl, torrentFilename } from './torrent';
import { TorznabClient } from './torznab';
import { normalizeApiPath, normalizeBaseUrl } from './net';
import { ProwlarrCatalog, ProwlarrClient, isTorrentProtocol } from './prowlarr';
import type { ReleaseService, SearchInput } from './feed';
import type { DataStore, DownloaderConfig, IndexerConfig, IndexerHealth, SendRecord } from './store';
import { emptyHealth, makeId } from './store';

const MAX_SENDS = 200;
const MAX_RECENT_CATEGORIES = 8;
export const JACKETT_API_PATH = '/api/v2.0/indexers/all/results/torznab/api';

export interface WireServiceDeps {
  store: DataStore;
  torznab: TorznabClient;
  releaseService: ReleaseService;
  catalog: ProwlarrCatalog;
  fetchImpl?: FetchLike;
  now?: () => number;
}

export class WireService {
  private readonly store: DataStore;
  private readonly torznab: TorznabClient;
  private readonly releaseService: ReleaseService;
  private readonly catalog: ProwlarrCatalog;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;

  constructor(deps: WireServiceDeps) {
    this.store = deps.store;
    this.torznab = deps.torznab;
    this.releaseService = deps.releaseService;
    this.catalog = deps.catalog;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? (() => Date.now());
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString();
  }

  private secrets(): string[] {
    return this.store.allSecrets();
  }

  // -------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------

  getSettings(): SettingsDto {
    return settingsToDto(this.store);
  }

  async updateSettings(input: SettingsUpdateInput): Promise<SettingsDto> {
    const current = this.store.config.settings;
    const autoRefresh = input.autoRefresh ?? current.autoRefresh;
    const refreshIntervalMinutes = input.refreshIntervalMinutes ?? current.refreshIntervalMinutes;
    if (!isValidRefreshIntervalMinutes(refreshIntervalMinutes)) {
      throw badRequest(
        `Refresh interval must be a whole number between ${MIN_REFRESH_INTERVAL_MINUTES} and ${MAX_REFRESH_INTERVAL_MINUTES} minutes.`,
      );
    }
    const releaseGroupMode = input.releaseGroupMode ?? current.releaseGroupMode;
    let releaseGroups = [...current.releaseGroups];
    if (input.releaseGroups !== undefined) {
      for (const raw of input.releaseGroups) {
        const normalized = normalizeReleaseGroup(raw);
        if (!normalized) continue;
        if (!isValidReleaseGroup(normalized)) {
          throw badRequest(`“${normalized}” is not a valid release group. Use letters, numbers, dots, or underscores.`);
        }
      }
      const wanted = new Set(input.releaseGroups.map(normalizeReleaseGroup).filter(Boolean).map((group) => group.toLowerCase()));
      if (wanted.size > MAX_RELEASE_GROUPS) {
        throw badRequest(`Use ${MAX_RELEASE_GROUPS} release groups or fewer.`);
      }
      releaseGroups = normalizeReleaseGroups(input.releaseGroups);
    }
    if (releaseGroupMode === 'only' && releaseGroups.length === 0) {
      throw badRequest('Add at least one release group, or choose another release group mode.');
    }
    this.store.config.settings = {
      autoRefresh,
      refreshIntervalMinutes: Math.round(refreshIntervalMinutes),
      releaseGroupMode,
      releaseGroups,
    };
    await this.store.saveConfig();
    return this.getSettings();
  }

  // -------------------------------------------------------------------------
  // Indexers
  // -------------------------------------------------------------------------

  listIndexers(): IndexerDto[] {
    return this.store.config.indexers.map((indexer) => indexerToDto(indexer, this.store.state.indexerHealth[indexer.id]));
  }

  private findIndexer(id: string): IndexerConfig {
    const indexer = this.store.config.indexers.find((item) => item.id === id);
    if (!indexer) throw notFound('Indexer not found.');
    return indexer;
  }

  private assertUniqueIndexerName(name: string, exceptId?: string): void {
    const duplicate = this.store.config.indexers.find(
      (indexer) => indexer.id !== exceptId && indexer.name.trim().toLowerCase() === name.trim().toLowerCase(),
    );
    if (duplicate) throw badRequest(`An indexer named “${name}” already exists.`);
  }

  private normalizedIndexerConnection(kind: IndexerConfig['kind'], baseUrlRaw: string, apiPathRaw?: string): { baseUrl: string; apiPath: string } {
    const apiPath = kind === 'jackett' ? JACKETT_API_PATH : normalizeApiPath(apiPathRaw, '/api');
    const baseUrl = normalizeBaseUrl(baseUrlRaw, 'Indexer URL', [apiPath]);
    return { baseUrl, apiPath };
  }

  private buildIndexerInput(input: IndexerInput, existing?: IndexerConfig): { baseUrl: string; apiPath: string; apiKey: string } {
    const { baseUrl, apiPath } = this.normalizedIndexerConnection(input.kind, input.baseUrl, input.apiPath);
    const reusable = existing && existing.kind === input.kind ? existing.apiKey : '';
    const apiKey = (input.apiKey ?? '').trim() || reusable;
    if (!apiKey) throw badRequest('An API key is required.');
    return { baseUrl, apiPath, apiKey };
  }

  createIndexer(input: IndexerInput): IndexerDto {
    const name = input.name.trim();
    this.assertUniqueIndexerName(name);
    const connection = this.buildIndexerInput(input);
    const nowIso = this.isoNow();
    const indexer: IndexerConfig = {
      id: makeId(),
      name,
      kind: input.kind,
      baseUrl: connection.baseUrl,
      apiPath: connection.apiPath,
      apiKey: connection.apiKey,
      categories: [...new Set(input.categories ?? [])].sort((a, b) => a - b),
      feedQuery: (input.feedQuery ?? '').trim(),
      enabled: input.enabled ?? true,
      prowlarrId: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.store.config.indexers.push(indexer);
    void this.store.saveConfig();
    return indexerToDto(indexer, emptyHealth());
  }

  async updateIndexer(id: string, input: IndexerInput): Promise<IndexerDto> {
    const existing = this.findIndexer(id);
    if (existing.kind === 'prowlarr') {
      throw badRequest('This indexer is managed by Prowlarr. Change it in Prowlarr, or remove it here.');
    }
    const name = input.name.trim();
    this.assertUniqueIndexerName(name, id);
    const connection = this.buildIndexerInput(input, existing);
    const categories = [...new Set(input.categories ?? [])].sort((a, b) => a - b);
    const feedQuery = (input.feedQuery ?? '').trim();
    const connectionChanged =
      existing.kind !== input.kind ||
      existing.baseUrl !== connection.baseUrl ||
      existing.apiPath !== connection.apiPath ||
      existing.apiKey !== connection.apiKey;

    existing.name = name;
    existing.kind = input.kind;
    existing.baseUrl = connection.baseUrl;
    existing.apiPath = connection.apiPath;
    existing.apiKey = connection.apiKey;
    existing.categories = categories;
    existing.feedQuery = feedQuery;
    existing.enabled = input.enabled ?? existing.enabled;
    existing.updatedAt = this.isoNow();

    if (connectionChanged) {
      delete this.store.state.indexerHealth[id];
      this.store.state.releases = this.store.state.releases.filter((release) => release.indexerId !== id);
      await this.store.saveState();
    }
    await this.store.saveConfig();
    return indexerToDto(existing, this.store.state.indexerHealth[id]);
  }

  async setIndexerEnabled(id: string, enabled: boolean): Promise<IndexerDto> {
    const indexer = this.findIndexer(id);
    if (indexer.enabled !== enabled) {
      indexer.enabled = enabled;
      indexer.updatedAt = this.isoNow();
      await this.store.saveConfig();
    }
    return indexerToDto(indexer, this.store.state.indexerHealth[id]);
  }

  async deleteIndexer(id: string): Promise<SimpleOkResponse> {
    const indexer = this.findIndexer(id);
    this.store.config.indexers = this.store.config.indexers.filter((item) => item.id !== id);
    for (const downloader of this.store.config.downloaders) {
      if (downloader.categoryDefaults?.byIndexer?.[id]) {
        delete downloader.categoryDefaults.byIndexer[id];
        downloader.updatedAt = this.isoNow();
      }
    }
    delete this.store.state.indexerHealth[id];
    const before = this.store.state.releases.length;
    this.store.state.releases = this.store.state.releases.filter((release) => release.indexerId !== id);
    await Promise.all([this.store.saveConfig(), this.store.saveState()]);
    return { ok: true, message: before === this.store.state.releases.length ? `${indexer.name} removed.` : `${indexer.name} and its releases were removed.` };
  }

  async testIndexerInput(input: IndexerInput, existingId?: string): Promise<SimpleOkResponse> {
    const existing = existingId ? this.findIndexer(existingId) : undefined;
    if (existing?.kind === 'prowlarr') throw badRequest('This indexer is managed by Prowlarr. Test it in Prowlarr instead.');
    const connection = this.buildIndexerInput(input, existing);
    const candidate: IndexerConfig = {
      id: existing?.id ?? 'test',
      name: input.name.trim() || 'Indexer',
      kind: input.kind,
      baseUrl: connection.baseUrl,
      apiPath: connection.apiPath,
      apiKey: connection.apiKey,
      categories: input.categories ?? [],
      feedQuery: input.feedQuery ?? '',
      enabled: true,
      prowlarrId: null,
      createdAt: existing?.createdAt ?? this.isoNow(),
      updatedAt: existing?.updatedAt ?? this.isoNow(),
    };
    try {
      const result = await this.torznab.test(candidate);
      return { ok: true, message: `Connected to ${result.title}.` };
    } catch (error) {
      throw upstream(redactSecrets(asErrorMessage(error), this.secrets()));
    }
  }

  async testIndexerById(id: string): Promise<SimpleOkResponse> {
    const indexer = this.findIndexer(id);
    const started = performance.now();
    const attemptAt = this.isoNow();
    try {
      const result = await this.torznab.test(indexer);
      this.store.state.indexerHealth[id] = {
        ok: true,
        lastAttemptAt: attemptAt,
        lastSuccessAt: this.isoNow(),
        lastError: null,
        lastCount: this.store.state.indexerHealth[id]?.lastCount ?? null,
        latencyMs: Math.round(performance.now() - started),
      };
      await this.store.saveState();
      return { ok: true, message: `Connected to ${result.title}.` };
    } catch (error) {
      const message = redactSecrets(asErrorMessage(error), this.secrets());
      const previous = this.store.state.indexerHealth[id];
      this.store.state.indexerHealth[id] = {
        ok: false,
        lastAttemptAt: attemptAt,
        lastSuccessAt: previous?.lastSuccessAt ?? null,
        lastError: message,
        lastCount: previous?.lastCount ?? null,
        latencyMs: Math.round(performance.now() - started),
      };
      await this.store.saveState();
      throw upstream(message);
    }
  }

  // -------------------------------------------------------------------------
  // Downloaders
  // -------------------------------------------------------------------------

  listDownloaders(): DownloaderDto[] {
    return this.store.config.downloaders.map((downloader) => downloaderToDto(downloader, this.store.state.downloaderHealth[downloader.id]));
  }

  private recentCategoriesFor(downloaderId: string): string[] {
    const seen = new Set<string>();
    const recent: string[] = [];
    for (const send of this.store.state.sends) {
      if (send.downloaderId !== downloaderId || send.status !== 'sent' || !send.category) continue;
      const name = send.category.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      recent.push(name);
      if (recent.length >= MAX_RECENT_CATEGORIES) break;
    }
    return recent;
  }

  async getDownloaderCategories(id: string): Promise<DownloaderCategoryInfoDto> {
    const downloader = this.findDownloader(id);
    try {
      return await fetchDownloaderCategories(downloader, this.recentCategoriesFor(id), this.fetchImpl);
    } catch (error) {
      const message = redactSecrets(asErrorMessage(error), this.secrets());
      if (error instanceof AppError) throw new AppError(error.status, message, error.details);
      throw upstream(message);
    }
  }

  private findDownloader(id: string): DownloaderConfig {
    const downloader = this.store.config.downloaders.find((item) => item.id === id);
    if (!downloader) throw notFound('Download client not found.');
    return downloader;
  }

  private assertUniqueDownloaderName(name: string, exceptId?: string): void {
    const duplicate = this.store.config.downloaders.find(
      (downloader) => downloader.id !== exceptId && downloader.name.trim().toLowerCase() === name.trim().toLowerCase(),
    );
    if (duplicate) throw badRequest(`A download client named “${name}” already exists.`);
  }

  private normalizedDownloaderUrl(type: DownloaderConfig['type'], rawUrl: string): string {
    if (type === 'qbittorrent') return normalizeBaseUrl(rawUrl, 'Download client URL', ['/api/v2', '/api']);
    if (type === 'qui') return normalizeBaseUrl(rawUrl, 'Download client URL', ['/api']);
    return normalizeBaseUrl(rawUrl, 'Download client URL', ['/transmission/rpc', '/rpc']);
  }

  private normalizeCategoryDefaults(
    raw: DownloaderCategoryDefaults | undefined,
    fallback?: DownloaderCategoryDefaults,
  ): Required<DownloaderCategoryDefaults> {
    if (!raw) {
      return {
        byIndexer: { ...(fallback?.byIndexer ?? {}) },
        byMediaType: { ...(fallback?.byMediaType ?? {}) },
      };
    }
    const byIndexer: Record<string, string> = {};
    const indexerEntries = Object.entries(raw.byIndexer ?? {});
    if (indexerEntries.length > 100) throw badRequest('Use 100 indexer category defaults or fewer.');
    for (const [indexerId, rawCategory] of indexerEntries) {
      const value = (rawCategory ?? '').trim();
      if (!value) continue;
      if (value.length > 80) throw badRequest('Category names must be 80 characters or fewer.');
      if (!this.store.config.indexers.some((indexer) => indexer.id === indexerId)) {
        throw badRequest('Choose a configured indexer for each indexer category default.');
      }
      byIndexer[indexerId] = value;
    }
    const validBuckets = new Set(CATEGORY_BUCKETS.map((bucket) => String(bucket.id)));
    const byMediaType: Record<string, string> = {};
    const mediaEntries = Object.entries(raw.byMediaType ?? {});
    if (mediaEntries.length > 100) throw badRequest('Use 100 media type category defaults or fewer.');
    for (const [bucketId, rawCategory] of mediaEntries) {
      const value = (rawCategory ?? '').trim();
      if (!value) continue;
      if (value.length > 80) throw badRequest('Category names must be 80 characters or fewer.');
      if (!validBuckets.has(bucketId)) throw badRequest('Choose a valid media type for each media type category default.');
      byMediaType[bucketId] = value;
    }
    return { byIndexer, byMediaType };
  }

  private buildDownloader(input: DownloaderInput, existing?: DownloaderConfig): Omit<DownloaderConfig, 'id' | 'createdAt' | 'updatedAt'> {
    const name = input.name.trim();
    const type = input.type;
    const url = this.normalizedDownloaderUrl(type, input.url);
    const reusablePassword = existing && existing.type === type ? existing.password : '';
    const rawSecret = type === 'qui' ? (input.password ?? '').trim() : (input.password ?? '');
    const password = rawSecret || reusablePassword;
    let quiInstanceId: number | null = null;
    let quiInstanceName = '';
    if (type === 'qui') {
      const instanceId = input.quiInstanceId;
      if (typeof instanceId !== 'number' || !Number.isInteger(instanceId) || instanceId <= 0) {
        throw badRequest('Choose a qui instance. Load the list and select one.');
      }
      quiInstanceId = instanceId;
      const instanceName = (input.quiInstanceName ?? '').trim();
      if (instanceName.length > 100) throw badRequest('Instance name must be 100 characters or fewer.');
      quiInstanceName = instanceName;
    }
    return {
      name,
      type,
      url,
      username: type === 'qui' ? '' : (input.username ?? '').trim(),
      password,
      quiInstanceId,
      quiInstanceName,
      category: (input.category ?? '').trim(),
      categoryDefaults: this.normalizeCategoryDefaults(input.categoryDefaults, existing?.categoryDefaults),
      enabled: input.enabled ?? existing?.enabled ?? true,
    };
  }

  async listQuiInstances(input: { url: string; apiKey?: string; id?: string }, existingId?: string): Promise<QuiInstanceDto[]> {
    const existing = existingId ? this.findDownloader(existingId) : undefined;
    if (existing && existing.type !== 'qui') throw badRequest('Only a qui download client has qui instances.');
    const url = this.normalizedDownloaderUrl('qui', input.url);
    const apiKey = (input.apiKey ?? '').trim() || (existing?.type === 'qui' ? existing.password : '');
    try {
      return await fetchQuiInstances({ url, apiKey }, this.fetchImpl);
    } catch (error) {
      const message = redactSecrets(asErrorMessage(error), [...this.secrets(), apiKey]);
      if (error instanceof AppError) throw new AppError(error.status, message, error.details);
      throw upstream(message);
    }
  }

  createDownloader(input: DownloaderInput): DownloaderDto {
    this.assertUniqueDownloaderName(input.name.trim());
    const fields = this.buildDownloader(input);
    const nowIso = this.isoNow();
    const downloader: DownloaderConfig = { ...fields, id: makeId(), createdAt: nowIso, updatedAt: nowIso };
    this.store.config.downloaders.push(downloader);
    void this.store.saveConfig();
    return downloaderToDto(downloader, emptyHealth());
  }

  async updateDownloader(id: string, input: DownloaderInput): Promise<DownloaderDto> {
    const existing = this.findDownloader(id);
    if (input.type !== existing.type) throw badRequest('A download client cannot change type. Remove it and add a new one.');
    this.assertUniqueDownloaderName(input.name.trim(), id);
    const fields = this.buildDownloader(input, existing);
    existing.name = fields.name;
    existing.url = fields.url;
    existing.username = fields.username;
    existing.password = fields.password;
    existing.quiInstanceId = fields.quiInstanceId;
    existing.quiInstanceName = fields.quiInstanceName;
    existing.category = fields.category;
    existing.categoryDefaults = fields.categoryDefaults;
    existing.enabled = fields.enabled;
    existing.updatedAt = this.isoNow();
    await this.store.saveConfig();
    return downloaderToDto(existing, this.store.state.downloaderHealth[id]);
  }

  async setDownloaderEnabled(id: string, enabled: boolean): Promise<DownloaderDto> {
    const downloader = this.findDownloader(id);
    if (downloader.enabled !== enabled) {
      downloader.enabled = enabled;
      downloader.updatedAt = this.isoNow();
      await this.store.saveConfig();
    }
    return downloaderToDto(downloader, this.store.state.downloaderHealth[id]);
  }

  async deleteDownloader(id: string): Promise<SimpleOkResponse> {
    const downloader = this.findDownloader(id);
    this.store.config.downloaders = this.store.config.downloaders.filter((item) => item.id !== id);
    delete this.store.state.downloaderHealth[id];
    await Promise.all([this.store.saveConfig(), this.store.saveState()]);
    return { ok: true, message: `${downloader.name} removed.` };
  }

  async testDownloaderInput(input: DownloaderInput, existingId?: string): Promise<SimpleOkResponse> {
    const existing = existingId ? this.findDownloader(existingId) : undefined;
    const fields = this.buildDownloader(input, existing);
    const candidate: DownloaderConfig = {
      ...fields,
      id: existing?.id ?? 'test',
      createdAt: existing?.createdAt ?? this.isoNow(),
      updatedAt: existing?.updatedAt ?? this.isoNow(),
    };
    try {
      const result = await testDownloader(candidate, this.fetchImpl);
      return { ok: true, message: result.message };
    } catch (error) {
      throw upstream(redactSecrets(asErrorMessage(error), this.secrets()));
    }
  }

  async testDownloaderById(id: string): Promise<SimpleOkResponse> {
    const downloader = this.findDownloader(id);
    const started = performance.now();
    const attemptAt = this.isoNow();
    try {
      const result = await testDownloader(downloader, this.fetchImpl);
      this.store.state.downloaderHealth[id] = {
        ok: true,
        lastAttemptAt: attemptAt,
        lastSuccessAt: this.isoNow(),
        lastError: null,
        lastCount: null,
        latencyMs: Math.round(performance.now() - started),
      };
      await this.store.saveState();
      return { ok: true, message: result.message };
    } catch (error) {
      const message = redactSecrets(asErrorMessage(error), this.secrets());
      const previous = this.store.state.downloaderHealth[id];
      this.store.state.downloaderHealth[id] = {
        ok: false,
        lastAttemptAt: attemptAt,
        lastSuccessAt: previous?.lastSuccessAt ?? null,
        lastError: message,
        lastCount: null,
        latencyMs: Math.round(performance.now() - started),
      };
      await this.store.saveState();
      throw upstream(message);
    }
  }

  // -------------------------------------------------------------------------
  // Prowlarr
  // -------------------------------------------------------------------------

  getProwlarrConfig() {
    return prowlarrToDto(this.store);
  }

  private requireProwlarrClient(): ProwlarrClient {
    const { url, apiKey } = this.store.config.prowlarr;
    if (!url || !apiKey) throw badRequest('Connect Prowlarr first.');
    return new ProwlarrClient({ url, apiKey }, this.fetchImpl);
  }

  async connectProwlarr(input: { url: string; apiKey?: string }): Promise<ProwlarrConnectResponse> {
    const url = normalizeBaseUrl(input.url, 'Prowlarr URL', ['/api/v1', '/api']);
    const apiKey = (input.apiKey ?? '').trim() || this.store.config.prowlarr.apiKey;
    if (!apiKey) throw badRequest('A Prowlarr API key is required.');
    const candidate = new ProwlarrClient({ url, apiKey }, this.fetchImpl);
    let rawIndexers;
    try {
      rawIndexers = await candidate.listIndexersRaw(18_000);
    } catch (error) {
      throw upstream(redactSecrets(asErrorMessage(error), [...this.secrets(), apiKey]));
    }

    const previous = { ...this.store.config.prowlarr };
    const changed = previous.url !== url || previous.apiKey !== apiKey;
    this.store.config.prowlarr = { url, apiKey };
    if (changed) {
      this.catalog.clear();
      const nowIso = this.isoNow();
      const imported = this.store.config.indexers.filter((indexer) => indexer.kind === 'prowlarr');
      for (const indexer of imported) {
        if (indexer.prowlarrId === null) continue;
        indexer.baseUrl = url;
        indexer.apiKey = apiKey;
        indexer.apiPath = `/api/v1/indexer/${indexer.prowlarrId}/newznab`;
        indexer.updatedAt = nowIso;
        delete this.store.state.indexerHealth[indexer.id];
      }
      if (imported.length > 0) {
        const ids = new Set(imported.map((indexer) => indexer.id));
        this.store.state.releases = this.store.state.releases.filter((release) => !ids.has(release.indexerId));
        await this.store.saveState();
      }
      await this.store.saveConfig();
    }
    return { config: prowlarrToDto(this.store), ok: true, indexerCount: rawIndexers.length };
  }

  async listProwlarrIndexers(): Promise<ProwlarrIndexerDto[]> {
    const client = this.requireProwlarrClient();
    const indexers = await client.listIndexers();
    return indexers.map((indexer) => {
      const ours = this.store.config.indexers.find((item) => item.kind === 'prowlarr' && item.prowlarrId === indexer.id);
      return {
        id: indexer.id,
        name: indexer.name,
        enable: indexer.enable,
        protocol: indexer.protocol,
        privacy: indexer.privacy,
        indexerUrls: indexer.indexerUrls,
        supportsSearch: indexer.supportsSearch,
        imported: Boolean(ours),
        ourIndexerId: ours?.id ?? null,
      };
    });
  }

  private uniqueImportedName(baseName: string): string {
    const used = new Set(this.store.config.indexers.map((indexer) => indexer.name.trim().toLowerCase()));
    const clean = baseName.trim() || 'Prowlarr indexer';
    if (!used.has(clean.toLowerCase())) return clean;
    let candidate = `${clean} (Prowlarr)`;
    let counter = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${clean} (${counter})`;
      counter += 1;
    }
    return candidate;
  }

  private makeProwlarrIndexer(prowlarrId: number, name: string): IndexerConfig {
    const nowIso = this.isoNow();
    const { url, apiKey } = this.store.config.prowlarr;
    return {
      id: makeId(),
      name: this.uniqueImportedName(name),
      kind: 'prowlarr',
      baseUrl: url,
      apiPath: `/api/v1/indexer/${prowlarrId}/newznab`,
      apiKey,
      categories: [],
      feedQuery: '',
      enabled: true,
      prowlarrId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  async importProwlarrIndexers(ids: number[]): Promise<ProwlarrImportResultDto> {
    const client = this.requireProwlarrClient();
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) throw badRequest('Select at least one Prowlarr indexer to import.');
    const rawIndexers = await client.listIndexersRaw(20_000);
    const added: IndexerDto[] = [];
    let skipped = 0;
    for (const id of wanted) {
      const raw = rawIndexers.find((item) => item.id === id);
      if (!raw) throw notFound(`Prowlarr indexer #${id} was not found. Reload the list and try again.`);
      const name = String(raw.name ?? `Indexer ${id}`);
      if (!isTorrentProtocol(raw.protocol)) throw badRequest(`“${name}” is not a Torrent indexer. Only Torrent indexers can be added.`);
      if (!raw.enable) throw badRequest(`“${name}” is disabled in Prowlarr. Enable it there first.`);
      const existing = this.store.config.indexers.find((indexer) => indexer.kind === 'prowlarr' && indexer.prowlarrId === id);
      if (existing) {
        skipped += 1;
        continue;
      }
      const indexer = this.makeProwlarrIndexer(id, name);
      this.store.config.indexers.push(indexer);
      added.push(indexerToDto(indexer, emptyHealth()));
    }
    if (added.length > 0) await this.store.saveConfig();
    return { added, skipped };
  }

  async getProwlarrCatalog(): Promise<ProwlarrCatalogSummaryDto[]> {
    this.requireProwlarrClient();
    return this.catalog.list();
  }

  async getProwlarrCatalogDetail(id: string): Promise<ProwlarrCatalogDetailDto> {
    this.requireProwlarrClient();
    return this.catalog.detail(id);
  }

  async addProwlarrIndexer(input: { catalogId: string; name: string; fields: Record<string, unknown>; addToMyIndexers: boolean }): Promise<ProwlarrAddResultDto> {
    const client = this.requireProwlarrClient();
    const template = await this.catalog.template(input.catalogId);
    const appProfileId = await client.getAppProfileId();
    let created;
    try {
      created = await client.createIndexer(template, { name: input.name, fields: input.fields, appProfileId });
    } catch (error) {
      const message = redactSecrets(asErrorMessage(error), this.secrets());
      if (error instanceof AppError) throw new AppError(error.status, message, error.details);
      throw upstream(message);
    }
    let imported: IndexerDto | null = null;
    if (input.addToMyIndexers) {
      const indexer = this.makeProwlarrIndexer(created.id, created.name);
      this.store.config.indexers.push(indexer);
      await this.store.saveConfig();
      imported = indexerToDto(indexer, emptyHealth());
    }
    return { prowlarrId: created.id, name: created.name, indexer: imported };
  }

  // -------------------------------------------------------------------------
  // Feed, search, sending
  // -------------------------------------------------------------------------

  status(): StatusResponse {
    return statusFor(this.store);
  }

  activity(limit = 50): ActivityResponse {
    return {
      sends: this.store.state.sends.slice(0, limit).map(sendToDto),
      runs: this.store.state.runs.slice(0, limit).map(runToDto),
    };
  }

  search(input: SearchInput): Promise<SearchResponse> {
    return this.releaseService.search(input);
  }

  async send(
    ref: string,
    downloaderId: string,
    categoryOverride?: string,
    options: { allowDuplicate?: boolean } = {},
  ): Promise<SendResponse> {
    const resolved = this.releaseService.resolveRef(ref);
    const downloader = this.findDownloader(downloaderId);
    if (!downloader.enabled) throw conflict(`${downloader.name} is disabled. Enable it or pick another download client.`);

    const titleKey = normalizeTitle(resolved.release.title);
    const previousSend = titleKey
      ? this.store.state.sends.find(
          (send) => send.downloaderId === downloader.id && send.status === 'sent' && normalizeTitle(send.title) === titleKey,
        )
      : undefined;
    if (previousSend && !options.allowDuplicate) {
      const categoryNote = previousSend.category ? ` in category “${previousSend.category}”` : '';
      throw conflict(
        `“${resolved.release.title}” was already sent to ${downloader.name}${categoryNote}. Send it again only if you need a second copy.`,
      );
    }

    const bucketId = pickPrimaryCategory(resolved.release.categoryIds ?? [], resolved.release.categoryLabel ?? null).bucketId;
    const resolvedDefault = resolveDefaultCategory(downloader.category, downloader.categoryDefaults, resolved.indexer.id, bucketId);
    const effectiveCategory = (categoryOverride ?? '').trim() || resolvedDefault.category;

    const startedMs = this.now();
    const startedPerf = performance.now();
    let torrent: Buffer | null = null;
    let fetchError: string | null = null;
    const sourceUrl = resolved.release.downloadUrl;
    if (!isMagnetUrl(sourceUrl)) {
      try {
        torrent = await fetchTorrent(sourceUrl, this.fetchImpl);
      } catch (error) {
        fetchError = redactSecrets(asErrorMessage(error), this.secrets());
      }
    }

    let delivery: { remoteId: string | null; transfer: 'upload' | 'link' } | null = null;
    let failure: string | null = null;
    try {
      delivery = await sendToDownloader(
        downloader,
        {
          title: resolved.release.title,
          filename: torrentFilename(resolved.release.title),
          torrent,
          sourceUrl,
          category: effectiveCategory,
        },
        this.fetchImpl,
      );
    } catch (error) {
      const sendError = redactSecrets(asErrorMessage(error), this.secrets());
      failure = fetchError ? `Could not download the torrent (${fetchError}) and the link fallback failed: ${sendError}` : sendError;
    }

    const nowIso = new Date(startedMs).toISOString();
    const attemptIso = this.isoNow();
    const durationMs = Math.max(0, Math.round(performance.now() - startedPerf));
    const previous = this.store.state.downloaderHealth[downloader.id];
    const health: IndexerHealth = delivery
      ? {
          ok: true,
          lastAttemptAt: attemptIso,
          lastSuccessAt: this.isoNow(),
          lastError: null,
          lastCount: previous?.lastCount ?? null,
          latencyMs: durationMs,
        }
      : {
          ok: false,
          lastAttemptAt: attemptIso,
          lastSuccessAt: previous?.lastSuccessAt ?? null,
          lastError: failure,
          lastCount: previous?.lastCount ?? null,
          latencyMs: durationMs,
        };
    this.store.state.downloaderHealth[downloader.id] = health;

    const record: SendRecord = {
      id: randomUUID(),
      createdAt: nowIso,
      title: resolved.release.title,
      indexerId: resolved.indexer.id,
      indexerName: resolved.indexer.name,
      downloaderId: downloader.id,
      downloaderName: downloader.name,
      downloaderType: downloader.type,
      category: effectiveCategory || null,
      status: delivery ? 'sent' : 'failed',
      transfer: delivery?.transfer ?? null,
      remoteId: delivery?.remoteId ?? null,
      durationMs,
      error: failure,
    };
    this.store.state.sends.unshift(record);
    if (this.store.state.sends.length > MAX_SENDS) this.store.state.sends.length = MAX_SENDS;
    await this.store.saveState();

    if (!delivery) throw upstream(failure ?? `${downloader.name} did not accept the torrent.`);
    const recordDto: SendRecordDto = sendToDto(record);
    const categoryNote = effectiveCategory ? ` in category “${effectiveCategory}”` : '';
    return {
      record: recordDto,
      message: `Sent “${resolved.release.title}” to ${downloader.name}${categoryNote}.`,
    };
  }
}

export function blankHealth(): HealthDto {
  return emptyHealth();
}
