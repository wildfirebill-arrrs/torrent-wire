import { AppError, asErrorMessage, redactSecrets, upstream } from './errors';
import type { FetchLike } from './dto';
import { appendEndpoint, describeNetworkError, extractErrorMessage, fetchWithTimeout, readBodyText } from './net';
import type { DownloaderConfig } from './store';
import { TRANSMISSION_LABELS_RPC_VERSION, type DownloaderCategoryInfoDto, type QuiInstanceDto } from '../shared/types';

export interface DeliveryPayload {
  title: string;
  filename: string;
  /** The .torrent bytes to upload. When null, the client receives sourceUrl (a magnet or link fallback). */
  torrent: Buffer | null;
  /** An HTTP(S) .torrent URL or a magnet URI. */
  sourceUrl: string;
  /** The category or label to assign, already resolved from the send override or client default. */
  category: string;
}

export interface DeliveryResult {
  remoteId: string | null;
  transfer: 'upload' | 'link';
}

function basicAuthHeader(username: string, password: string): Record<string, string> {
  if (!username && !password) return {};
  const token = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
  return { Authorization: `Basic ${token}` };
}

function safeUpstreamDetail(body: string, secrets: string[]): string {
  const raw = extractErrorMessage(body) ?? '';
  return redactSecrets(raw, secrets).slice(0, 300).trim();
}

function cookiesFrom(headers: Headers): string {
  const maybe = headers as Headers & { getSetCookie?: () => string[] };
  const raw = typeof maybe.getSetCookie === 'function' ? maybe.getSetCookie() : [headers.get('set-cookie') ?? ''];
  return raw
    .filter(Boolean)
    .map((entry) => entry.split(';')[0]?.trim() ?? '')
    .filter(Boolean)
    .join('; ');
}

// ---------------------------------------------------------------------------
// qBittorrent (WebUI API v2)
// ---------------------------------------------------------------------------

function qbApiUrl(downloader: Pick<DownloaderConfig, 'url'>, path: string): string {
  return `${downloader.url.replace(/\/+$/, '')}/api/v2${path}`;
}

function qbHttpError(status: number, body: string, label: string, secrets: string[]): AppError {
  const detail = safeUpstreamDetail(body, secrets);
  if (status === 401 || status === 403) {
    return upstream(`${label} rejected the request (HTTP ${status}). Check the username and password, or its Web UI login bypass setting.`);
  }
  if (status === 404) {
    return upstream(`${label} API was not found at /api/v2. Check that the Web UI is enabled and the URL is right.`);
  }
  return upstream(`${label} returned HTTP ${status}.${detail ? ` ${detail}` : ''}`);
}

async function qbLogin(downloader: DownloaderConfig, fetchImpl: FetchLike, timeoutMs: number): Promise<string> {
  if (!downloader.username && !downloader.password) return '';
  const label = downloader.name;
  const secrets = [downloader.password];
  const url = qbApiUrl(downloader, '/auth/login');
  const body = new URLSearchParams({ username: downloader.username, password: downloader.password }).toString();
  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'POST',
        headers: {
          Accept: 'text/plain',
          'Content-Type': 'application/x-www-form-urlencoded',
          Referer: downloader.url,
          Origin: downloader.url,
        },
        body,
      },
      label,
      timeoutMs,
    );
  } catch (error) {
    throw upstream(redactSecrets(asErrorMessage(error), secrets));
  }
  const text = (await readBodyText(response, 20_000)).trim();
  if (!response.ok) throw qbHttpError(response.status, text, label, secrets);
  if (/^fails/i.test(text)) {
    throw upstream(`${label} rejected the username or password.`);
  }
  if (text && !/^ok/i.test(text)) {
    throw upstream(`${label} did not answer the login request. Check the URL (usually http://host:8080).`);
  }
  return cookiesFrom(response.headers);
}

function qbHeaders(downloader: DownloaderConfig, cookie: string, accept: string): Record<string, string> {
  return {
    Accept: accept,
    Referer: downloader.url,
    Origin: downloader.url,
    ...(cookie ? { Cookie: cookie } : {}),
  };
}

