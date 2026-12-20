import type {
  ActivityResponse,
  ApiErrorBody,
  DownloaderCategoryInfoDto,
  DownloaderDto,
  DownloaderInput,
  FeedResponse,
  IndexerDto,
  IndexerInput,
  ProwlarrAddResultDto,
  ProwlarrCatalogDetailDto,
  ProwlarrCatalogSummaryDto,
  ProwlarrConfigDto,
  ProwlarrConnectResponse,
  ProwlarrImportResultDto,
  ProwlarrIndexerDto,
  QuiInstanceDto,
  RefreshResponse,
  SearchResponse,
  SendResponse,
  SettingsDto,
  SettingsUpdateInput,
  SettingsUpdateResponse,
  SimpleOkResponse,
  StatusResponse,
} from '../../shared/types';

export class ApiError extends Error {
  readonly status: number;
  readonly details?: string[];

  constructor(message: string, status: number, details?: string[]) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong. Try again.';
}

async function request<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      headers: options.body !== undefined ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError('Cannot reach the Torrent Wire server. Check that it is running.', 0);
  }
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const body = (data ?? {}) as Partial<ApiErrorBody>;
    const message = typeof body.error === 'string' && body.error ? body.error : `Request failed (HTTP ${response.status}).`;
    throw new ApiError(message, response.status, body.details);
  }
  return data as T;
}

const json = { 'Content-Type': 'application/json' } as const;

export const api = {
  status: () => request<StatusResponse>('/api/status'),
  feed: () => request<FeedResponse>('/api/feed'),
  settings: {
    get: () => request<SettingsDto>('/api/settings'),
    update: (input: SettingsUpdateInput) => request<SettingsUpdateResponse>('/api/settings', { method: 'PUT', body: input }),
  },
  refresh: () => request<RefreshResponse>('/api/refresh', { method: 'POST' }),
  search: (input: { query: string; category?: number; indexerIds?: string[] }) => request<SearchResponse>('/api/search', { method: 'POST', body: input }),
  send: (ref: string, downloaderId: string, category?: string, options?: { allowDuplicate?: boolean }) =>
    request<SendResponse>('/api/send', {
      method: 'POST',
      body: { ref, downloaderId, ...(category ? { category } : {}), ...(options?.allowDuplicate ? { allowDuplicate: true } : {}) },
    }),
  activity: (limit = 100) => request<ActivityResponse>(`/api/activity?limit=${limit}`),

  indexers: {
    list: () => request<IndexerDto[]>('/api/indexers'),
    create: (input: IndexerInput) => request<IndexerDto>('/api/indexers', { method: 'POST', body: input }),
    update: (id: string, input: IndexerInput) => request<IndexerDto>(`/api/indexers/${encodeURIComponent(id)}`, { method: 'PUT', body: input }),
    remove: (id: string) => request<SimpleOkResponse>(`/api/indexers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    setEnabled: (id: string, enabled: boolean) => request<IndexerDto>(`/api/indexers/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled } }),
    testInput: (input: IndexerInput, id?: string) => request<SimpleOkResponse>('/api/indexers/test', { method: 'POST', body: { ...input, ...(id ? { id } : {}) } }),
    testById: (id: string) => request<SimpleOkResponse>(`/api/indexers/${encodeURIComponent(id)}/test`, { method: 'POST' }),
  },

  downloaders: {
    list: () => request<DownloaderDto[]>('/api/downloaders'),
    create: (input: DownloaderInput) => request<DownloaderDto>('/api/downloaders', { method: 'POST', body: input }),
    update: (id: string, input: DownloaderInput) => request<DownloaderDto>(`/api/downloaders/${encodeURIComponent(id)}`, { method: 'PUT', body: input }),
    remove: (id: string) => request<SimpleOkResponse>(`/api/downloaders/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    setEnabled: (id: string, enabled: boolean) => request<DownloaderDto>(`/api/downloaders/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled } }),
    testInput: (input: DownloaderInput, id?: string) => request<SimpleOkResponse>('/api/downloaders/test', { method: 'POST', body: { ...input, ...(id ? { id } : {}) } }),
    testById: (id: string) => request<SimpleOkResponse>(`/api/downloaders/${encodeURIComponent(id)}/test`, { method: 'POST' }),
    categories: (id: string) => request<DownloaderCategoryInfoDto>(`/api/downloaders/${encodeURIComponent(id)}/categories`),
    quiInstances: (input: { url: string; apiKey?: string; id?: string }) =>
      request<QuiInstanceDto[]>('/api/downloaders/qui/instances', { method: 'POST', body: input }),
  },

  prowlarr: {
    getConfig: () => request<ProwlarrConfigDto>('/api/prowlarr'),
    connect: (input: { url: string; apiKey?: string }) => request<ProwlarrConnectResponse>('/api/prowlarr', { method: 'PUT', body: input }),
    listIndexers: () => request<ProwlarrIndexerDto[]>('/api/prowlarr/indexers'),
    importIndexers: (ids: number[]) => request<ProwlarrImportResultDto>('/api/prowlarr/import', { method: 'POST', body: { ids } }),
    catalog: () => request<ProwlarrCatalogSummaryDto[]>('/api/prowlarr/catalog'),
    catalogDetail: (id: string) => request<ProwlarrCatalogDetailDto>(`/api/prowlarr/catalog/${encodeURIComponent(id)}`),
    addIndexer: (input: { catalogId: string; name: string; fields: Record<string, unknown>; addToMyIndexers: boolean }) =>
      request<ProwlarrAddResultDto>('/api/prowlarr/indexers', { method: 'POST', body: input }),
  },
};

export { json };
