import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import type { IndexerDto } from '../shared/types';
import type { FetchLike } from './dto';
import { AppError, asErrorMessage, redactSecrets, upstream } from './errors';
import { apiUrl, describeNetworkError, extractErrorMessage, fetchWithTimeout, readBodyText, USER_AGENT } from './net';
import type { IndexerConfig } from './store';

export interface ParsedRelease {
  guid: string;
  title: string;
  /** An HTTP(S) .torrent URL or a magnet URI. */
  downloadUrl: string;
  publishedAt: string | null;
  categoryIds: number[];
  categoryLabel: string | null;
  sizeBytes: number | null;
  seeders: number | null;
  leechers: number | null;
  files: number | null;
  detailsUrl: string | null;
}

export interface SearchOptions {
  /** A search query. Leave undefined for the latest feed. */
  q?: string;
  limit?: number;
  /** A top-level Torznab category, for example 2000. */
  category?: number;
  timeoutMs?: number;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: true,
  htmlEntities: true,
  isArray: (name) => name === 'item' || name === 'attr' || name === 'enclosure' || name === 'category',
});

function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function textOf(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return textOf(value[0]);
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return textOf(obj['#text'] ?? obj.__cdata ?? obj.value ?? '');
  }
  return '';
}

function prop(obj: unknown, ...keys: string[]): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  const record = obj as Record<string, unknown>;
  for (const key of keys) {
    if (record[key] !== undefined) return record[key];
  }
  return undefined;
}