async function qbAdd(
  downloader: DownloaderConfig,
  payload: DeliveryPayload,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<{ remoteId: string | null }> {
  const label = downloader.name;
  const secrets = [downloader.password];
  try {
    const cookie = await qbLogin(downloader, fetchImpl, timeoutMs);
    const form = new FormData();
    if (payload.torrent) {
      const bytes = new Uint8Array(payload.torrent.byteLength);
      bytes.set(payload.torrent);
      form.append('torrents', new Blob([bytes], { type: 'application/x-bittorrent' }), payload.filename);
    } else {
      form.append('urls', payload.sourceUrl);
    }
    if (payload.category) form.append('category', payload.category);
    const response = await fetchWithTimeout(
      fetchImpl,
      qbApiUrl(downloader, '/torrents/add'),
      { method: 'POST', headers: qbHeaders(downloader, cookie, 'text/plain, */*'), body: form },
      label,
      timeoutMs,
    );
    const body = (await readBodyText(response, 200_000)).trim();
    if (!response.ok) throw qbHttpError(response.status, body, label, secrets);
    if (/^fails/i.test(body)) {
      const detail = safeUpstreamDetail(body, secrets);
      throw upstream(`${label} did not accept the torrent.${detail ? ` ${detail}` : ' Check for a duplicate or a full queue.'}`);
    }
    return { remoteId: null };
  } catch (error) {
    if (error instanceof AppError) throw upstream(redactSecrets(error.message, secrets));
    throw upstream(redactSecrets(asErrorMessage(error), secrets));
  }
}

function normalizeCategoryNames(value: unknown): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const add = (raw: unknown): void => {
    if (typeof raw !== 'string') return;
    const name = raw.trim();
    if (!name || name.length > 80) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    names.push(name);
  };
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === 'string') add(entry);
      else if (entry && typeof entry === 'object') add((entry as Record<string, unknown>).name);
    }
  } else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const name =
        entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).name === 'string'
          ? (entry as Record<string, unknown>).name
          : key;
      add(name);
    }
  }
  return names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

async function qbListCategories(downloader: DownloaderConfig, fetchImpl: FetchLike, timeoutMs: number): Promise<string[]> {
  const label = downloader.name;
  const secrets = [downloader.password];
  try {
    const cookie = await qbLogin(downloader, fetchImpl, timeoutMs);
    const response = await fetchWithTimeout(
      fetchImpl,
      qbApiUrl(downloader, '/torrents/categories'),
      { method: 'GET', headers: qbHeaders(downloader, cookie, 'application/json') },
      label,
      timeoutMs,
    );
    const body = (await readBodyText(response, 500_000)).trim();
    if (!response.ok) throw qbHttpError(response.status, body, label, secrets);
    let parsed: unknown = {};
    if (body) {
      try {
        parsed = JSON.parse(body);
      } catch {
        throw upstream(`${label} returned an unexpected category list.`);
      }
    }
    return normalizeCategoryNames(parsed);
  } catch (error) {
    if (error instanceof AppError) throw upstream(redactSecrets(error.message, secrets));
    throw upstream(redactSecrets(asErrorMessage(error), secrets));
  }
}

async function qbTest(downloader: DownloaderConfig, fetchImpl: FetchLike, timeoutMs: number): Promise<{ version: string; message: string }> {
  const label = downloader.name;
  const secrets = [downloader.password];
  try {
    const cookie = await qbLogin(downloader, fetchImpl, timeoutMs);
    const response = await fetchWithTimeout(
      fetchImpl,
      qbApiUrl(downloader, '/app/version'),
      { method: 'GET', headers: qbHeaders(downloader, cookie, 'text/plain, application/json;q=0.9') },
      label,
      timeoutMs,
    );
    const body = (await readBodyText(response, 200_000)).trim();
    if (!response.ok) throw qbHttpError(response.status, body, label, secrets);
    const version = body && body.length <= 80 ? body : 'unknown version';
    return { version, message: `Connected to qBittorrent ${version}.` };
  } catch (error) {
    if (error instanceof AppError) throw upstream(redactSecrets(error.message, secrets));
    throw upstream(redactSecrets(asErrorMessage(error), secrets));
  }
}

// ---------------------------------------------------------------------------
// qui (REST API, /api/instances)
// ---------------------------------------------------------------------------

export interface QuiConnection {
  url: string;
  apiKey: string;
}

function quiApiUrl(rawUrl: string, path: string): string {
  return `${rawUrl.replace(/\/+$/, '')}/api${path}`;
}

function quiHeaders(apiKey: string, accept: string): Record<string, string> {
  return { Accept: accept, ...(apiKey ? { 'X-API-Key': apiKey } : {}) };
}

