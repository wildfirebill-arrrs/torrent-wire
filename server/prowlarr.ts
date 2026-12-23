import { createHash } from 'node:crypto';
import type { ProwlarrCatalogDetailDto, ProwlarrCatalogSummaryDto, ProwlarrFieldDto, ProwlarrFieldOptionDto } from '../shared/types';
import type { FetchLike } from './dto';
import { AppError, asErrorMessage, badRequest, notFound, redactSecrets, upstream } from './errors';
import { apiUrl, extractErrorMessage, fetchWithTimeout, readBodyText, USER_AGENT } from './net';
import type { ProwlarrConfig } from './store';

export interface RawProwlarrField {
  name?: string;
  label?: string;
  helpText?: string | null;
  helpTextWarning?: string | null;
  helpLink?: string | null;
  type?: string;
  value?: unknown;
  advanced?: boolean;
  hidden?: string | boolean | null;
  selectOptions?: Array<{ value?: string | number; name?: string }> | null;
  selectOptionsProviderAction?: string | null;
  privacy?: string | null;
  placeholder?: string | null;
  unit?: string | null;
  section?: string | null;
}

export interface RawProwlarrIndexer {
  id?: number;
  name?: string;
  implementation?: string;
  configContract?: string;
  definitionName?: string;
  description?: string;
  language?: string;
  enable?: boolean;
  protocol?: string | number;
  privacy?: string;
  indexerUrls?: string[];
  supportsSearch?: boolean;
  priority?: number;
  appProfileId?: number;
  fields?: RawProwlarrField[];
  presets?: RawProwlarrIndexer[] | null;
}

export interface ProwlarrIndexerSummary {
  id: number;
  name: string;
  enable: boolean;
  protocol: string;
  privacy: string;
  indexerUrls: string[];
  supportsSearch: boolean;
}

interface CatalogEntry {
  id: string;
  template: RawProwlarrIndexer;
  summary: ProwlarrCatalogSummaryDto;
}

export function isTorrentProtocol(protocol: unknown): boolean {
  if (typeof protocol === 'number') return protocol === 1;
  return String(protocol ?? '').toLowerCase() === 'torrent';
}