function toFiniteInt(value: unknown): number | null {
  const raw = textOf(value);
  if (!raw) return null;
  const parsed = Number.parseInt(raw.replace(/,/g, ''), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function toIsoDate(value: unknown): string | null {
  const raw = textOf(value);
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function isMagnet(raw: string): boolean {
  return /^magnet:\?/i.test(raw.trim());
}

function resolveDownloadUrl(raw: string, base: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isMagnet(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

function resolveHttpUrl(raw: string, base: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || isMagnet(trimmed)) return null;
  try {
    const url = new URL(trimmed, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

function normalizeAttrPairs(raw: unknown): Array<{ name: string; value: string }> {
  const pairs: Array<{ name: string; value: string }> = [];
  for (const entry of toArray(raw)) {
    if (entry && typeof entry === 'object') {
      const name = textOf(prop(entry, '@_name', 'name', '@name'));
      const value = textOf(prop(entry, '@_value', 'value', '@value'));
      if (name && value !== '') pairs.push({ name: name.toLowerCase(), value });
    }
  }
  return pairs;
}

function getEnclosureUrl(item: unknown): { url: string; length: number | null } {
  const enclosure = toArray(prop(item, 'enclosure'))[0];
  if (typeof enclosure === 'string') return { url: enclosure.trim(), length: null };
  if (enclosure && typeof enclosure === 'object') {
    const url = textOf(prop(enclosure, '@_url', 'url'));
    const length = toFiniteInt(prop(enclosure, '@_length', 'length'));
    return { url, length };
  }
  return { url: '', length: null };
}

function normalizeItem(
  item: unknown,
  baseUrl: string,
  options: { jsonCategory?: unknown; jsonLink?: unknown; jsonGuid?: unknown; jsonPubDate?: unknown; jsonMagnet?: unknown },
): ParsedRelease | null {
  const title = textOf(prop(item, 'title')).replace(/\s+/g, ' ').trim();
  if (!title) return null;

  const attrs = normalizeAttrPairs(prop(item, 'attr', 'attributes', '@attr'));
  const attrValues = (name: string): string[] => attrs.filter((attr) => attr.name === name).map((attr) => attr.value);
  const firstAttr = (name: string): string | null => attrValues(name)[0] ?? null;

  const enclosure = getEnclosureUrl(item);
  const magnetAttr = firstAttr('magneturl') ?? textOf(options.jsonMagnet);
  const linkText = textOf(prop(item, 'link'));
  const jsonLinkText = textOf(options.jsonLink);
  // A magnet URI can be in a torznab attribute or in <link>. Prefer it over an HTTP torrent URL.
  const magnetLink = [magnetAttr, linkText, jsonLinkText].find((value) => value && isMagnet(value));
  const rawLink = magnetLink || enclosure.url || linkText || jsonLinkText || magnetAttr;
  const downloadUrl = resolveDownloadUrl(rawLink, baseUrl);
  if (!downloadUrl) return null;

  const categoryIds: number[] = [];
  for (const value of attrValues('category')) {
    const id = toFiniteInt(value);
    if (id !== null) categoryIds.push(id);
  }
  let rssCategoryLabel: string | null = null;
  const categoryNodes = [...toArray(prop(item, 'category')), ...toArray(options.jsonCategory)];
  for (const node of categoryNodes) {
    if (node && typeof node === 'object') {
      const id = toFiniteInt(prop(node, '@_id', '@id', 'id'));
      if (id !== null) categoryIds.push(id);
      const label = textOf(prop(node, '@_name', '@name', 'name', '#text'));
      if (label && !/^\d+$/.test(label) && !rssCategoryLabel) rssCategoryLabel = label;
    } else {
      const value = textOf(node);
      if (/^\d+$/.test(value)) {
        categoryIds.push(Number.parseInt(value, 10));
      } else if (value && !rssCategoryLabel) {
        rssCategoryLabel = value;
      }
    }
  }
  const uniqueCategories = [...new Set(categoryIds.filter((id) => id > 0 && id < 10_000_000))];
  const fallbackCategory = firstAttr('category');
  const categoryLabel = rssCategoryLabel ?? (fallbackCategory && !/^\d+$/.test(fallbackCategory) ? fallbackCategory : null);

  const sizeAttr = toFiniteInt(firstAttr('size'));
  const sizeBytes = sizeAttr ?? enclosure.length ?? null;
  const seeders = toFiniteInt(firstAttr('seeders')) ?? toFiniteInt(firstAttr('grabs'));
  const leechers = toFiniteInt(firstAttr('peers')) ?? toFiniteInt(firstAttr('leechers'));

  const rawGuid =
    textOf(prop(item, 'guid')) ||
    textOf(prop(item, 'guid', '#text')) ||
    textOf(options.jsonGuid) ||
    firstAttr('guid') ||
    downloadUrl;
  const guid = rawGuid || createHash('sha1').update(`${title}|${textOf(prop(item, 'pubDate'))}`).digest('hex');

  const publishedAt =
    toIsoDate(prop(item, 'pubDate')) ??
    toIsoDate(options.jsonPubDate) ??
    toIsoDate(firstAttr('publishdate')) ??
    null;

  const rawDetails =
    firstAttr('details') ||
    firstAttr('comments') ||
    textOf(prop(item, 'comments')) ||
    (rawGuid && /^https?:\/\//i.test(rawGuid) ? rawGuid : '') ||
    (isMagnet(downloadUrl) && /^https?:\/\//i.test(linkText) ? linkText : '');

  return {
    guid,
    title,
    downloadUrl,
    publishedAt,
    categoryIds: uniqueCategories,
    categoryLabel,
    sizeBytes,
    seeders,
    leechers,
    files: toFiniteInt(firstAttr('files')),
    detailsUrl: resolveHttpUrl(rawDetails, baseUrl),
  };
}

interface TorznabError {
  code?: string;
  description: string;
}

function errorFromJson(data: unknown): TorznabError | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  const err = record.error;
  if (!err) return null;
  if (typeof err === 'string') return { description: err };
  if (typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    const description = textOf(obj.description ?? obj.message ?? obj.error) || 'Unknown error';
    const code = textOf(obj.code) || undefined;
    return { code, description };
  }
  return null;
}

function parseXmlError(doc: unknown): TorznabError | null {
  if (!doc || typeof doc !== 'object') return null;
  const root = (doc as Record<string, unknown>).error;
  if (root === undefined) return null;
  const first = Array.isArray(root) ? root[0] : root;
  if (typeof first === 'string') return { description: first.trim() || 'Unknown error' };
  if (first && typeof first === 'object') {
    const obj = first as Record<string, unknown>;
    const description = textOf(prop(obj, '@_description', 'description', '#text')) || 'Unknown error';
    const code = textOf(prop(obj, '@_code', 'code')) || undefined;
    return { code, description };
  }
  return { description: 'Unknown error' };
}

function errorToAppError(err: TorznabError): AppError {
  const suffix = err.code ? ` (code ${err.code})` : '';
  return upstream(`Indexer error${suffix}: ${err.description}`);
}

const API_PATH_HINT = 'Check the API path (usually /api, or Jackett’s Torznab path).';

function parseJsonTorznab(body: string, requestUrl: string): { releases: ParsedRelease[]; total: number | null } {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw upstream('Indexer returned invalid JSON.');
  }
  const apiError = errorFromJson(data);
  if (apiError) throw errorToAppError(apiError);
  if (!data || typeof data !== 'object') throw upstream('Indexer returned an unexpected JSON response.');
  const record = data as Record<string, unknown>;
  const channel = (record.channel && typeof record.channel === 'object' ? record.channel : record) as Record<string, unknown>;
  const rawItems = channel.item ?? channel.items ?? record.item ?? record.items ?? [];
  const total = toFiniteInt(prop(channel.response, '@_total', 'total'));
  const releases: ParsedRelease[] = [];
  for (const item of toArray(rawItems)) {
    const parsed = normalizeItem(item, requestUrl, {
      jsonCategory: prop(item, 'category', 'categories'),
      jsonLink: prop(item, 'link'),
      jsonGuid: prop(item, 'guid'),
      jsonPubDate: prop(item, 'pubDate', 'publishDate', 'posted'),
      jsonMagnet: prop(item, 'magneturl', 'magnetUrl', 'magnet'),
    });
    if (parsed) releases.push(parsed);
  }
  return { releases, total };
}

/**
 * Parse a Torznab search response (XML, with JSON as a fallback).
 * Throws AppError with a useful message for error payloads and HTML pages.
 */
export function parseTorznab(body: string, requestUrl: string): { releases: ParsedRelease[]; total: number | null } {
  const trimmed = body.replace(/^\uFEFF/, '').trim();
  if (!trimmed) throw upstream('Indexer returned an empty response.');
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseJsonTorznab(trimmed, requestUrl);
  }
  if (!trimmed.startsWith('<')) {
    throw upstream(`Indexer returned an unexpected response. ${API_PATH_HINT}`);
  }
  if (/^(?:<!doctype\s+html|<html[\s>])/i.test(trimmed)) {
    throw upstream(`Indexer returned a web page instead of Torznab XML. ${API_PATH_HINT}`);
  }
  let doc: unknown;
  try {
    doc = xmlParser.parse(trimmed);
  } catch (error) {
    throw upstream(`Indexer returned invalid XML. ${asErrorMessage(error)}`);
  }
  const apiError = parseXmlError(doc);
  if (apiError) throw errorToAppError(apiError);
  const root = doc as Record<string, unknown>;
  if (root.html !== undefined) {
    throw upstream(`Indexer returned a web page instead of Torznab XML. ${API_PATH_HINT}`);
  }
  if (root.caps !== undefined) return { releases: [], total: null };
  const rss = root.rss as Record<string, unknown> | undefined;
  if (!rss || typeof rss !== 'object') {
    throw upstream(`Indexer returned XML that is not a Torznab feed. ${API_PATH_HINT}`);
  }
  const channel = (rss.channel ?? {}) as Record<string, unknown>;
  const total = toFiniteInt(prop(channel.response, '@_total', 'total'));
  const releases: ParsedRelease[] = [];
  for (const item of toArray(channel.item)) {
    const parsed = normalizeItem(item, requestUrl, {});
    if (parsed) releases.push(parsed);
  }
  return { releases, total };
}

/** Detect a Torznab/JSON error payload without fully parsing items. */
export function findTorznabError(body: string): TorznabError | null {
  const trimmed = body.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return errorFromJson(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }
  const match = /<error\b([^>]*?)\/?>/i.exec(trimmed);
  if (match) {
    const attrs = match[1] ?? '';
    const description =
      /\bdescription\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? /\bmessage\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? 'Unknown error';
    const code = /\bcode\s*=\s*"([^"]*)"/i.exec(attrs)?.[1];
    return { code, description };
  }
  return null;
}

export function buildIndexerQueryUrl(indexer: Pick<IndexerConfig, 'baseUrl' | 'apiPath' | 'apiKey' | 'categories' | 'feedQuery'>, options: SearchOptions): string {
  const isFeed = options.q === undefined;
  let q = options.q;
  if (isFeed) q = indexer.feedQuery || undefined;
  else q = q?.trim() || undefined;
  const categories = options.category ? [options.category] : indexer.categories;
  const query: Record<string, string | number | undefined> = {
    t: 'search',
    apikey: indexer.apiKey || undefined,
    limit: Math.min(Math.max(options.limit ?? 50, 1), 100),
    extended: '1',
    q,
    cat: categories.length ? categories.join(',') : undefined,
  };
  return apiUrl(indexer.baseUrl, indexer.apiPath, query);
}

function httpStatusError(label: string, status: number, body: string, apiKey: string, apiPath: string): AppError {
  const rawDetail = findTorznabError(body)?.description ?? extractErrorMessage(body) ?? '';
  const detail = redactSecrets(rawDetail, [apiKey]).trim();
  const extra = detail && !/api.?key|credential/i.test(detail) ? ` ${detail}` : '';
  if (status === 401 || status === 403) {
    return upstream(`${label} rejected the API key (HTTP ${status}).${extra}`);
  }
  if (status === 404) {
    return upstream(`${label} API endpoint was not found at ${apiPath}. Check the URL and API path.`);
  }
  if (status === 429) {
    return upstream(`${label} rate limit reached (HTTP 429).${extra || ' Try again later.'}`);
  }
  if (status >= 500) {
    return upstream(`${label} returned a server error (HTTP ${status}).${extra}`);
  }
  return upstream(`${label} returned HTTP ${status}.${extra}`);
}

export class TorznabClient {
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  async search(indexer: IndexerConfig, options: SearchOptions = {}): Promise<{ releases: ParsedRelease[]; total: number | null }> {
    const label = indexer.name;
    const url = buildIndexerQueryUrl(indexer, options);
    const response = await fetchWithTimeout(
      this.fetchImpl,
      url,
      {
        method: 'GET',
        headers: {
          Accept: 'application/rss+xml, application/xml, text/xml, application/json;q=0.9',
          'User-Agent': USER_AGENT,
        },
      },
      label,
      options.timeoutMs ?? 25_000,
    );
    const body = await readBodyText(response, 8_000_000);
    if (!response.ok) {
      throw httpStatusError(label, response.status, body, indexer.apiKey, indexer.apiPath);
    }
    try {
      return parseTorznab(body, url);
    } catch (error) {
      const message = redactSecrets(asErrorMessage(error), [indexer.apiKey]);
      if (error instanceof AppError) throw upstream(`${label}: ${message}`);
      throw upstream(`${label}: ${message}`);
    }
  }

  async test(indexer: IndexerConfig, timeoutMs = 20_000): Promise<{ title: string }> {
    const label = indexer.name;
    const url = apiUrl(indexer.baseUrl, indexer.apiPath, { t: 'caps', apikey: indexer.apiKey || undefined });
    let response: Response;
    try {
      response = await fetchWithTimeout(
        this.fetchImpl,
        url,
        {
          method: 'GET',
          headers: {
            Accept: 'application/xml, text/xml, application/rss+xml, application/json;q=0.9',
            'User-Agent': USER_AGENT,
          },
        },
        label,
        timeoutMs,
      );
    } catch (error) {
      if (error instanceof AppError) throw upstream(redactSecrets(error.message, [indexer.apiKey]));
      throw upstream(describeNetworkError(error, label, timeoutMs));
    }
    const body = await readBodyText(response, 2_000_000);
    const apiError = findTorznabError(body);
    if (apiError) {
      throw upstream(`${label} returned an error${apiError.code ? ` (code ${apiError.code})` : ''}: ${redactSecrets(apiError.description, [indexer.apiKey])}`, 502);
    }
    if (!response.ok) {
      throw httpStatusError(label, response.status, body, indexer.apiKey, indexer.apiPath);
    }
    const trimmed = body.trim();
    if (!trimmed.startsWith('<')) {
      throw upstream(`${label} did not return a Torznab capabilities document. Check the URL and API path.`);
    }
    if (!/<caps[\s>]/i.test(trimmed) && !/<rss[\s>]/i.test(trimmed)) {
      throw upstream(`${label} did not return a Torznab capabilities document. Check the URL and API path.`);
    }
    const title = /<server\b[^>]*\btitle="([^"]*)"/i.exec(trimmed)?.[1] ?? label;
    return { title: title.replace(/&amp;/g, '&') || label };
  }
}

/** Small helper for tests and callers that need an indexer DTO's API-key hint. */
export function describeIndexer(indexer: Pick<IndexerDto, 'name' | 'kind'>): string {
  if (indexer.kind === 'jackett') return `${indexer.name} (Jackett)`;
  if (indexer.kind === 'prowlarr') return `${indexer.name} (Prowlarr)`;
  return indexer.name;
}