function quiHttpError(status: number, body: string, label: string, secrets: string[]): AppError {
  const detail = safeUpstreamDetail(body, secrets);
  if (status === 401) return upstream(`${label} rejected the API key (HTTP 401). Check the qui API key.`);
  if (status === 403) {
    return upstream(`${label} refused the request (HTTP 403).${detail ? ` ${detail}` : ' Check the API key permissions and its instance limit.'}`);
  }
  if (status === 404) return upstream(`${label} API was not found at /api. Check the qui URL.`);
  return upstream(`${label} returned HTTP ${status}.${detail ? ` ${detail}` : ''}`);
}

function quiInstanceId(downloader: DownloaderConfig): number {
  const id = downloader.quiInstanceId;
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
    throw upstream(`${downloader.name} has no qui instance. Edit the client and choose an instance.`);
  }
  return id;
}

async function quiGet(downloader: DownloaderConfig, path: string, fetchImpl: FetchLike, timeoutMs: number): Promise<Response> {
  return fetchWithTimeout(
    fetchImpl,
    quiApiUrl(downloader.url, path),
    { method: 'GET', headers: quiHeaders(downloader.password, 'application/json') },
    downloader.name,
    timeoutMs,
  );
}

/** List the qBittorrent instances that qui manages. */
export async function listQuiInstances(
  connection: QuiConnection,
  fetchImpl: FetchLike = fetch,
  timeoutMs = 15_000,
): Promise<QuiInstanceDto[]> {
  const secrets = [connection.apiKey];
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      quiApiUrl(connection.url, '/instances'),
      { method: 'GET', headers: quiHeaders(connection.apiKey, 'application/json') },
      'qui',
      timeoutMs,
    );
    const body = (await readBodyText(response, 1_000_000)).trim();
    if (!response.ok) throw quiHttpError(response.status, body, 'qui', secrets);
    let parsed: unknown;
    try {
      parsed = body ? JSON.parse(body) : [];
    } catch {
      throw upstream('qui returned an unexpected instance list.');
    }
    if (!Array.isArray(parsed)) throw upstream('qui returned an unexpected instance list.');
    const instances: QuiInstanceDto[] = [];
    const seen = new Set<number>();
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      const id = typeof record.id === 'number' && Number.isInteger(record.id) && record.id > 0 ? record.id : null;
      if (id === null || seen.has(id)) continue;
      seen.add(id);
      const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim().slice(0, 100) : `Instance ${id}`;
      instances.push({ id, name, connected: record.connected === true });
    }
    return instances;
  } catch (error) {
    if (error instanceof AppError) throw upstream(redactSecrets(error.message, secrets));
    throw upstream(redactSecrets(asErrorMessage(error), secrets));
  }
}

function quiApiKey(downloader: DownloaderConfig): string {
  if (!downloader.password) throw upstream(`${downloader.name} has no qui API key. Edit the client and enter one.`);
  return downloader.password;
}

async function quiTest(downloader: DownloaderConfig, fetchImpl: FetchLike, timeoutMs: number): Promise<{ version: string; message: string }> {
  const label = downloader.name;
  const secrets = [downloader.password];
  try {
    const instanceId = quiInstanceId(downloader);
    const instances = await listQuiInstances({ url: downloader.url, apiKey: downloader.password }, fetchImpl, timeoutMs);
    const instance = instances.find((entry) => entry.id === instanceId);
    if (!instance) throw upstream(`${label}: qui has no instance #${instanceId}. Load the instance list and choose it again.`);
    const response = await quiGet(downloader, `/instances/${instanceId}/app-info`, fetchImpl, timeoutMs);
    const body = (await readBodyText(response, 200_000)).trim();
    if (!response.ok) throw quiHttpError(response.status, body, label, secrets);
    let version = '';
    try {
      const parsed = JSON.parse(body) as { version?: unknown };
      if (typeof parsed.version === 'string' && parsed.version.trim()) version = parsed.version.trim().slice(0, 80);
    } catch {
      // The instance name still makes a useful test result.
    }
    return {
      version: version || 'unknown version',
      message: `Connected to qui instance “${instance.name}”${version ? ` (qBittorrent ${version})` : ''}.`,
    };
  } catch (error) {
    if (error instanceof AppError) throw upstream(redactSecrets(error.message, secrets));
    throw upstream(redactSecrets(asErrorMessage(error), secrets));
  }
}

