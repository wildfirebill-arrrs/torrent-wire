export const FEED_INTERVAL_MS = 5 * 60 * 1000;
export const APP_NAME = 'Torrent Wire';
export const TRANSMISSION_LABELS_RPC_VERSION = 17;

export type IndexerKind = 'torznab' | 'jackett' | 'prowlarr';
export type DownloaderType = 'qbittorrent' | 'transmission' | 'qui';

export type ReleaseGroupMode = 'all' | 'hide' | 'only';

export interface SettingsDto {
  autoRefresh: boolean;
  refreshIntervalMinutes: number;
  releaseGroupMode: ReleaseGroupMode;
  releaseGroups: string[];
}

export interface SettingsUpdateInput {
  autoRefresh?: boolean;
  refreshIntervalMinutes?: number;
  releaseGroupMode?: ReleaseGroupMode;
  releaseGroups?: string[];
}

export interface HealthDto {
  ok: boolean | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastCount: number | null;
  latencyMs: number | null;
}

export interface IndexerInput {
  name: string;
  kind: Exclude<IndexerKind, 'prowlarr'>;
  baseUrl: string;
  apiPath?: string;
  apiKey?: string;
  categories?: number[];
  feedQuery?: string;
  enabled?: boolean;
}

export interface IndexerDto {
  id: string;
  name: string;
  kind: IndexerKind;
  baseUrl: string;
  apiPath: string;
  categories: number[];
  feedQuery: string;
  enabled: boolean;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  prowlarrId: number | null;
  createdAt: string;
  updatedAt: string;
  health: HealthDto;
}

export interface DownloaderCategoryDefaults {
  /** Indexer ID -> category name. Takes priority over media type defaults. */
  byIndexer?: Record<string, string>;
  /** Media type bucket ID (as a string) -> category name. */
  byMediaType?: Record<string, string>;
}

export interface DownloaderInput {
  name: string;
  type: DownloaderType;
  url: string;
  username?: string;
  /** Password for qBittorrent or Transmission. The qui API key for qui. */
  password?: string;
  /** The qBittorrent instance behind qui. Required for the qui type. */
  quiInstanceId?: number;
  /** Display name of the qui instance, stored with the client. */
  quiInstanceName?: string;
  category?: string;
  categoryDefaults?: DownloaderCategoryDefaults;
  enabled?: boolean;
}

export interface DownloaderDto {
  id: string;
  name: string;
  type: DownloaderType;
  url: string;
  username: string;
  quiInstanceId: number | null;
  quiInstanceName: string;
  category: string;
  categoryDefaults: DownloaderCategoryDefaults;
  enabled: boolean;
  hasPassword: boolean;
  createdAt: string;
  updatedAt: string;
  health: HealthDto;
}

export interface QuiInstanceDto {
  id: number;
  name: string;
  connected: boolean;
}

export interface DownloaderCategoryInfoDto {
  /** Category names from the client. Empty for Transmission, which has no category list endpoint. */
  categories: string[];
  /** Recently sent categories for this client, newest first. */
  recent: string[];
  /** null for qBittorrent. For Transmission, false means labels are not supported. */
  labelsSupported: boolean | null;
  /** The Transmission RPC version, or null for qBittorrent or when it is unknown. */
  rpcVersion: number | null;
}

export interface ProwlarrConfigDto {
  configured: boolean;
  url: string;
  hasApiKey: boolean;
  apiKeyHint: string | null;
}

export interface ProwlarrIndexerDto {
  id: number;
  name: string;
  enable: boolean;
  protocol: string;
  privacy: string;
  indexerUrls: string[];
  supportsSearch: boolean;
  imported: boolean;
  ourIndexerId: string | null;
}

export interface ProwlarrFieldOptionDto {
  value: string | number;
  name: string;
}

export interface ProwlarrFieldDto {
  name: string;
  label: string;
  helpText: string;
  helpTextWarning: string;
  type: string;
  value: unknown;
  advanced: boolean;
  hidden: string;
  selectOptions: ProwlarrFieldOptionDto[];
  privacy: string;
  placeholder: string;
  unit: string;
}

export interface ProwlarrCatalogSummaryDto {
  id: string;
  name: string;
  description: string;
  implementation: string;
  configContract: string;
  language: string;
  indexerUrls: string[];
  fieldCount: number;
}

export interface ProwlarrCatalogDetailDto extends ProwlarrCatalogSummaryDto {
  fields: ProwlarrFieldDto[];
}

export interface ProwlarrConnectResponse {
  config: ProwlarrConfigDto;
  ok: true;
  indexerCount: number;
}

export interface ProwlarrAddResultDto {
  prowlarrId: number;
  name: string;
  indexer: IndexerDto | null;
}

export interface ProwlarrImportResultDto {
  added: IndexerDto[];
  skipped: number;
}

export interface SourceDto {
  ref: string;
  indexerId: string;
  indexerName: string;
  indexerKind: IndexerKind;
  sizeBytes: number | null;
  publishedAt: string | null;
  seeders: number | null;
  leechers: number | null;
}

export interface SentTargetDto {
  downloaderId: string;
  downloaderName: string;
  sentAt: string;
  category: string | null;
}

export interface FeedItemDto {
  id: string;
  title: string;
  categoryIds: number[];
  categoryLabel: string;
  bucketId: number;
  bucketLabel: string;
  sizeBytes: number | null;
  publishedAt: string;
  firstSeenAt: string;
  seeders: number | null;
  leechers: number | null;
  releaseGroup: string | null;
  isNew: boolean;
  sourceCount: number;
  sources: SourceDto[];
  sentTo: SentTargetDto[];
}

export interface FeedResponse {
  items: FeedItemDto[];
  total: number;
  totalReleases: number;
  hiddenByGroup: number;
  newCount: number;
  generatedAt: string;
}

export interface SearchErrorDto {
  indexerId: string;
  indexerName: string;
  message: string;
}

export interface SearchResponse {
  query: string;
  items: FeedItemDto[];
  errors: SearchErrorDto[];
  hiddenByGroup: number;
  tookMs: number;
}

export type RefreshTrigger = 'schedule' | 'manual' | 'startup' | 'config';

export interface RefreshResultDto {
  indexerId: string;
  indexerName: string;
  ok: boolean;
  found: number;
  added: number;
  updated: number;
  durationMs: number;
  error: string | null;
}

export interface RefreshRunDto {
  id: string;
  trigger: RefreshTrigger;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  newCount: number;
  results: RefreshResultDto[];
}

export type SendStatus = 'sent' | 'failed';
export type SendTransfer = 'upload' | 'link';

export interface SendRecordDto {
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

export interface ActivityResponse {
  sends: SendRecordDto[];
  runs: RefreshRunDto[];
}

export interface RefreshResponse {
  run: RefreshRunDto;
  status: StatusResponse;
}

export interface StatusResponse {
  indexers: {
    total: number;
    enabled: number;
    healthy: number;
    failing: number;
    unchecked: number;
  };
  downloaders: {
    total: number;
    enabled: number;
  };
  refresh: {
    refreshing: boolean;
    lastRefreshAt: string | null;
    nextRefreshAt: string | null;
    intervalMs: number;
    releases: number;
    lastRun: RefreshRunDto | null;
  };
  prowlarr: {
    configured: boolean;
  };
  settings: SettingsDto;
}

export interface SettingsUpdateResponse {
  settings: SettingsDto;
  status: StatusResponse;
}

export interface SendResponse {
  record: SendRecordDto;
  message: string;
}

export interface SimpleOkResponse {
  ok: true;
  message?: string;
}

export interface ApiErrorBody {
  error: string;
  details?: string[];
}
