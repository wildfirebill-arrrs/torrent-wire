import { badRequest, upstream } from './errors';
import type { FetchLike } from './dto';

export const USER_AGENT = 'TorrentWire/1.0';

/** Normalize a base URL. Adds http:// when no scheme is given and removes a trailing slash. */
export function normalizeBaseUrl(raw: string, label = 'URL', stripSuffixes: string[] = []): string {
  let value = raw.trim();
  if (!value) throw badRequest(`${label} is required.`);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw badRequest(`${label} is not a valid URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw badRequest(`${label} must start with http:// or https://.`);
  }
  if (url.username || url.password) {
    throw badRequest(`${label} must not contain a username or password. Enter credentials in their own fields.`);
  }
  url.hash = '';
  url.search = '';
  let pathname = url.pathname.replace(/\/+$/, '');
  for (const suffix of stripSuffixes) {
    if (pathname.toLowerCase().endsWith(suffix.toLowerCase())) {
      pathname = pathname.slice(0, -suffix.length).replace(/\/+$/, '');
      break;
    }
  }
  return `${url.origin}${pathname === '/' ? '' : pathname}`;
}

export function normalizeApiPath(raw: string | undefined, fallback = '/api'): string {
  let value = (raw ?? '').trim();
  if (!value) return fallback;
  if (/^https?:\/\//i.test(value)) {
    throw badRequest('API path must be a path such as /api, not a full URL.');
  }
  if (!value.startsWith('/')) value = `/${value}`;
  value = value.replace(/\/+$/, '');
  return value || fallback;
}

/** Join a normalized base URL and an API path. */
export function apiUrl(baseUrl: string, apiPath: string, query?: Record<string, string | number | undefined | null>): string {
  const path = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}${path}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

/** Append an endpoint segment (for example /api, /jsonrpc) unless it is already there. */
export function appendEndpoint(baseUrl: string, endpoint: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  if (cleanBase.toLowerCase().endsWith(cleanEndpoint.toLowerCase())) return cleanBase;
  return `${cleanBase}${cleanEndpoint}`;
}

export function safeHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return rawUrl;
  }
}

export function describeNetworkError(error: unknown, label: string, timeoutMs?: number): string {
  const err = error as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
    return timeoutMs
      ? `${label} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`
      : `${label} did not answer in time.`;
  }
  const code = err?.cause?.code ?? '';
  if (code === 'ECONNREFUSED') return `Could not reach ${label}. The connection was refused. Check the URL and port.`;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Could not reach ${label}. The host name was not found.`;
  if (code === 'ECONNRESET') return `${label} closed the connection. Try again.`;
  if (code === 'CERT_HAS_EXPIRED' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'SELF_SIGNED_CERT_IN_CHAIN' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') {
    return `Could not verify the TLS certificate for ${label}. Check the URL and certificate.`;
  }
  if (err?.name === 'TypeError' && /fetch failed/i.test(err.message ?? '')) {
    return `Could not reach ${label}. Check the URL and network.`;
  }
  return `${label} request failed: ${err?.message ?? 'unknown network error'}`;
}

export async function readBodyText(response: Response, limit = 2_000_000): Promise<string> {
  const text = await response.text();
  if (text.length > limit) throw upstream('The server sent a response that is too large.');
  return text;
}

/** Pull a useful message from JSON or XML error bodies without echoing the request URL. */
export function extractErrorMessage(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const data = JSON.parse(trimmed) as unknown;
      return messageFromJson(data);
    } catch {
      // Fall through to plain text.
    }
  }
  const errorTag = /<error\b([^>]*)\/?>/i.exec(trimmed);
  if (errorTag) {
    const attrs = errorTag[1] ?? '';
    const desc = /\bdescription\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? /\bmessage\s*=\s*"([^"]*)"/i.exec(attrs)?.[1];
    const code = /\bcode\s*=\s*"([^"]*)"/i.exec(attrs)?.[1];
    if (desc) return decodeBasicEntities(desc);
    if (code) return `error code ${code}`;
  }
  if (/<html|<!doctype html/i.test(trimmed)) return null;
  const firstLine = trimmed.split(/\r?\n/).find((line) => line.trim());
  return firstLine ? firstLine.trim().slice(0, 240) : null;
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

export function messageFromJson(data: unknown): string | null {
  if (typeof data === 'string') return data;
  if (Array.isArray(data)) {
    const messages = data.map((item) => messageFromJson(item)).filter((item): item is string => Boolean(item));
    const unique = [...new Set(messages)];
    return unique.length ? unique.join(' ') : null;
  }
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  for (const key of ['errorMessage', 'error', 'message', 'detail', 'title', 'description']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (value && typeof value === 'object') {
      const nested = messageFromJson(value);
      if (nested) return nested;
    }
  }
  if (Array.isArray(record.errors) || Array.isArray(record.validationFailures)) {
    return messageFromJson(record.errors ?? record.validationFailures);
  }
  if (Array.isArray(record.properties)) return messageFromJson(record.properties);
  return null;
}

/** JSON fetch with timeout and uniform network error messages. Does not include query strings in errors. */
export async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  label: string,
  timeoutMs: number,
): Promise<Response> {
  try {
    return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
  } catch (error) {
    throw upstream(describeNetworkError(error, label, timeoutMs), 502);
  }
}