async function quiListCategories(downloader: DownloaderConfig, fetchImpl: FetchLike, timeoutMs: number): Promise<string[]> {
  const label = downloader.name;
  const secrets = [downloader.password];
  try {
    const instanceId = quiInstanceId(downloader);
    const response = await quiGet(downloader, `/instances/${instanceId}/categories`, fetchImpl, timeoutMs);
    const body = (await readBodyText(response, 500_000)).trim();
    if (!response.ok) throw quiHttpError(response.status, body, label, secrets);
    let parsed: unknown = [];
    if (body) {
      try {
        parsed = JSON.parse(body);
      } catch {
        throw upstream(`${label} returned an unexpected category list.`);
      }
    }
    return normalizeCategoryNames(parsed);
  } catch (error) {
    if (error instanceof AppError) throw upstream(redactSecrets(error.message, secrets));
    throw upstream(redactSecrets(asErrorMessage(error), secrets));
  }
}

function quiAddFailureDetail(answer: Record<string, unknown> | null, body: string, secrets: string[]): string {
  if (!answer) return safeUpstreamDetail(body, secrets);
  const failedFiles = Array.isArray(answer.failedFiles) ? answer.failedFiles : [];
  const failedUrls = Array.isArray(answer.failedURLs) ? answer.failedURLs : [];
  const first = failedFiles[0] ?? failedUrls[0];
  const record = first && typeof first === 'object' ? (first as Record<string, unknown>) : null;
  const entryError = record && typeof record.error === 'string' ? record.error : '';
  const existing = record && record.existing && typeof record.existing === 'object' ? (record.existing as Record<string, unknown>) : null;
  const existingName = existing && typeof existing.name === 'string' ? existing.name.trim().slice(0, 120) : '';
  if (existingName) return `The instance already has this torrent as “${existingName}”.`;
  const raw = entryError || (typeof answer.error === 'string' ? answer.error : '');
  return redactSecrets(raw, secrets).slice(0, 300).trim();
}

async function quiAdd(
  downloader: DownloaderConfig,
  payload: DeliveryPayload,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<{ remoteId: string | null }> {
  const label = downloader.name;
  const secrets = [downloader.password];
  try {
    const apiKey = quiApiKey(downloader);
    const instanceId = quiInstanceId(downloader);
    const form = new FormData();
    if (payload.torrent) {
      const bytes = new Uint8Array(payload.torrent.byteLength);
      bytes.set(payload.torrent);
      form.append('torrent', new Blob([bytes], { type: 'application/x-bittorrent' }), payload.filename);
    } else {
      form.append('urls', payload.sourceUrl);
    }
    if (payload.category) form.append('category', payload.category);
    const response = await fetchWithTimeout(
      fetchImpl,
      quiApiUrl(downloader.url, `/instances/${instanceId}/torrents`),
      { method: 'POST', headers: quiHeaders(apiKey, 'application/json, */*'), body: form },
      label,
      timeoutMs,
    );
    const body = (await readBodyText(response, 200_000)).trim();
    if (response.status === 401 || response.status === 403) throw quiHttpError(response.status, body, label, secrets);
    let answer: Record<string, unknown> | null = null;
    if (body) {
      try {
        const parsed: unknown = JSON.parse(body);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) answer = parsed as Record<string, unknown>;
      } catch {
        // Fall back to the plain body text for the error detail.
      }
    }
    const added = typeof answer?.added === 'number' && Number.isFinite(answer.added) ? answer.added : 0;
    if (response.ok && added > 0) return { remoteId: null };
    const detail = quiAddFailureDetail(answer, body, secrets);
    const fallback = response.ok ? ' Check for a duplicate or a full queue.' : ' Check qui and the instance connection.';
    throw upstream(`${label} did not accept the torrent.${detail ? ` ${detail}` : fallback}`);
  } catch (error) {
    if (error instanceof AppError) throw upstream(redactSecrets(error.message, secrets));
    throw upstream(redactSecrets(asErrorMessage(error), secrets));
  }
}

// ---------------------------------------------------------------------------
// Transmission (JSON-RPC over /transmission/rpc)
// ---------------------------------------------------------------------------

export function transmissionRpcUrl(rawUrl: string): string {
  return appendEndpoint(rawUrl, '/transmission/rpc');
}

