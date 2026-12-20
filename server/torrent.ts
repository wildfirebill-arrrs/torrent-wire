import { AppError, upstream } from './errors';
import { describeNetworkError, USER_AGENT } from './net';
import type { FetchLike } from './dto';

export const MAX_TORRENT_BYTES = 20 * 1024 * 1024;

/** Torrent links can be magnet URIs or HTTP(S) .torrent URLs. */
export function isMagnetUrl(value: string): boolean {
  return /^magnet:\?/i.test(value.trim());
}

export function isTorrentUrl(value: string): boolean {
  return isMagnetUrl(value) || /^https?:\/\//i.test(value.trim());
}

/** Build a safe .torrent filename from a release title. */
export function torrentFilename(title: string): string {
  const cleaned = title
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.torrent$/i, '');
  const limited = cleaned.slice(0, 150).trim();
  return `${/[a-z0-9]/i.test(limited) ? limited : 'release'}.torrent`;
}

/** Check that downloaded bytes look like a bencoded torrent file, not an HTML or error page. */
export function assertTorrentBytes(bytes: Buffer, label = 'Indexer'): void {
  if (!bytes.length) throw upstream(`${label} returned an empty torrent file.`);
  if (bytes.length > MAX_TORRENT_BYTES) throw upstream('The torrent file is larger than the 20 MB limit.');
  const start = bytes.findIndex((byte) => byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d);
  if (start >= 0 && bytes[start] === 0x64) {
    // A torrent file is a bencoded dictionary with an "info" dictionary.
    if (bytes.includes(Buffer.from('4:info'))) return;
    throw upstream(`${label} did not return a valid torrent file. It has no info dictionary.`);
  }
  const head = bytes.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  const errMatch = /<error\b([^>]*?)\/?>/i.exec(head);
  if (errMatch) {
    const description = /\bdescription\s*=\s*"([^"]*)"/i.exec(errMatch[1] ?? '')?.[1] ?? 'unknown error';
    throw upstream(`${label} refused the torrent: ${description}`);
  }
  if (/<html|<!doctype html/i.test(head)) {
    throw upstream(`${label} returned a web page instead of a torrent file. The API key may have expired.`);
  }
  throw upstream(`${label} did not return a valid torrent file. The release may have expired or your API key may be wrong.`);
}

/** Fetch a .torrent file from the indexer using the server, so download clients do not need the indexer key. */
export async function fetchTorrent(url: string, fetchImpl: FetchLike = fetch, timeoutMs = 30_000): Promise<Buffer> {
  if (isMagnetUrl(url)) {
    throw upstream('A magnet link does not need to be downloaded.');
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw upstream('The indexer gave an invalid torrent download URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw upstream('The indexer gave a torrent download URL with an unsupported scheme.');
  }

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/x-bittorrent, application/octet-stream, */*;q=0.5', 'User-Agent': USER_AGENT },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw upstream(describeNetworkError(error, 'The indexer', timeoutMs));
  }

  if (!response.ok) {
    const snippet = (await response.text().catch(() => '')).slice(0, 8192);
    const detail = extractTextError(snippet);
    if (response.status === 401 || response.status === 403) {
      throw upstream(`The indexer rejected the torrent download (HTTP ${response.status}). Your API key may be wrong or expired.`);
    }
    if (response.status === 404 || response.status === 410) {
      throw upstream(`The torrent is no longer available (HTTP ${response.status}). Refresh the feed and try again.`);
    }
    if (response.status === 429) {
      throw upstream('The indexer rate limit was reached while downloading the torrent. Try again later.');
    }
    throw upstream(`The indexer returned HTTP ${response.status} for the torrent download.${detail ? ` ${detail}` : ''}`);
  }

  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_TORRENT_BYTES) {
    throw upstream('The torrent file is larger than the 20 MB limit.');
  }

  const chunks: Buffer[] = [];
  let total = 0;
  if (response.body) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_TORRENT_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw upstream('The torrent file is larger than the 20 MB limit.');
      }
      chunks.push(Buffer.from(value));
    }
  } else {
    const buffer = Buffer.from(await response.arrayBuffer());
    total = buffer.byteLength;
    chunks.push(buffer);
  }
  const bytes = Buffer.concat(chunks, total);
  try {
    assertTorrentBytes(bytes);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw upstream('The indexer did not return a valid torrent file.');
  }
  return bytes;
}

function extractTextError(snippet: string): string | null {
  const trimmed = snippet.trim();
  if (!trimmed) return null;
  const errMatch = /<error\b([^>]*?)\/?>/i.exec(trimmed);
  if (errMatch) {
    return /\bdescription\s*=\s*"([^"]*)"/i.exec(errMatch[1] ?? '')?.[1] ?? null;
  }
  if (/<html|<!doctype html/i.test(trimmed)) return null;
  try {
    const data = JSON.parse(trimmed) as unknown;
    if (data && typeof data === 'object') {
      const record = data as Record<string, unknown>;
      for (const key of ['error', 'message', 'detail']) {
        if (typeof record[key] === 'string' && (record[key] as string).trim()) return (record[key] as string).trim();
      }
    }
  } catch {
    // Fall through to plain text.
  }
  const line = trimmed.split(/\r?\n/).find((item) => item.trim());
  return line ? line.trim().slice(0, 240) : null;
}