function stripHtml(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function fieldIsHidden(field: RawProwlarrField): boolean {
  return field.hidden === true || String(field.hidden ?? '').toLowerCase() === 'true';
}

function publicField(field: RawProwlarrField): ProwlarrFieldDto {
  const options: ProwlarrFieldOptionDto[] = Array.isArray(field.selectOptions)
    ? field.selectOptions
        .filter((option) => option && option.value !== undefined)
        .map((option) => ({ value: option.value as string | number, name: String(option.name ?? option.value ?? '') }))
    : [];
  return {
    name: String(field.name ?? ''),
    label: stripHtml(field.label ?? '') || String(field.name ?? ''),
    helpText: stripHtml(field.helpText ?? ''),
    helpTextWarning: stripHtml(field.helpTextWarning ?? ''),
    type: String(field.type ?? 'textbox').toLowerCase(),
    value: field.value ?? '',
    advanced: Boolean(field.advanced),
    hidden: String(field.hidden ?? ''),
    selectOptions: options,
    privacy: String(field.privacy ?? ''),
    placeholder: String(field.placeholder ?? ''),
    unit: String(field.unit ?? ''),
  };
}

function displayField(field: RawProwlarrField): boolean {
  if (fieldIsHidden(field)) return false;
  if (!field.name) return false;
  const type = String(field.type ?? 'textbox').toLowerCase();
  return type !== 'info';
}

/**
 * Some schema fields (notably the base URL) get their dropdown options from a
 * provider action (`getUrls`) instead of the schema payload. Resolve those
 * from the indexer definition's URL list so the form shows the mirrors.
 */
function withProviderOptions(field: RawProwlarrField, indexerUrls: string[]): RawProwlarrField {
  const provider = String(field.selectOptionsProviderAction ?? '');
  const name = String(field.name ?? '');
  const hasOptions = Array.isArray(field.selectOptions) && field.selectOptions.length > 0;
  if (hasOptions || indexerUrls.length === 0) return field;
  if (!/geturls/i.test(provider) && !/base.?url/i.test(name)) return field;
  const current = field.value === undefined || field.value === null || field.value === '' ? indexerUrls[0] : field.value;
  return { ...field, value: current, selectOptions: indexerUrls.map((url) => ({ value: url, name: url })) };
}

function parseCategoryList(value: unknown): number[] | null {
  const parts: string[] = [];
  const collect = (input: unknown): void => {
    if (Array.isArray(input)) input.forEach(collect);
    else if (typeof input === 'string') parts.push(...input.split(/[\s,]+/));
    else if (typeof input === 'number') parts.push(String(input));
  };
  collect(value);
  const numbers = parts
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((num) => Number.isFinite(num) && num > 0 && num < 10_000_000);
  return numbers.length ? [...new Set(numbers)] : [];
}

function coerceFieldValue(field: RawProwlarrField, value: unknown): unknown {
  const type = String(field.type ?? 'textbox').toLowerCase();
  const options = Array.isArray(field.selectOptions) ? field.selectOptions.filter((option) => option && option.value !== undefined) : [];
  const provider = String(field.selectOptionsProviderAction ?? '');
  const name = String(field.name ?? '').toLowerCase();

  if (type === 'checkbox') {
    if (typeof value === 'boolean') return value;
    return ['true', '1', 'on', 'yes'].includes(String(value).toLowerCase());
  }
  if (options.length > 0) {
    const values = Array.isArray(value) ? value : [value];
    const mapped = values.map((entry) => {
      const found = options.find((option) => String(option.value) === String(entry) || String(option.name ?? '') === String(entry));
      return found ? found.value : entry;
    });
    return Array.isArray(value) ? mapped : mapped[0];
  }
  if (type === 'categories' || name === 'categories' || /categor/i.test(provider)) {
    return parseCategoryList(value);
  }
  if (type === 'number') {
    if (typeof value === 'number') return value;
    const numberValue = Number(String(value).trim());
    return String(value).trim() !== '' && Number.isFinite(numberValue) ? numberValue : value;
  }
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value.trim() : value;
}

/** Flatten Prowlarr schema entries and their presets, then keep Torrent indexers only. */
export function buildCatalogEntries(schema: RawProwlarrIndexer[]): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  const usedIds = new Set<string>();

  for (const raw of schema) {
    if (!raw || typeof raw !== 'object') continue;
    const templates: RawProwlarrIndexer[] = Array.isArray(raw.presets) && raw.presets.length > 0 ? raw.presets : [raw];
    for (const candidate of templates) {
      if (!candidate || typeof candidate !== 'object') continue;
      if (!isTorrentProtocol(candidate.protocol)) continue;
      const implementation = String(candidate.implementation ?? raw.implementation ?? '');
      const configContract = String(candidate.configContract ?? raw.configContract ?? '');
      const definitionName = String(candidate.definitionName ?? '');
      const name = String(candidate.name ?? '').trim() || definitionName || implementation || 'Unnamed indexer';
      const indexerUrls = (
        Array.isArray(candidate.indexerUrls) && candidate.indexerUrls.length > 0 ? candidate.indexerUrls : Array.isArray(raw.indexerUrls) ? raw.indexerUrls : []
      ).filter((url): url is string => typeof url === 'string' && url.trim() !== '');
      const baseKey = `${implementation}|${configContract}|${definitionName}|${name}|${indexerUrls.join(',')}`;
      let id = createHash('sha1').update(baseKey).digest('hex').slice(0, 12);
      let counter = 1;
      while (usedIds.has(id)) {
        id = createHash('sha1').update(`${baseKey}|${counter}`).digest('hex').slice(0, 12);
        counter += 1;
      }
      usedIds.add(id);
      const fields = (Array.isArray(candidate.fields) ? candidate.fields : []).map((field) => withProviderOptions(field, indexerUrls));
      const template: RawProwlarrIndexer = { ...candidate, fields, presets: [] };
      const summary: ProwlarrCatalogSummaryDto = {
        id,
        name,
        description: stripHtml(candidate.description ?? raw.description ?? '').slice(0, 400),
        implementation,
        configContract,
        language: String(candidate.language ?? raw.language ?? ''),
        indexerUrls,
        fieldCount: fields.filter(displayField).length,
      };
      entries.push({ id, template, summary });
    }
  }
  return entries.sort((a, b) => a.summary.name.localeCompare(b.summary.name));
}