function transmissionHttpError(status: number, body: string, label: string, secrets: string[]): AppError {
  const detail = safeUpstreamDetail(body, secrets);
  if (status === 401) return upstream(`${label} rejected the username or password (HTTP 401).`);
  if (status === 403) return upstream(`${label} refused the request (HTTP 403).${detail ? ` ${detail}` : ' Check the RPC whitelist and credentials.'}`);
  if (status === 404) return upstream(`${label} RPC endpoint was not found. Check the URL (usually http://host:9091).`);
  return upstream(`${label} returned HTTP ${status}.${detail ? ` ${detail}` : ''}`);
}

async function transmissionRpc<T>(
  downloader: DownloaderConfig,
  method: string,
  args: Record<string, unknown>,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<T> {
  const label = downloader.name;
  const secrets = [downloader.password];
  const url = transmissionRpcUrl(downloader.url);
  let sessionId = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response: Response;
    try {
      response = await fetchWithTimeout(
        fetchImpl,
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...basicAuthHeader(downloader.username, downloader.password),
            ...(sessionId ? { 'X-Transmission-Session-Id': sessionId } : {}),
          },
          body: JSON.stringify({ method, arguments: args, tag: 1 }),
        },
        label,
        timeoutMs,
      );
    } catch (error) {
      throw upstream(redactSecrets(asErrorMessage(error), secrets));
    }
    if (response.status === 409) {
      const nextSession = response.headers.get('x-transmission-session-id') ?? '';
      await response.text().catch(() => '');
      if (nextSession && attempt === 0) {
        sessionId = nextSession;
        continue;
      }
      throw upstream(`${label} did not accept the RPC session header. Try again.`);
    }
    const body = await readBodyText(response, 2_000_000);
    if (!response.ok) {
      throw transmissionHttpError(response.status, body, label, secrets);
    }
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      throw upstream(`${label} returned an unexpected response. Check that this is the Transmission RPC URL.`);
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw upstream(`${label} returned an unexpected response.`);
    }
    const record = data as Record<string, unknown>;
    if (typeof record.result === 'string' && record.result.toLowerCase() !== 'success') {
      throw upstream(`${label}: ${redactSecrets(record.result, secrets)}`);
    }
    if (!('arguments' in record)) {
      throw upstream(`${label} did not accept the request. Check the RPC URL and credentials.`);
    }
    return record.arguments as T;
  }
  throw upstream(`${label} did not accept the RPC session header. Try again.`);
}

interface TransmissionAddResult {
  'torrent-added'?: { id?: number; hashString?: string; name?: string };
  'torrent-duplicate'?: { id?: number; hashString?: string; name?: string };
}