export class ProwlarrClient {
  constructor(
    private readonly config: ProwlarrConfig,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  private async request<T>(method: string, apiPath: string, options: { body?: unknown; timeoutMs?: number; label?: string } = {}): Promise<T> {
    const label = 'Prowlarr';
    const url = apiUrl(this.config.url, apiPath);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
      'X-Api-Key': this.config.apiKey,
    };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetchWithTimeout(
      this.fetchImpl,
      url,
      { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) },
      options.label ?? label,
      options.timeoutMs ?? 25_000,
    );
    const body = await readBodyText(response, 12_000_000);
    if (!response.ok) {
      const rawDetail = extractErrorMessage(body) ?? '';
      const detail = redactSecrets(rawDetail, [this.config.apiKey]);
      if (response.status === 401 || response.status === 403) {
        throw upstream('Prowlarr rejected the API key. Check the key in Prowlarr under Settings > General.', 502);
      }
      if (response.status === 404) {
        throw upstream('The Prowlarr API was not found. Check the URL (usually http://host:9696).', 502);
      }
      if (response.status === 400 || response.status === 422) {
        throw badRequest(`Prowlarr could not add the indexer: ${detail || 'the settings were rejected.'}`);
      }
      throw upstream(`Prowlarr returned HTTP ${response.status}.${detail ? ` ${detail}` : ''}`);
    }
    if (!body.trim()) return undefined as T;
    try {
      return JSON.parse(body) as T;
    } catch {
      throw upstream('Prowlarr returned an unexpected response. Check the URL.');
    }
  }

  async listIndexersRaw(timeoutMs?: number): Promise<RawProwlarrIndexer[]> {
    const data = await this.request<unknown>('GET', '/api/v1/indexer', { timeoutMs });
    if (!Array.isArray(data)) throw upstream('Prowlarr returned an unexpected indexer list.');
    return data as RawProwlarrIndexer[];
  }

  async listIndexers(): Promise<ProwlarrIndexerSummary[]> {
    const raw = await this.listIndexersRaw(18_000);
    return raw
      .filter((item) => item && typeof item === 'object' && typeof item.id === 'number')
      .map((item) => ({
        id: item.id as number,
        name: String(item.name ?? `Indexer ${item.id}`),
        enable: Boolean(item.enable),
        protocol: String(item.protocol ?? '').toLowerCase(),
        privacy: String(item.privacy ?? ''),
        indexerUrls: Array.isArray(item.indexerUrls) ? item.indexerUrls.filter((url): url is string => typeof url === 'string') : [],
        supportsSearch: Boolean(item.supportsSearch),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async getSchema(): Promise<RawProwlarrIndexer[]> {
    const data = await this.request<unknown>('GET', '/api/v1/indexer/schema', { timeoutMs: 30_000 });
    if (!Array.isArray(data)) throw upstream('Prowlarr returned an unexpected indexer catalog.');
    return data as RawProwlarrIndexer[];
  }

  async getAppProfileId(): Promise<number> {
    const data = await this.request<unknown>('GET', '/api/v1/appprofile', { timeoutMs: 15_000 });
    if (Array.isArray(data)) {
      const first = data.find((item): item is { id: number } => Boolean(item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'number'));
      if (first) return first.id;
    }
    throw upstream('Prowlarr has no app profile yet. Open Prowlarr and create one, then try again.');
  }

  async createIndexer(template: RawProwlarrIndexer, input: { name: string; fields: Record<string, unknown>; appProfileId: number }): Promise<{ id: number; name: string }> {
    const rawTemplateFields = Array.isArray(template.fields) ? template.fields : [];
    const fields = rawTemplateFields.map((field) => {
      const name = String(field.name ?? '');
      const provided = name && Object.prototype.hasOwnProperty.call(input.fields, name) ? input.fields[name] : field.value;
      return { ...field, value: coerceFieldValue(field, provided) };
    });
    const priority = Number.isFinite(template.priority) ? Math.min(Math.max(template.priority as number, 1), 50) : 25;
    const payload: Record<string, unknown> = {
      ...template,
      id: 0,
      name: input.name,
      enable: true,
      redirect: true,
      priority,
      appProfileId: input.appProfileId,
      tags: [],
      fields,
    };
    delete payload.presets;
    const created = await this.request<unknown>('POST', '/api/v1/indexer', { body: payload, timeoutMs: 60_000 });
    if (!created || typeof created !== 'object' || typeof (created as { id?: unknown }).id !== 'number') {
      throw upstream('Prowlarr added the indexer but did not return its ID.');
    }
    const createdRecord = created as { id: number; name?: string };
    return { id: createdRecord.id, name: String(createdRecord.name ?? input.name) };
  }
}

export class ProwlarrCatalog {
  private entries = new Map<string, CatalogEntry>();
  private loadedAt = 0;
  private loading: Promise<void> | null = null;
  private readonly ttlMs: number;

  constructor(
    private readonly client: () => ProwlarrClient,
    private readonly now: () => number = () => Date.now(),
    ttlMs = 5 * 60 * 1000,
  ) {
    this.ttlMs = ttlMs;
  }

  clear(): void {
    this.entries.clear();
    this.loadedAt = 0;
    this.loading = null;
  }

  private async ensureFresh(): Promise<void> {
    if (this.entries.size > 0 && this.now() - this.loadedAt < this.ttlMs) return;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const schema = await this.client().getSchema();
      const entries = buildCatalogEntries(schema);
      if (entries.length === 0) {
        throw upstream('Prowlarr returned no Torrent indexers in its catalog.');
      }
      this.entries = new Map(entries.map((entry) => [entry.id, entry]));
      this.loadedAt = this.now();
    })();
    try {
      await this.loading;
    } finally {
      this.loading = null;
    }
  }

  async list(): Promise<ProwlarrCatalogSummaryDto[]> {
    await this.ensureFresh();
    return [...this.entries.values()].map((entry) => ({ ...entry.summary, indexerUrls: [...entry.summary.indexerUrls] }));
  }

  async detail(id: string): Promise<ProwlarrCatalogDetailDto> {
    await this.ensureFresh();
    let entry = this.entries.get(id);
    if (!entry) {
      this.clear();
      await this.ensureFresh();
      entry = this.entries.get(id);
    }
    if (!entry) throw notFound('That indexer is not in Prowlarr’s catalog. Reload the catalog and try again.');
    const fields = (entry.template.fields ?? []).filter(displayField).map(publicField);
    return { ...entry.summary, indexerUrls: [...entry.summary.indexerUrls], fields };
  }

  async template(id: string): Promise<RawProwlarrIndexer> {
    await this.ensureFresh();
    let entry = this.entries.get(id);
    if (!entry) {
      this.clear();
      await this.ensureFresh();
      entry = this.entries.get(id);
    }
    if (!entry) throw notFound('That indexer is not in Prowlarr’s catalog. Reload the catalog and try again.');
    return entry.template;
  }
}

export function describeProwlarrFailure(error: unknown, secrets: string[] = []): string {
  return redactSecrets(error instanceof AppError ? error.message : asErrorMessage(error), secrets);
}