async function transmissionAdd(
  downloader: DownloaderConfig,
  payload: DeliveryPayload,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<{ remoteId: string | null }> {
  const args: Record<string, unknown> = {};
  if (payload.torrent) {
    args.metainfo = payload.torrent.toString('base64');
  } else {
    args.filename = payload.sourceUrl;
  }
  // Transmission 4 (RPC 17) stores categories as labels. Older versions must not receive the field.
  if (payload.category) {
    const session = await transmissionSessionInfo(downloader, fetchImpl, timeoutMs);
    if (session.labelsSupported) args.labels = [payload.category];
  }
  const result = await transmissionRpc<TransmissionAddResult>(downloader, 'torrent-add', args, fetchImpl, timeoutMs);
  const accepted = result['torrent-added'] ?? result['torrent-duplicate'];
  if (!accepted) {
    throw upstream(`${downloader.name} did not accept the torrent. Check for a duplicate or a full queue.`);
  }
  const remoteId =
    typeof accepted.hashString === 'string' && accepted.hashString
      ? accepted.hashString
      : typeof accepted.id === 'number' && Number.isFinite(accepted.id)
        ? String(accepted.id)
        : null;
  return { remoteId };
}

interface TransmissionSessionInfo {
  version: string;
  rpcVersion: number | null;
  labelsSupported: boolean;
}

async function transmissionSessionInfo(
  downloader: DownloaderConfig,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<TransmissionSessionInfo> {
  const result = await transmissionRpc<{ version?: string; 'rpc-version'?: number }>(
    downloader,
    'session-get',
    { fields: ['version', 'rpc-version'] },
    fetchImpl,
    timeoutMs,
  );
  const version = typeof result.version === 'string' && result.version ? result.version : 'unknown version';
  const rpcVersion =
    typeof result['rpc-version'] === 'number' && Number.isFinite(result['rpc-version']) ? result['rpc-version'] : null;
  return {
    version,
    rpcVersion,
    labelsSupported: rpcVersion !== null && rpcVersion >= TRANSMISSION_LABELS_RPC_VERSION,
  };
}

function transmissionLabelWarning(session: TransmissionSessionInfo): string {
  if (session.labelsSupported) return '';
  const found = session.rpcVersion === null ? 'Torrent Wire could not read its RPC version' : `This server uses RPC version ${session.rpcVersion}`;
  return ` ${found}. Labels need RPC version ${TRANSMISSION_LABELS_RPC_VERSION} (Transmission 4) or newer, so categories cannot be sent as labels.`;
}

async function transmissionTest(downloader: DownloaderConfig, fetchImpl: FetchLike, timeoutMs: number): Promise<{ version: string; message: string }> {
  const session = await transmissionSessionInfo(downloader, fetchImpl, timeoutMs);
  return { version: session.version, message: `Connected to Transmission ${session.version}.${transmissionLabelWarning(session)}` };
}

/** Read qBittorrent categories or check whether a Transmission server supports labels, and include recent categories for the client. */
export async function fetchDownloaderCategories(
  downloader: DownloaderConfig,
  recent: string[],
  fetchImpl: FetchLike = fetch,
  timeoutMs = 15_000,
): Promise<DownloaderCategoryInfoDto> {
  const secrets = [downloader.password];
  try {
    if (downloader.type === 'qbittorrent') {
      const categories = await qbListCategories(downloader, fetchImpl, timeoutMs);
      return { categories, recent: [...recent], labelsSupported: null, rpcVersion: null };
    }
    if (downloader.type === 'qui') {
      const categories = await quiListCategories(downloader, fetchImpl, timeoutMs);
      return { categories, recent: [...recent], labelsSupported: null, rpcVersion: null };
    }
    const session = await transmissionSessionInfo(downloader, fetchImpl, timeoutMs);
    return { categories: [], recent: [...recent], labelsSupported: session.labelsSupported, rpcVersion: session.rpcVersion };
  } catch (error) {
    if (error instanceof AppError) throw upstream(redactSecrets(error.message, secrets));
    throw upstream(redactSecrets(asErrorMessage(error), secrets));
  }
}

// ---------------------------------------------------------------------------
// Public functions
// ---------------------------------------------------------------------------

/** Send a torrent to qBittorrent, Transmission, or a qui instance. Uploads .torrent bytes when present, otherwise sends the magnet or link. */
export async function sendToDownloader(
  downloader: DownloaderConfig,
  payload: DeliveryPayload,
  fetchImpl: FetchLike = fetch,
  timeoutMs = 45_000,
): Promise<DeliveryResult> {
  const transfer: 'upload' | 'link' = payload.torrent ? 'upload' : 'link';
  try {
    const result =
      downloader.type === 'qbittorrent'
        ? await qbAdd(downloader, payload, fetchImpl, timeoutMs)
        : downloader.type === 'qui'
          ? await quiAdd(downloader, payload, fetchImpl, timeoutMs)
          : await transmissionAdd(downloader, payload, fetchImpl, timeoutMs);
    return { remoteId: result.remoteId, transfer };
  } catch (error) {
    if (error instanceof AppError) {
      throw upstream(redactSecrets(error.message, [downloader.password]));
    }
    throw upstream(redactSecrets(describeNetworkError(error, downloader.name, timeoutMs), [downloader.password]));
  }
}

/** Test the connection and credentials for qBittorrent, Transmission, or qui. */
export async function testDownloader(
  downloader: DownloaderConfig,
  fetchImpl: FetchLike = fetch,
  timeoutMs = 15_000,
): Promise<{ version: string; message: string }> {
  const secrets = [downloader.password];
  try {
    const result =
      downloader.type === 'qbittorrent'
        ? await qbTest(downloader, fetchImpl, timeoutMs)
        : downloader.type === 'qui'
          ? await quiTest(downloader, fetchImpl, timeoutMs)
          : await transmissionTest(downloader, fetchImpl, timeoutMs);
    return result;
  } catch (error) {
    if (error instanceof AppError) throw upstream(redactSecrets(error.message, secrets));
    throw upstream(redactSecrets(asErrorMessage(error), secrets));
  }
}
