import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ActivityResponse,
  DownloaderCategoryInfoDto,
  DownloaderDto,
  FeedResponse,
  IndexerDto,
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
  SimpleOkResponse,
  StatusResponse,
} from '../shared/types';
import { createApp, type AppContext } from '../server/app';
import { JACKETT_API_PATH } from '../server/wire';
import { listenApp, sendJson, sendXml, startStub, type CapturedRequest, type StubServer } from './helpers';

const TORZNAB_KEY = 'indexer-key-12345678';
const JACKETT_KEY = 'jackett-key-12345678';
const QB_USER = 'qbuser';
const QB_PASSWORD = 'qb-pass-12345678';
const TR_USER = 'transuser';
const TR_PASSWORD = 'trans-pass-12345678';
const PROWLARR_KEY = 'prowlarr-key-12345678';
const QUI_KEY = 'qui-key-12345678';
const ALL_KEYS = [TORZNAB_KEY, JACKETT_KEY, QB_PASSWORD, TR_PASSWORD, PROWLARR_KEY, QUI_KEY];

const QUI_INSTANCES = [
  { id: 1, name: 'Seedbox', connected: true },
  { id: 2, name: 'Home', connected: true },
];

const QUI_CATEGORIES: Record<number, Array<{ name: string; savePath: string }>> = {
  1: [
    { name: 'movies', savePath: '/downloads/movies' },
    { name: 'tv', savePath: '/downloads/tv' },
  ],
  2: [
    { name: 'kids', savePath: '/downloads/kids' },
    { name: 'movies', savePath: '/downloads/movies' },
  ],
};

const SAMPLE_TORRENT = Buffer.from(
  'd8:announce31:http://tracker.example/announce4:infod6:lengthi1024e4:name12:sample.bin12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae',
  'utf8',
);

interface MockItem {
  guid: string;
  title: string;
  pubDate: string;
  categoryIds: number[];
  categoryText: string;
  size: number;
  seeders: number;
  leechers: number;
  torrentPath?: string;
  magnet?: string;
}

const DUNE: MockItem = {
  guid: 'dune-1',
  title: 'Dune.Part.Two.2024.2160p.UHD.BluRay.x265-GRP',
  pubDate: 'Sat, 19 Dec 2026 12:00:00 +0000',
  categoryIds: [2045],
  categoryText: 'Movies > UHD',
  size: 64_424_509_440,
  seeders: 42,
  leechers: 9,
  torrentPath: '/torrents/dune-1.torrent',
};

const UBUNTU: MockItem = {
  guid: 'ubuntu-1',
  title: 'Ubuntu.24.04.LTS.Desktop.amd64',
  pubDate: 'Fri, 18 Dec 2026 08:30:00 +0000',
  categoryIds: [4020],
  categoryText: 'PC > ISO',
  size: 6_000_000_000,
  seeders: 7,
  leechers: 2,
  torrentPath: '/torrents/ubuntu-1.torrent',
};

const MAGNET: MockItem = {
  guid: 'magnet-1',
  title: 'Signal.S01E01.1080p.WEB-DL.x264-FLUX',
  pubDate: 'Fri, 18 Dec 2026 09:00:00 +0000',
  categoryIds: [5040],
  categoryText: 'TV > HD',
  size: 2_000_000_000,
  seeders: 31,
  leechers: 4,
  magnet: 'magnet:?xt=urn:btih:abcdef1234567890abcdef1234567890abcdef12&dn=Signal.S01E01',
};

const BLOCKED: MockItem = {
  guid: 'blocked-1',
  title: 'Blocked.Link.Release.2026.1080p.WEB-DL',
  pubDate: 'Fri, 18 Dec 2026 07:00:00 +0000',
  categoryIds: [2040],
  categoryText: 'Movies > HD',
  size: 4_000_000_000,
  seeders: 1,
  leechers: 0,
  torrentPath: '/torrents/blocked.torrent',
};

const EXPIRED: MockItem = {
  guid: 'expired-1',
  title: 'Expired.Release.2026.720p.WEB-DL',
  pubDate: 'Thu, 17 Dec 2026 07:00:00 +0000',
  categoryIds: [2040],
  categoryText: 'Movies > HD',
  size: 2_000_000_000,
  seeders: 1,
  leechers: 0,
  torrentPath: '/torrents/expired.torrent',
};

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function rssXml(base: string, key: string, items: MockItem[], proxyId?: number): string {
  const rows = items
    .map((item) => {
      const downloadUrl = item.magnet
        ? item.magnet
        : proxyId !== undefined
          ? `${base}/api/v1/indexer/${proxyId}/download?link=${item.guid}&file=${item.guid}&apikey=${key}`
          : `${base}${item.torrentPath}?apikey=${key}`;
      const attrs = [
        ...item.categoryIds.map((id) => `<torznab:attr name="category" value="${id}" />`),
        `<torznab:attr name="size" value="${item.size}" />`,
        `<torznab:attr name="seeders" value="${item.seeders}" />`,
        `<torznab:attr name="peers" value="${item.leechers}" />`,
      ].join('');
      const enclosure = item.magnet
        ? ''
        : `<enclosure url="${escapeXml(downloadUrl)}" length="${item.size}" type="application/x-bittorrent" />`;
      return `<item>
        <title>${escapeXml(item.title)}</title>
        <guid isPermaLink="false">${escapeXml(item.guid)}</guid>
        <link>${escapeXml(downloadUrl)}</link>
        <pubDate>${escapeXml(item.pubDate)}</pubDate>
        <category>${escapeXml(item.categoryText)}</category>
        ${enclosure}
        ${attrs}
      </item>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <channel>
    <title>Stub Torznab</title>
    <torznab:response offset="0" total="${items.length}" />
    ${rows}
  </channel>
</rss>`;
}

const ERROR_XML = (code: string, description: string): string => `<?xml version="1.0"?><error code="${code}" description="${escapeXml(description)}"/>`;

const CAPS_XML = (title: string): string =>
  `<?xml version="1.0"?><caps><server title="${escapeXml(title)}" version="1.0" /><searching><search available="yes" supportedParams="q" /></searching></caps>`;

const TORZNAB_SCHEMA = {
  id: 0,
  name: 'Torznab',
  implementation: 'Torznab',
  configContract: 'TorznabSettings',
  protocol: 'torrent',
  privacy: 'private',
  description: 'Generic Torznab indexer',
  language: 'en-US',
  indexerUrls: [],
  supportsSearch: true,
  priority: 25,
  enable: false,
  fields: [
    { name: 'baseUrl', label: 'URL', type: 'textbox', value: '', advanced: false, hidden: 'false', order: 0 },
    { name: 'apiPath', label: 'API Path', type: 'textbox', value: '/api', advanced: true, hidden: 'false', order: 1 },
    { name: 'apiKey', label: 'API Key', type: 'password', value: '', advanced: false, hidden: 'false', privacy: 'apiKey', order: 2 },
    { name: 'categories', label: 'Categories', type: 'categories', value: [5000, 5040], advanced: false, hidden: 'false', order: 3, selectOptionsProviderAction: 'indexerCategories', selectOptions: [] },
    { name: 'additionalParameters', label: 'Additional Parameters', type: 'textbox', value: '', advanced: true, hidden: 'false', order: 4 },
    { name: 'infoField', label: 'Help', type: 'info', value: '<b>Helpful</b> text', hidden: 'false', order: 5 },
  ],
};

const PROWLARR_SCHEMA = [
  {
    id: 0,
    name: 'Newznab',
    implementation: 'Newznab',
    configContract: 'NewznabSettings',
    protocol: 'usenet',
    fields: [],
  },
  TORZNAB_SCHEMA,
  {
    id: 0,
    name: 'Cardigann',
    implementation: 'Cardigann',
    configContract: 'CardigannSettings',
    protocol: 'torrent',
    fields: [],
    presets: [
      {
        id: 0,
        name: '1337x',
        definitionName: '1337x',
        implementation: 'Cardigann',
        configContract: 'CardigannSettings',
        protocol: 'torrent',
        privacy: 'public',
        description: '1337x <b>Torrent</b> indexer',
        language: 'en-US',
        indexerUrls: ['https://1337x.example'],
        priority: 25,
        fields: [
          { name: 'definitionFile', type: 'hidden', hidden: 'true', value: '1337x' },
          { name: 'baseUrl', label: 'URL', type: 'textbox', value: 'https://1337x.example', hidden: 'false' },
          { name: 'apiKey', label: 'API Key', type: 'password', value: '', hidden: 'false', privacy: 'apiKey' },
          { name: 'categories', label: 'Categories', type: 'select', value: 0, hidden: 'false', selectOptions: [{ value: 0, name: 'TV' }, { value: 1, name: 'Movies' }] },
        ],
      },
      {
        id: 0,
        name: 'Usenet Only',
        definitionName: 'usenetonly',
        implementation: 'Newznab',
        protocol: 'usenet',
        fields: [],
      },
    ],
  },
];

const PROWLARR_INDEXERS = [
  { id: 5, name: 'Prowlarr Torrents', enable: true, protocol: 'torrent', privacy: 'private', indexerUrls: ['https://torrents.example'], supportsSearch: true },
  { id: 6, name: 'Prowlarr Usenet', enable: true, protocol: 'usenet', privacy: 'private', indexerUrls: ['https://usenet.example'], supportsSearch: true },
  { id: 7, name: 'Disabled Torrent', enable: false, protocol: 'torrent', privacy: 'private', indexerUrls: ['https://off.example'], supportsSearch: true },
];

const mockState: { lastProwlarrCreated: Record<string, unknown> | null; transmissionRpcVersion: number } = {
  lastProwlarrCreated: null,
  transmissionRpcVersion: 17,
};

function multipartField(text: string, name: string): string | null {
  const match = new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r\\n]*)`).exec(text);
  return match?.[1] ?? null;
}

async function stubHandler(req: CapturedRequest, res: import('node:http').ServerResponse): Promise<void> {
  const { url, method, headers, text } = req;
  const base = `http://${headers.host}`;
  const pathname = url.pathname;

  // ---- Torznab indexer (direct /api and Jackett's all-indexers path) ----
  if ((pathname === '/api' || pathname === JACKETT_API_PATH) && method === 'GET') {
    const key = url.searchParams.get('apikey') ?? '';
    const t = url.searchParams.get('t') ?? '';
    const validKey = key === TORZNAB_KEY || key === JACKETT_KEY;
    if (t === 'caps') {
      if (!validKey) return sendXml(res, 200, ERROR_XML('100', 'Incorrect user credentials'));
      return sendXml(res, 200, CAPS_XML(pathname === JACKETT_API_PATH ? 'Stub Jackett' : 'Stub Torznab'));
    }
    if (!validKey) return sendXml(res, 200, ERROR_XML('100', 'Incorrect user credentials'));
    if (t !== 'search') return sendXml(res, 200, ERROR_XML('202', 'No such function'));
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    let items: MockItem[];
    if (!q) items = [DUNE, UBUNTU];
    else if (q === 'dune') items = [DUNE];
    else if (q === 'ubuntu') items = [UBUNTU];
    else if (q === 'magnet') items = [MAGNET];
    else if (q === 'blocked') items = [BLOCKED];
    else if (q === 'expired') items = [EXPIRED];
    else items = [];
    return sendXml(res, 200, rssXml(base, key, items));
  }

  // ---- Torrent downloads for direct indexers ----
  if (pathname.startsWith('/torrents/') && method === 'GET') {
    const key = url.searchParams.get('apikey') ?? '';
    if (pathname === '/torrents/blocked.torrent') return sendXml(res, 403, ERROR_XML('101', 'Account expired'));
    if (pathname === '/torrents/expired.torrent') return sendXml(res, 404, ERROR_XML('300', 'No such release'));
    if (key !== TORZNAB_KEY && key !== JACKETT_KEY) return sendXml(res, 403, ERROR_XML('101', 'Bad key'));
    res.writeHead(200, { 'Content-Type': 'application/x-bittorrent' });
    res.end(SAMPLE_TORRENT);
    return;
  }

  // ---- qBittorrent WebUI API v2 ----
  if (pathname === '/api/v2/auth/login' && method === 'POST') {
    const form = new URLSearchParams(text);
    if (form.get('username') === QB_USER && form.get('password') === QB_PASSWORD) {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Set-Cookie': 'SID=qbsession-1; Path=/; HttpOnly' });
      res.end('Ok.');
    } else {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('Fails.');
    }
    return;
  }
  if (pathname === '/api/v2/app/version' && method === 'GET') {
    if (!String(headers.cookie ?? '').includes('SID=qbsession-1')) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('v5.0.0');
    return;
  }
  if (pathname === '/api/v2/torrents/categories' && method === 'GET') {
    if (!String(headers.cookie ?? '').includes('SID=qbsession-1')) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    return sendJson(res, 200, {
      movies: { name: 'movies', savePath: '/downloads/movies' },
      tv: { name: 'tv', savePath: '/downloads/tv' },
      anime: { name: 'anime', savePath: '/downloads/anime' },
    });
  }
  if (pathname === '/api/v2/torrents/add' && method === 'POST') {
    if (!String(headers.cookie ?? '').includes('SID=qbsession-1')) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const urls = multipartField(text, 'urls');
    const hasTorrent = /name="torrents"[\s\S]*?filename="[^"]+\.torrent"/i.test(text) && text.includes('d8:announce');
    if ((urls && urls.includes('expired.torrent')) || (!hasTorrent && !urls)) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(urls && urls.includes('expired.torrent') ? 'Fails.' : 'Fails.');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('Ok.');
    return;
  }

  // ---- Transmission JSON-RPC ----
  if (pathname === '/transmission/rpc' && method === 'POST') {
    const expected = `Basic ${Buffer.from(`${TR_USER}:${TR_PASSWORD}`).toString('base64')}`;
    if (headers.authorization !== expected) return sendJson(res, 401, { error: 'Unauthorized' });
    if (headers['x-transmission-session-id'] !== 'trans-session-1') {
      res.writeHead(409, { 'Content-Type': 'text/html', 'X-Transmission-Session-Id': 'trans-session-1' });
      res.end('<h1>409: Conflict</h1>');
      return;
    }
    const rpc = JSON.parse(text) as { method: string; arguments?: Record<string, unknown>; tag?: number };
    if (rpc.method === 'session-get') {
      return sendJson(res, 200, {
        result: 'success',
        arguments: { version: '4.0.6', 'rpc-version': mockState.transmissionRpcVersion },
        tag: rpc.tag,
      });
    }
    if (rpc.method === 'torrent-add') {
      const args = rpc.arguments ?? {};
      if (!args.metainfo && !args.filename) return sendJson(res, 200, { result: 'no torrent specified', tag: rpc.tag });
      if (typeof args.filename === 'string' && args.filename.includes('expired')) {
        return sendJson(res, 200, { result: 'invalid or corrupt torrent file', tag: rpc.tag });
      }
      return sendJson(res, 200, {
        result: 'success',
        arguments: { 'torrent-added': { id: 7, hashString: 'abcdef1234567890abcdef1234567890abcdef12', name: 'Sample' } },
        tag: rpc.tag,
      });
    }
    return sendJson(res, 200, { result: 'method not found', tag: rpc.tag });
  }

  // ---- qui REST API ----
  if (pathname === '/api/instances' && method === 'GET') {
    if (headers['x-api-key'] !== QUI_KEY) return sendJson(res, 401, { error: 'Unauthorized' });
    return sendJson(res, 200, QUI_INSTANCES.map((instance) => ({ ...instance, host: 'http://qbt.internal:8080', isActive: true })));
  }
  const quiMatch = /^\/api\/instances\/(\d+)\/(app-info|categories|torrents)$/.exec(pathname);
  if (quiMatch) {
    if (headers['x-api-key'] !== QUI_KEY) return sendJson(res, 401, { error: 'Unauthorized' });
    const instanceId = Number(quiMatch[1]);
    if (!QUI_INSTANCES.some((instance) => instance.id === instanceId)) return sendJson(res, 404, { error: 'Instance not found' });
    if (quiMatch[2] === 'app-info' && method === 'GET') return sendJson(res, 200, { version: 'v5.0.0', webAPIVersion: '2.11.4' });
    if (quiMatch[2] === 'categories' && method === 'GET') return sendJson(res, 200, QUI_CATEGORIES[instanceId] ?? []);
    if (quiMatch[2] === 'torrents' && method === 'POST') {
      const urls = multipartField(text, 'urls');
      const hasTorrent = /name="torrent"[\s\S]*?filename="[^"]+\.torrent"/i.test(text) && text.includes('d8:announce');
      if (!hasTorrent && !urls) return sendJson(res, 500, { error: 'Failed to add all torrents: no torrent', added: 0, failed: 1 });
      if (urls && urls.includes('expired.torrent')) return sendJson(res, 500, { error: 'Failed to add all torrents: bad link', added: 0, failed: 1 });
      return sendJson(res, 201, { added: 1, failed: 0, message: 'Torrent added successfully' });
    }
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  // ---- Prowlarr ----
  if (pathname.startsWith('/api/v1/')) {
    const key = (headers['x-api-key'] as string | undefined) ?? url.searchParams.get('apikey') ?? '';
    if (key !== PROWLARR_KEY) return sendJson(res, 401, { message: 'Invalid API key' });
    if (pathname === '/api/v1/indexer/schema' && method === 'GET') return sendJson(res, 200, PROWLARR_SCHEMA);
    if (pathname === '/api/v1/appprofile' && method === 'GET') return sendJson(res, 200, [{ id: 1, name: 'Standard' }]);
    if (pathname === '/api/v1/indexer' && method === 'GET') return sendJson(res, 200, PROWLARR_INDEXERS);
    if (pathname === '/api/v1/indexer' && method === 'POST') {
      const body = JSON.parse(text) as Record<string, unknown>;
      if (body.name === 'Broken') {
        return sendJson(res, 400, [{ propertyName: 'BaseUrl', errorMessage: 'Unable to connect to indexer', severity: 'error' }]);
      }
      mockState.lastProwlarrCreated = body;
      return sendJson(res, 201, { ...body, id: 99 });
    }
    const proxy = /^\/api\/v1\/indexer\/(\d+)\/(newznab|download)$/.exec(pathname);
    if (proxy && method === 'GET') {
      const id = Number(proxy[1]);
      if (proxy[2] === 'newznab') return sendXml(res, 200, rssXml(base, PROWLARR_KEY, [DUNE, UBUNTU], id));
      res.writeHead(200, { 'Content-Type': 'application/x-bittorrent' });
      res.end(SAMPLE_TORRENT);
      return;
    }
    return sendJson(res, 404, { message: 'Not found' });
  }

  sendJson(res, 404, { error: 'Stub route not found' });
}

interface ApiResult<T> {
  status: number;
  data: T;
  text: string;
}

interface ApiClient {
  base: string;
  call: <T>(pathname: string, options?: { method?: string; body?: unknown }) => Promise<ApiResult<T>>;
  texts: string[];
  cleanup: () => Promise<void>;
  ctx: AppContext;
}

const cleanups: Array<() => Promise<void>> = [];
let stub: StubServer;

async function setup(): Promise<ApiClient> {
  mockState.lastProwlarrCreated = null;
  mockState.transmissionRpcVersion = 17;
  const dataDir = mkdtempSync(path.join(tmpdir(), 'torrent-wire-test-'));
  const ctx = createApp({ dataDir, secretKey: randomBytes(32), staticDir: null, intervalMs: 60_000 });
  const server = await listenApp(ctx.app);
  const cleanup = async (): Promise<void> => {
    await ctx.stop();
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  };
  cleanups.push(cleanup);
  const texts: string[] = [];
  async function call<T>(pathname: string, options: { method?: string; body?: unknown } = {}): Promise<ApiResult<T>> {
    const response = await fetch(`${server.url}${pathname}`, {
      method: options.method ?? 'GET',
      headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await response.text();
    texts.push(text);
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      // Keep text for non-JSON responses.
    }
    return { status: response.status, data: data as T, text };
  }
  return { base: server.url, call, texts, cleanup, ctx };
}

function assertNoSecrets(texts: string[], dataDir: string): void {
  for (const secret of ALL_KEYS) {
    for (const text of texts) expect(text).not.toContain(secret);
    expect(readFileSync(path.join(dataDir, 'config.json'), 'utf8')).not.toContain(secret);
    expect(readFileSync(path.join(dataDir, 'state.json'), 'utf8')).not.toContain(secret);
  }
  const stateFile = readFileSync(path.join(dataDir, 'state.json'), 'utf8');
  expect(stateFile).not.toContain('http://');
  expect(stateFile).not.toContain('/torrents/');
  expect(stateFile).not.toMatch(/t=get/i);
  const configFile = readFileSync(path.join(dataDir, 'config.json'), 'utf8');
  expect(configFile).toContain('enc:v1:');
}

function findTransmissionAdd(requests: CapturedRequest[]): { method: string; arguments: Record<string, unknown> } {
  const found = [...requests]
    .reverse()
    .find((request) => {
      if (request.url.pathname !== '/transmission/rpc') return false;
      try {
        return (JSON.parse(request.text) as { method?: string }).method === 'torrent-add';
      } catch {
        return false;
      }
    });
  expect(found).toBeDefined();
  expect(found!.headers['x-transmission-session-id']).toBe('trans-session-1');
  return JSON.parse(found!.text) as { method: string; arguments: Record<string, unknown> };
}

function findQbAdd(requests: CapturedRequest[]): CapturedRequest {
  const found = [...requests].reverse().find((request) => request.url.pathname === '/api/v2/torrents/add');
  expect(found).toBeDefined();
  return found!;
}

function findQuiAdd(requests: CapturedRequest[], instanceId: number): CapturedRequest {
  const found = [...requests].reverse().find((request) => request.url.pathname === `/api/instances/${instanceId}/torrents`);
  expect(found).toBeDefined();
  return found!;
}

describe('Torrent Wire backend integration', () => {
  beforeAll(async () => {
    stub = await startStub(stubHandler);
  });

  afterAll(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    await stub.close();
  });

  it('connects Torznab and Jackett indexers, refreshes a deduplicated feed, searches, and sends with categories to qBittorrent and Transmission', async () => {
    const client = await setup();
    const { call, ctx } = client;
    const dataDir = ctx.store.dataDir;

    // Status before setup.
    const emptyStatus = await call<StatusResponse>('/api/status');
    expect(emptyStatus.status).toBe(200);
    expect(emptyStatus.data.indexers).toEqual({ total: 0, enabled: 0, healthy: 0, failing: 0, unchecked: 0 });
    expect(emptyStatus.data.refresh.intervalMs).toBe(300_000);

    // Add a direct Torznab indexer. A full /api URL is normalized to a base URL + API path.
    const created = await call<IndexerDto>('/api/indexers', {
      method: 'POST',
      body: { name: 'Torznab A', kind: 'torznab', baseUrl: `${stub.url}/api`, apiPath: '/api', apiKey: TORZNAB_KEY, categories: [2000, 5000] },
    });
    expect(created.status).toBe(201);
    expect(created.data).toMatchObject({ name: 'Torznab A', kind: 'torznab', baseUrl: stub.url, apiPath: '/api', hasApiKey: true, apiKeyHint: '••••5678', enabled: true });
    expect(created.data).not.toHaveProperty('apiKey');
    expect(created.text).not.toContain('downloadUrl');

    // Add Jackett. The all-indexers Torznab path is fixed.
    const jackett = await call<IndexerDto>('/api/indexers', {
      method: 'POST',
      body: { name: 'Jackett', kind: 'jackett', baseUrl: `${stub.url}${JACKETT_API_PATH}`, apiKey: JACKETT_KEY },
    });
    expect(jackett.status).toBe(201);
    expect(jackett.data).toMatchObject({
      kind: 'jackett',
      baseUrl: stub.url,
      apiPath: JACKETT_API_PATH,
      hasApiKey: true,
      apiKeyHint: '••••5678',
    });

    // Validation and connection testing.
    const missingKey = await call<{ error: string }>('/api/indexers', { method: 'POST', body: { name: 'No Key', kind: 'torznab', baseUrl: stub.url } });
    expect(missingKey.status).toBe(400);
    expect(missingKey.data.error).toMatch(/API key is required/);
    const duplicateName = await call<{ error: string }>('/api/indexers', { method: 'POST', body: { name: 'torznab a', kind: 'torznab', baseUrl: stub.url, apiKey: TORZNAB_KEY } });
    expect(duplicateName.status).toBe(400);
    const badTest = await call<{ error: string }>('/api/indexers/test', { method: 'POST', body: { name: 'Bad', kind: 'torznab', baseUrl: stub.url, apiKey: 'wrong-key-000000' } });
    expect(badTest.status).toBe(502);
    expect(badTest.data.error).toMatch(/Incorrect user credentials/);
    const goodTest = await call<SimpleOkResponse>(`/api/indexers/${created.data.id}/test`, { method: 'POST' });
    expect(goodTest.status).toBe(200);
    expect(goodTest.data.message).toBe('Connected to Stub Torznab.');
    const jackettTest = await call<SimpleOkResponse>(`/api/indexers/${jackett.data.id}/test`, { method: 'POST' });
    expect(jackettTest.status).toBe(200);
    expect(jackettTest.data.message).toBe('Connected to Stub Jackett.');

    // Refresh the feeds now (the scheduler uses the same path every 5 minutes).
    const refreshed = await call<RefreshResponse>('/api/refresh', { method: 'POST' });
    expect(refreshed.status).toBe(200);
    expect(refreshed.data.run.trigger).toBe('manual');
    expect(refreshed.data.run.results.map((result) => [result.indexerName, result.ok, result.found, result.added])).toEqual([
      ['Torznab A', true, 2, 2],
      ['Jackett', true, 2, 2],
    ]);
    expect(refreshed.data.run.newCount).toBe(4);
    expect(refreshed.data.status.refresh.refreshing).toBe(false);
    expect(Date.parse(refreshed.data.status.refresh.nextRefreshAt ?? '')).toBeGreaterThan(Date.now());
    expect(refreshed.data.status.refresh.intervalMs).toBe(300_000);
    expect(refreshed.data.status.indexers).toEqual({ total: 2, enabled: 2, healthy: 2, failing: 0, unchecked: 0 });

    // Feed is deduplicated across indexers and hides URLs and keys.
    const feed = await call<FeedResponse>('/api/feed');
    expect(feed.data.items).toHaveLength(2);
    expect(feed.data.totalReleases).toBe(4);
    expect(feed.data.newCount).toBe(2);
    const dune = feed.data.items.find((item) => item.title.startsWith('Dune'))!;
    expect(dune).toMatchObject({
      sourceCount: 2,
      bucketId: 2000,
      bucketLabel: 'Movies',
      categoryLabel: 'Movies · UHD',
      sizeBytes: DUNE.size,
      seeders: 42,
      leechers: 9,
      isNew: true,
    });
    expect(dune.sources.map((source) => source.indexerName).sort()).toEqual(['Jackett', 'Torznab A']);
    expect(dune.sources[0]!.ref).toMatch(/^feed:[a-f0-9]{20}$/);
    expect(feed.text).not.toContain('/torrents/');
    expect(feed.text).not.toContain('apikey=');
    expect(feed.text).not.toContain('downloadUrl');
    const ubuntu = feed.data.items.find((item) => item.title.startsWith('Ubuntu'))!;
    expect(ubuntu).toMatchObject({ sourceCount: 2, bucketId: 4000, bucketLabel: 'Software' });

    // Secrets and indexer download URLs are encrypted at rest.
    const configFile = readFileSync(path.join(dataDir, 'config.json'), 'utf8');
    const stateFile = readFileSync(path.join(dataDir, 'state.json'), 'utf8');
    expect(configFile).toContain('enc:v1:');
    expect(stateFile).toContain('enc:v1:');
    expect(stateFile).not.toContain('apikey=');
    expect(stateFile).not.toContain('/torrents/');

    // Live search across both indexers with API keys.
    const search = await call<SearchResponse>('/api/search', { method: 'POST', body: { query: 'dune' } });
    expect(search.status).toBe(200);
    expect(search.data.query).toBe('dune');
    expect(search.data.errors).toEqual([]);
    expect(search.data.items).toHaveLength(1);
    const searchDune = search.data.items[0]!;
    expect(searchDune.sourceCount).toBe(2);
    expect(searchDune.sources.every((source) => source.ref.startsWith('search:'))).toBe(true);
    const searchRequests = stub.requests.filter((request) => request.url.searchParams.get('q') === 'dune' && request.url.searchParams.get('t') === 'search');
    expect(searchRequests.some((request) => request.url.pathname === '/api' && request.url.searchParams.get('apikey') === TORZNAB_KEY)).toBe(true);
    expect(searchRequests.some((request) => request.url.pathname === JACKETT_API_PATH && request.url.searchParams.get('apikey') === JACKETT_KEY)).toBe(true);
    expect(searchRequests.every((request) => request.url.searchParams.get('extended') === '1')).toBe(true);
    expect(search.text).not.toContain(TORZNAB_KEY);
    expect(search.text).not.toContain(JACKETT_KEY);

    const blockedSearch = await call<SearchResponse>('/api/search', { method: 'POST', body: { query: 'blocked' } });
    const expiredSearch = await call<SearchResponse>('/api/search', { method: 'POST', body: { query: 'expired' } });
    const magnetSearch = await call<SearchResponse>('/api/search', { method: 'POST', body: { query: 'magnet' } });
    expect(blockedSearch.data.items).toHaveLength(1);
    expect(expiredSearch.data.items).toHaveLength(1);
    expect(magnetSearch.data.items).toHaveLength(1);
    const emptySearch = await call<SearchResponse>('/api/search', { method: 'POST', body: { query: 'no-results-here' } });
    expect(emptySearch.data.items).toEqual([]);
    expect(emptySearch.data.errors).toEqual([]);

    // Add qBittorrent and test it.
    const qb = await call<DownloaderDto>('/api/downloaders', {
      method: 'POST',
      body: { name: 'qB', type: 'qbittorrent', url: `${stub.url}/api/v2`, username: QB_USER, password: QB_PASSWORD, category: 'movies' },
    });
    expect(qb.status).toBe(201);
    expect(qb.data).toMatchObject({ type: 'qbittorrent', url: stub.url, username: QB_USER, category: 'movies', hasPassword: true });
    expect(qb.data).not.toHaveProperty('password');
    const qbTest = await call<SimpleOkResponse>(`/api/downloaders/${qb.data.id}/test`, { method: 'POST' });
    expect(qbTest.status).toBe(200);
    expect(qbTest.data.message).toContain('qBittorrent v5.0.0');
    const qbCategoriesBefore = await call<DownloaderCategoryInfoDto>(`/api/downloaders/${qb.data.id}/categories`);
    expect(qbCategoriesBefore.status).toBe(200);
    expect(qbCategoriesBefore.data).toEqual({ categories: ['anime', 'movies', 'tv'], recent: [], labelsSupported: null, rpcVersion: null });
    expect(qbCategoriesBefore.text).not.toContain(QB_PASSWORD);

    // Send a feed release to qBittorrent. The server downloads the .torrent and uploads it with the default category.
    const qbSend = await call<SendResponse>('/api/send', { method: 'POST', body: { ref: dune.sources[0]!.ref, downloaderId: qb.data.id } });
    expect(qbSend.status).toBe(200);
    expect(qbSend.data.record).toMatchObject({
      status: 'sent',
      transfer: 'upload',
      remoteId: null,
      downloaderName: 'qB',
      category: 'movies',
      indexerName: dune.sources[0]!.indexerName,
    });
    expect(qbSend.data.message).toContain('qB');
    expect(qbSend.data.message).toContain('movies');
    const qbUpload = findQbAdd(stub.requests);
    expect(qbUpload.method).toBe('POST');
    expect(String(qbUpload.headers.cookie)).toContain('SID=qbsession-1');
    expect(multipartField(qbUpload.text, 'category')).toBe('movies');
    expect(qbUpload.text).toContain('name="torrents"');
    expect(qbUpload.text).toMatch(/filename="Dune\.Part\.Two[^"]*\.torrent"/);
    expect(qbUpload.text).toContain('d8:announce');
    const torrentDownloads = stub.requests.filter((request) => request.url.pathname.startsWith('/torrents/'));
    expect(torrentDownloads.some((request) => request.url.pathname === '/torrents/dune-1.torrent')).toBe(true);

    // The feed marks the release as sent to qB. A second send to the same client is blocked.
    const feedAfterQbSend = await call<FeedResponse>('/api/feed');
    expect(feedAfterQbSend.status).toBe(200);
    expect(feedAfterQbSend.data.items.find((item) => item.title.startsWith('Dune'))!.sentTo).toEqual([
      { downloaderId: qb.data.id, downloaderName: 'qB', sentAt: expect.any(String), category: 'movies' },
    ]);
    expect(feedAfterQbSend.data.items.find((item) => item.title.startsWith('Ubuntu'))!.sentTo).toEqual([]);
    const qbAddsBeforeDuplicate = stub.requests.filter((request) => request.url.pathname === '/api/v2/torrents/add').length;
    const duplicateQb = await call<{ error: string }>('/api/send', { method: 'POST', body: { ref: dune.sources[0]!.ref, downloaderId: qb.data.id } });
    expect(duplicateQb.status).toBe(409);
    expect(duplicateQb.data.error).toContain('already sent to qB');
    expect(stub.requests.filter((request) => request.url.pathname === '/api/v2/torrents/add')).toHaveLength(qbAddsBeforeDuplicate);

    // Send the same release to qBittorrent again with a category override and explicit confirmation.
    const qbOverride = await call<SendResponse>('/api/send', {
      method: 'POST',
      body: { ref: searchDune.sources[0]!.ref, downloaderId: qb.data.id, category: 'anime', allowDuplicate: true },
    });
    expect(qbOverride.status).toBe(200);
    expect(qbOverride.data.record).toMatchObject({ status: 'sent', transfer: 'upload', category: 'anime' });
    expect(multipartField(findQbAdd(stub.requests).text, 'category')).toBe('anime');

    // The category picker endpoint returns qBittorrent categories and recent categories for this client, newest first.
    const qbCategoriesAfter = await call<DownloaderCategoryInfoDto>(`/api/downloaders/${qb.data.id}/categories`);
    expect(qbCategoriesAfter.status).toBe(200);
    expect(qbCategoriesAfter.data).toEqual({ categories: ['anime', 'movies', 'tv'], recent: ['anime', 'movies'], labelsSupported: null, rpcVersion: null });

    // Add Transmission (RPC username + password) and test it, including the session-id handshake.
    const tr = await call<DownloaderDto>('/api/downloaders', {
      method: 'POST',
      body: { name: 'TR', type: 'transmission', url: `${stub.url}/transmission/rpc`, username: TR_USER, password: TR_PASSWORD, category: 'tv' },
    });
    expect(tr.status).toBe(201);
    expect(tr.data).toMatchObject({ type: 'transmission', url: stub.url, username: TR_USER, category: 'tv', hasPassword: true });
    expect(tr.data).not.toHaveProperty('password');
    const trTest = await call<SimpleOkResponse>(`/api/downloaders/${tr.data.id}/test`, { method: 'POST' });
    expect(trTest.status).toBe(200);
    expect(trTest.data.message).toBe('Connected to Transmission 4.0.6.');
    const trCategoriesBefore = await call<DownloaderCategoryInfoDto>(`/api/downloaders/${tr.data.id}/categories`);
    expect(trCategoriesBefore.status).toBe(200);
    expect(trCategoriesBefore.data).toEqual({ categories: [], recent: [], labelsSupported: true, rpcVersion: 17 });

    // Send a live search result to Transmission. It receives base64 torrent content and a label for the default category.
    const trSend = await call<SendResponse>('/api/send', { method: 'POST', body: { ref: searchDune.sources[0]!.ref, downloaderId: tr.data.id } });
    expect(trSend.status).toBe(200);
    expect(trSend.data.record).toMatchObject({
      status: 'sent',
      transfer: 'upload',
      remoteId: 'abcdef1234567890abcdef1234567890abcdef12',
      downloaderName: 'TR',
      category: 'tv',
    });
    const trRpc = findTransmissionAdd(stub.requests);
    expect(trRpc.method).toBe('torrent-add');
    expect(trRpc.arguments.metainfo).toBe(SAMPLE_TORRENT.toString('base64'));
    expect(trRpc.arguments.labels).toEqual(['tv']);

    // Sending the same release to a different client is allowed, and feed and search show both clients.
    const feedAfterTrSend = await call<FeedResponse>('/api/feed');
    expect(feedAfterTrSend.data.items.find((item) => item.title.startsWith('Dune'))!.sentTo.map((target) => target.downloaderId)).toEqual([
      tr.data.id,
      qb.data.id,
    ]);
    const searchAfterSends = await call<SearchResponse>('/api/search', { method: 'POST', body: { query: 'dune' } });
    expect(searchAfterSends.status).toBe(200);
    expect(searchAfterSends.data.items[0]!.sentTo.map((target) => target.downloaderId)).toEqual([tr.data.id, qb.data.id]);

    // Transmission also accepts a send-time label override.
    const ubuntuSource = ubuntu.sources[0]!;
    const trOverride = await call<SendResponse>('/api/send', {
      method: 'POST',
      body: { ref: ubuntuSource.ref, downloaderId: tr.data.id, category: 'docs' },
    });
    expect(trOverride.status).toBe(200);
    expect(trOverride.data.record).toMatchObject({ status: 'sent', category: 'docs' });
    expect(findTransmissionAdd(stub.requests).arguments.labels).toEqual(['docs']);
    const trCategoriesAfter = await call<DownloaderCategoryInfoDto>(`/api/downloaders/${tr.data.id}/categories`);
    expect(trCategoriesAfter.status).toBe(200);
    expect(trCategoriesAfter.data).toEqual({ categories: [], recent: ['docs', 'tv'], labelsSupported: true, rpcVersion: 17 });

    // Magnet releases skip the server download and go straight to the client as a URL/magnet.
    const magnetSource = magnetSearch.data.items[0]!.sources[0]!;
    const magnetDownloadsBefore = stub.requests.filter((request) => request.url.pathname.startsWith('/torrents/')).length;
    const magnetQb = await call<SendResponse>('/api/send', { method: 'POST', body: { ref: magnetSource.ref, downloaderId: qb.data.id } });
    expect(magnetQb.status).toBe(200);
    expect(magnetQb.data.record).toMatchObject({ status: 'sent', transfer: 'link', category: 'movies', title: MAGNET.title });
    const magnetQbUpload = findQbAdd(stub.requests);
    expect(multipartField(magnetQbUpload.text, 'urls')).toBe(MAGNET.magnet);
    expect(multipartField(magnetQbUpload.text, 'category')).toBe('movies');
    expect(magnetQbUpload.text).not.toContain('name="torrents"');
    expect(stub.requests.filter((request) => request.url.pathname.startsWith('/torrents/'))).toHaveLength(magnetDownloadsBefore);

    const magnetTr = await call<SendResponse>('/api/send', {
      method: 'POST',
      body: { ref: magnetSource.ref, downloaderId: tr.data.id, category: 'shows' },
    });
    expect(magnetTr.status).toBe(200);
    expect(magnetTr.data.record).toMatchObject({ status: 'sent', transfer: 'link', category: 'shows' });
    const magnetTrRpc = findTransmissionAdd(stub.requests);
    expect(magnetTrRpc.arguments.filename).toBe(MAGNET.magnet);
    expect(magnetTrRpc.arguments.labels).toEqual(['shows']);

    // If the server cannot download the .torrent, it falls back to sending the link to qBittorrent, still with the category.
    const blockedSource = blockedSearch.data.items[0]!.sources[0]!;
    const linkSend = await call<SendResponse>('/api/send', { method: 'POST', body: { ref: blockedSource.ref, downloaderId: qb.data.id } });
    expect(linkSend.status).toBe(200);
    expect(linkSend.data.record).toMatchObject({ status: 'sent', transfer: 'link', category: 'movies' });
    const fallbackUpload = findQbAdd(stub.requests);
    expect(multipartField(fallbackUpload.text, 'urls')).toContain('/torrents/blocked.torrent');
    expect(multipartField(fallbackUpload.text, 'category')).toBe('movies');
    expect(fallbackUpload.text).not.toContain('name="torrents"');

    // If both the download and the fallback fail, the send is reported as failed and saved in activity.
    const failedSend = await call<{ error: string }>('/api/send', {
      method: 'POST',
      body: { ref: expiredSearch.data.items[0]!.sources[0]!.ref, downloaderId: qb.data.id },
    });
    expect(failedSend.status).toBe(502);
    expect(failedSend.data.error).toMatch(/Could not download the torrent/);
    expect(failedSend.data.error).toMatch(/did not accept the torrent/);

    const activity = await call<ActivityResponse>('/api/activity');
    expect(activity.status).toBe(200);
    expect(activity.data.sends).toHaveLength(8);
    expect(activity.data.sends[0]).toMatchObject({ status: 'failed', downloaderName: 'qB', title: EXPIRED.title, category: 'movies' });
    expect(activity.data.sends[0]!.error).toMatch(/Could not download the torrent/);
    expect(activity.data.sends.filter((send) => send.status === 'sent')).toHaveLength(7);
    expect(activity.data.sends.find((send) => send.title === MAGNET.title && send.downloaderName === 'TR')).toMatchObject({ category: 'shows', transfer: 'link' });
    expect(activity.data.runs.length).toBeGreaterThanOrEqual(1);
    expect(activity.data.runs[0]!.results).toHaveLength(2);

    const downloadersAfter = await call<DownloaderDto[]>('/api/downloaders');
    const qbAfter = downloadersAfter.data.find((item) => item.id === qb.data.id)!;
    expect(qbAfter.health.ok).toBe(false);
    expect(qbAfter.health.lastError).toMatch(/Could not download the torrent/);
    expect(qbAfter.hasPassword).toBe(true);

    // Updating credentials with a blank secret keeps the stored secret.
    const updatedIndexer = await call<IndexerDto>(`/api/indexers/${created.data.id}`, {
      method: 'PUT',
      body: { name: 'Torznab A', kind: 'torznab', baseUrl: stub.url, apiPath: '/api', apiKey: '', categories: [2000, 5000], enabled: true },
    });
    expect(updatedIndexer.status).toBe(200);
    expect(updatedIndexer.data.hasApiKey).toBe(true);
    expect(ctx.store.config.indexers.find((item) => item.id === created.data.id)!.apiKey).toBe(TORZNAB_KEY);
    const updatedQb = await call<DownloaderDto>(`/api/downloaders/${qb.data.id}`, {
      method: 'PUT',
      body: { name: 'qB', type: 'qbittorrent', url: stub.url, username: QB_USER, password: '', category: 'movies', enabled: true },
    });
    expect(updatedQb.status).toBe(200);
    expect(updatedQb.data.hasPassword).toBe(true);
    expect(ctx.store.config.downloaders.find((item) => item.id === qb.data.id)!.password).toBe(QB_PASSWORD);
    const qbTestAgain = await call<SimpleOkResponse>(`/api/downloaders/${qb.data.id}/test`, { method: 'POST' });
    expect(qbTestAgain.status).toBe(200);

    // Pausing an indexer hides its releases from the feed.
    const paused = await call<IndexerDto>(`/api/indexers/${jackett.data.id}`, { method: 'PATCH', body: { enabled: false } });
    expect(paused.data.enabled).toBe(false);
    const feedAfterPause = await call<FeedResponse>('/api/feed');
    expect(feedAfterPause.data.totalReleases).toBe(2);
    expect(feedAfterPause.data.items.every((item) => item.sourceCount === 1)).toBe(true);
    const disabledSend = await call<{ error: string }>('/api/send', {
      method: 'POST',
      body: { ref: dune.sources.find((source) => source.indexerName === 'Jackett')!.ref, downloaderId: qb.data.id },
    });
    expect(disabledSend.status).toBe(409);

    // Removing an indexer removes its releases.
    const deleted = await call<SimpleOkResponse>(`/api/indexers/${jackett.data.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    const feedAfterDelete = await call<FeedResponse>('/api/feed');
    expect(feedAfterDelete.data.totalReleases).toBe(2);
    expect(feedAfterDelete.data.items.every((item) => item.sources.every((source) => source.indexerName === 'Torznab A'))).toBe(true);

    // Bad search reference and input validation.
    const expiredRef = await call<{ error: string }>('/api/send', { method: 'POST', body: { ref: 'feed:00000000000000000000', downloaderId: qb.data.id } });
    expect(expiredRef.status).toBe(410);
    const emptyQuery = await call<{ error: string }>('/api/search', { method: 'POST', body: { query: '   ' } });
    expect(emptyQuery.status).toBe(400);
    const longCategory = await call<{ error: string }>('/api/send', {
      method: 'POST',
      body: { ref: dune.sources[0]!.ref, downloaderId: qb.data.id, category: 'x'.repeat(81) },
    });
    expect(longCategory.status).toBe(400);
    const unknownApi = await call<{ error: string }>('/api/nope');
    expect(unknownApi.status).toBe(404);

    // Older Transmission servers report that labels are not supported, warn on test, and receive no labels field.
    mockState.transmissionRpcVersion = 16;
    const oldTr = await call<DownloaderDto>('/api/downloaders', {
      method: 'POST',
      body: { name: 'TR Old', type: 'transmission', url: stub.url, username: TR_USER, password: TR_PASSWORD, category: 'legacy' },
    });
    expect(oldTr.status).toBe(201);
    const oldCategories = await call<DownloaderCategoryInfoDto>(`/api/downloaders/${oldTr.data.id}/categories`);
    expect(oldCategories.status).toBe(200);
    expect(oldCategories.data).toEqual({ categories: [], recent: [], labelsSupported: false, rpcVersion: 16 });
    const oldTest = await call<SimpleOkResponse>(`/api/downloaders/${oldTr.data.id}/test`, { method: 'POST' });
    expect(oldTest.status).toBe(200);
    expect(oldTest.data.message).toContain('Connected to Transmission 4.0.6.');
    expect(oldTest.data.message).toContain('RPC version 16');
    expect(oldTest.data.message).toMatch(/cannot be sent as labels/);
    const oldSend = await call<SendResponse>('/api/send', {
      method: 'POST',
      body: { ref: magnetSource.ref, downloaderId: oldTr.data.id, category: 'legacy' },
    });
    expect(oldSend.status).toBe(200);
    expect(oldSend.data.record).toMatchObject({ status: 'sent', category: 'legacy' });
    const oldRpc = findTransmissionAdd(stub.requests);
    expect(oldRpc.arguments.filename).toBe(MAGNET.magnet);
    expect(oldRpc.arguments).not.toHaveProperty('labels');
    mockState.transmissionRpcVersion = 17;

    assertNoSecrets(client.texts, dataDir);
  });

  it('uses category defaults per indexer and media type, then the client default, and lets a send override win', async () => {
    const client = await setup();
    const { call, ctx } = client;
    const dataDir = ctx.store.dataDir;

    const indexer = await call<IndexerDto>('/api/indexers', {
      method: 'POST',
      body: { name: 'Rules Indexer', kind: 'torznab', baseUrl: stub.url, apiPath: '/api', apiKey: TORZNAB_KEY },
    });
    expect(indexer.status).toBe(201);
    const duneSearch = await call<SearchResponse>('/api/search', { method: 'POST', body: { query: 'dune' } });
    const ubuntuSearch = await call<SearchResponse>('/api/search', { method: 'POST', body: { query: 'ubuntu' } });
    const magnetSearchRules = await call<SearchResponse>('/api/search', { method: 'POST', body: { query: 'magnet' } });
    const duneSource = duneSearch.data.items[0]!.sources[0]!;
    const ubuntuSource = ubuntuSearch.data.items[0]!.sources[0]!;
    const magnetSource = magnetSearchRules.data.items[0]!.sources[0]!;

    // Invalid media type and unknown indexer rules are rejected.
    const badBucket = await call<{ error: string }>('/api/downloaders', {
      method: 'POST',
      body: {
        name: 'Bad Bucket',
        type: 'qbittorrent',
        url: stub.url,
        username: QB_USER,
        password: QB_PASSWORD,
        categoryDefaults: { byMediaType: { '9999': 'x' } },
      },
    });
    expect(badBucket.status).toBe(400);
    expect(badBucket.data.error).toMatch(/valid media type/);
    const badIndexerRule = await call<{ error: string }>('/api/downloaders', {
      method: 'POST',
      body: {
        name: 'Bad Indexer Rule',
        type: 'qbittorrent',
        url: stub.url,
        username: QB_USER,
        password: QB_PASSWORD,
        categoryDefaults: { byIndexer: { 'missing-indexer': 'x' } },
      },
    });
    expect(badIndexerRule.status).toBe(400);
    expect(badIndexerRule.data.error).toMatch(/configured indexer/);

    const qb = await call<DownloaderDto>('/api/downloaders', {
      method: 'POST',
      body: {
        name: 'Rules qB',
        type: 'qbittorrent',
        url: stub.url,
        username: QB_USER,
        password: QB_PASSWORD,
        category: 'fallback',
        categoryDefaults: {
          byIndexer: { [indexer.data.id]: 'from-indexer' },
          byMediaType: { '2000': 'movies-rule', '4000': 'software-rule' },
        },
      },
    });
    expect(qb.status).toBe(201);
    expect(qb.data.categoryDefaults).toEqual({
      byIndexer: { [indexer.data.id]: 'from-indexer' },
      byMediaType: { '2000': 'movies-rule', '4000': 'software-rule' },
    });

    // Dune is a movie, but the indexer rule wins over the media type rule.
    const duneSend = await call<SendResponse>('/api/send', { method: 'POST', body: { ref: duneSource.ref, downloaderId: qb.data.id } });
    expect(duneSend.status).toBe(200);
    expect(duneSend.data.record.category).toBe('from-indexer');
    expect(multipartField(findQbAdd(stub.requests).text, 'category')).toBe('from-indexer');

    // A send-time category override wins over every rule.
    const overrideSend = await call<SendResponse>('/api/send', {
      method: 'POST',
      body: { ref: magnetSource.ref, downloaderId: qb.data.id, category: 'manual' },
    });
    expect(overrideSend.status).toBe(200);
    expect(overrideSend.data.record.category).toBe('manual');
    expect(multipartField(findQbAdd(stub.requests).text, 'category')).toBe('manual');

    // A client without an indexer rule uses its media type rule, then its client default.
    const mediaQb = await call<DownloaderDto>('/api/downloaders', {
      method: 'POST',
      body: {
        name: 'Media qB',
        type: 'qbittorrent',
        url: stub.url,
        username: QB_USER,
        password: QB_PASSWORD,
        category: 'fallback',
        categoryDefaults: { byMediaType: { '2000': 'movies-rule', '4000': 'software-rule' } },
      },
    });
    expect(mediaQb.status).toBe(201);
    const duneMediaSend = await call<SendResponse>('/api/send', { method: 'POST', body: { ref: duneSource.ref, downloaderId: mediaQb.data.id } });
    expect(duneMediaSend.status).toBe(200);
    expect(duneMediaSend.data.record.category).toBe('movies-rule');
    expect(multipartField(findQbAdd(stub.requests).text, 'category')).toBe('movies-rule');
    const ubuntuMediaSend = await call<SendResponse>('/api/send', { method: 'POST', body: { ref: ubuntuSource.ref, downloaderId: mediaQb.data.id } });
    expect(ubuntuMediaSend.status).toBe(200);
    expect(ubuntuMediaSend.data.record.category).toBe('software-rule');
    expect(multipartField(findQbAdd(stub.requests).text, 'category')).toBe('software-rule');
    const fallbackSend = await call<SendResponse>('/api/send', { method: 'POST', body: { ref: magnetSource.ref, downloaderId: mediaQb.data.id } });
    expect(fallbackSend.status).toBe(200);
    expect(fallbackSend.data.record.category).toBe('fallback');
    expect(multipartField(findQbAdd(stub.requests).text, 'category')).toBe('fallback');

    // Updating a client with a blank category keeps the previous default rules when none are sent.
    const renamed = await call<DownloaderDto>(`/api/downloaders/${qb.data.id}`, {
      method: 'PUT',
      body: { name: 'Rules qB renamed', type: 'qbittorrent', url: stub.url, username: QB_USER, password: '', category: 'fallback', enabled: true },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.data.categoryDefaults).toEqual(qb.data.categoryDefaults);

    // Removing an indexer removes its rule from download clients.
    const deletedIndexer = await call<SimpleOkResponse>(`/api/indexers/${indexer.data.id}`, { method: 'DELETE' });
    expect(deletedIndexer.status).toBe(200);
    const downloaders = await call<DownloaderDto[]>('/api/downloaders');
    const qbAfterPrune = downloaders.data.find((item) => item.id === qb.data.id)!;
    expect(qbAfterPrune.categoryDefaults.byIndexer).toEqual({});
    expect(qbAfterPrune.categoryDefaults.byMediaType).toEqual({ '2000': 'movies-rule', '4000': 'software-rule' });

    assertNoSecrets(client.texts, dataDir);
  });

  it('uses Prowlarr to import Torrent indexers and to add a new indexer from its catalog', async () => {
    const client = await setup();
    const { call, ctx } = client;
    const dataDir = ctx.store.dataDir;

    const catalogBefore = await call<{ error: string }>('/api/prowlarr/catalog');
    expect(catalogBefore.status).toBe(400);
    expect(catalogBefore.data.error).toContain('Connect Prowlarr first');

    // A wrong key is rejected and not saved.
    const badConnect = await call<{ error: string }>('/api/prowlarr', { method: 'PUT', body: { url: `${stub.url}/api/v1`, apiKey: 'wrong-prowlarr-key' } });
    expect(badConnect.status).toBe(502);
    expect(badConnect.data.error).toMatch(/rejected the API key/);
    const configAfterBad = await call<ProwlarrConfigDto>('/api/prowlarr');
    expect(configAfterBad.data.configured).toBe(false);

    // Connect with the right key. The URL is normalized and the key is not returned.
    const connected = await call<ProwlarrConnectResponse>('/api/prowlarr', { method: 'PUT', body: { url: `${stub.url}/api/v1`, apiKey: PROWLARR_KEY } });
    expect(connected.status).toBe(200);
    expect(connected.data).toMatchObject({ ok: true, indexerCount: 3, config: { configured: true, url: stub.url, hasApiKey: true, apiKeyHint: '••••5678' } });
    expect(connected.text).not.toContain(PROWLARR_KEY);
    const authRequest = [...stub.requests].reverse().find((request) => request.url.pathname === '/api/v1/indexer');
    expect(authRequest?.headers['x-api-key']).toBe(PROWLARR_KEY);

    // List Prowlarr indexers.
    const listed = await call<ProwlarrIndexerDto[]>('/api/prowlarr/indexers');
    expect(listed.status).toBe(200);
    expect([...listed.data].sort((a, b) => a.id - b.id).map((item) => [item.id, item.enable, item.protocol, item.imported])).toEqual([
      [5, true, 'torrent', false],
      [6, true, 'usenet', false],
      [7, false, 'torrent', false],
    ]);

    // Import only the enabled Torrent indexer; repeat imports are skipped.
    const imported = await call<ProwlarrImportResultDto>('/api/prowlarr/import', { method: 'POST', body: { ids: [5] } });
    expect(imported.status).toBe(200);
    expect(imported.data.added).toHaveLength(1);
    expect(imported.data.added[0]).toMatchObject({
      name: 'Prowlarr Torrents',
      kind: 'prowlarr',
      prowlarrId: 5,
      apiPath: '/api/v1/indexer/5/newznab',
      baseUrl: stub.url,
      hasApiKey: true,
    });
    expect(imported.text).not.toContain(PROWLARR_KEY);
    const again = await call<ProwlarrImportResultDto>('/api/prowlarr/import', { method: 'POST', body: { ids: [5] } });
    expect(again.data).toEqual({ added: [], skipped: 1 });
    const usenetImport = await call<{ error: string }>('/api/prowlarr/import', { method: 'POST', body: { ids: [6] } });
    expect(usenetImport.status).toBe(400);
    expect(usenetImport.data.error).toMatch(/not a Torrent indexer/);
    const disabledImport = await call<{ error: string }>('/api/prowlarr/import', { method: 'POST', body: { ids: [7] } });
    expect(disabledImport.status).toBe(400);
    expect(disabledImport.data.error).toMatch(/disabled in Prowlarr/);
    const listedAfter = await call<ProwlarrIndexerDto[]>('/api/prowlarr/indexers');
    expect(listedAfter.data.find((item) => item.id === 5)).toMatchObject({ imported: true });

    // Prowlarr-managed indexers cannot be edited directly.
    const managedEdit = await call<{ error: string }>(`/api/indexers/${imported.data.added[0]!.id}`, {
      method: 'PUT',
      body: { name: 'Prowlarr Torrents', kind: 'torznab', baseUrl: stub.url, apiPath: '/api', apiKey: PROWLARR_KEY },
    });
    expect(managedEdit.status).toBe(400);
    expect(managedEdit.data.error).toMatch(/managed by Prowlarr/);

    // Catalog: flattened presets and Torrent-only.
    const catalog = await call<ProwlarrCatalogSummaryDto[]>('/api/prowlarr/catalog');
    expect(catalog.status).toBe(200);
    expect(catalog.data).toHaveLength(2);
    expect(catalog.data.map((item) => item.name).sort()).toEqual(['1337x', 'Torznab']);
    expect(catalog.text).not.toContain('Usenet Only');
    const torznabEntry = catalog.data.find((item) => item.name === 'Torznab')!;
    const x1337 = catalog.data.find((item) => item.name === '1337x')!;

    const torznabDetail = await call<ProwlarrCatalogDetailDto>(`/api/prowlarr/catalog/${torznabEntry.id}`);
    expect(torznabDetail.status).toBe(200);
    expect(torznabDetail.data.fields.map((field) => field.name)).toEqual(['baseUrl', 'apiPath', 'apiKey', 'categories', 'additionalParameters']);
    expect(torznabDetail.data.fields.find((field) => field.name === 'categories')!.type).toBe('categories');

    const x1337Detail = await call<ProwlarrCatalogDetailDto>(`/api/prowlarr/catalog/${x1337.id}`);
    expect(x1337Detail.status).toBe(200);
    expect(x1337Detail.data.description).toBe('1337x Torrent indexer');
    expect(x1337Detail.data.fields.map((field) => field.name)).toEqual(['baseUrl', 'apiKey', 'categories']);
    expect(x1337Detail.data.fields.find((field) => field.name === 'categories')!.selectOptions).toHaveLength(2);

    // Add an indexer through Prowlarr's catalog and import it into our feed at the same time.
    const added = await call<{ prowlarrId: number; name: string; indexer: IndexerDto }>('/api/prowlarr/indexers', {
      method: 'POST',
      body: {
        catalogId: torznabEntry.id,
        name: 'My Torznab',
        addToMyIndexers: true,
        fields: {
          baseUrl: `${stub.url}/`,
          apiPath: '/api',
          apiKey: TORZNAB_KEY,
          categories: '5000, 5040',
          additionalParameters: '&x=1',
        },
      },
    });
    expect(added.status).toBe(201);
    expect(added.data).toMatchObject({ prowlarrId: 99, name: 'My Torznab', indexer: { name: 'My Torznab', kind: 'prowlarr', prowlarrId: 99 } });
    expect(added.text).not.toContain(TORZNAB_KEY);
    expect(added.text).not.toContain(PROWLARR_KEY);

    // Check the exact payload sent to Prowlarr: coerced categories, app profile, tags, redirect and untouched defaults.
    const payload = mockState.lastProwlarrCreated!;
    expect(payload).toMatchObject({ name: 'My Torznab', enable: true, redirect: true, appProfileId: 1, priority: 25, tags: [], implementation: 'Torznab', configContract: 'TorznabSettings' });
    const sentFields = payload.fields as Array<{ name: string; value: unknown }>;
    expect(sentFields.find((field) => field.name === 'baseUrl')!.value).toBe(`${stub.url}/`);
    expect(sentFields.find((field) => field.name === 'apiPath')!.value).toBe('/api');
    expect(sentFields.find((field) => field.name === 'apiKey')!.value).toBe(TORZNAB_KEY);
    expect(sentFields.find((field) => field.name === 'categories')!.value).toEqual([5000, 5040]);
    expect(sentFields.find((field) => field.name === 'additionalParameters')!.value).toBe('&x=1');
    expect(sentFields.find((field) => field.name === 'infoField')!.value).toBe('<b>Helpful</b> text');

    // Prowlarr validation errors are shown to the user.
    const broken = await call<{ error: string }>('/api/prowlarr/indexers', {
      method: 'POST',
      body: { catalogId: torznabEntry.id, name: 'Broken', addToMyIndexers: true, fields: { baseUrl: stub.url, apiKey: TORZNAB_KEY } },
    });
    expect(broken.status).toBe(400);
    expect(broken.data.error).toContain('Unable to connect to indexer');
    expect(ctx.store.config.indexers.some((indexer) => indexer.name === 'Broken')).toBe(false);

    // Wrong catalog id.
    const badCatalog = await call<{ error: string }>('/api/prowlarr/catalog/000000000000');
    expect(badCatalog.status).toBe(404);

    // Refresh through Prowlarr's Torznab proxy for both the imported and new indexer.
    const refreshed = await call<RefreshResponse>('/api/refresh', { method: 'POST' });
    expect(refreshed.status).toBe(200);
    expect(refreshed.data.run.results.map((result) => [result.indexerName, result.ok, result.found, result.added])).toEqual([
      ['Prowlarr Torrents', true, 2, 2],
      ['My Torznab', true, 2, 2],
    ]);
    expect(refreshed.data.status.prowlarr.configured).toBe(true);
    const feed = await call<FeedResponse>('/api/feed');
    expect(feed.data.items).toHaveLength(2);
    expect(feed.data.items[0]!.sourceCount).toBe(2);
    expect(feed.data.items[0]!.sources.every((source) => source.indexerKind === 'prowlarr')).toBe(true);
    expect(feed.text).not.toContain('apikey=');

    // Send an imported Prowlarr release to qBittorrent. The .torrent is downloaded through Prowlarr's proxy, with the category.
    const qb = await call<DownloaderDto>('/api/downloaders', {
      method: 'POST',
      body: { name: 'qB', type: 'qbittorrent', url: stub.url, username: QB_USER, password: QB_PASSWORD, category: 'movies' },
    });
    expect(qb.status).toBe(201);
    const send = await call<SendResponse>('/api/send', { method: 'POST', body: { ref: feed.data.items[0]!.sources[0]!.ref, downloaderId: qb.data.id } });
    expect(send.status).toBe(200);
    expect(send.data.record).toMatchObject({
      status: 'sent',
      transfer: 'upload',
      category: 'movies',
      indexerName: feed.data.items[0]!.sources[0]!.indexerName,
    });
    const proxyDownload = stub.requests.find((request) => /^\/api\/v1\/indexer\/(5|99)\/download$/.test(request.url.pathname));
    expect(proxyDownload).toBeDefined();
    expect(proxyDownload!.url.searchParams.get('apikey')).toBe(PROWLARR_KEY);
    expect(multipartField(findQbAdd(stub.requests).text, 'category')).toBe('movies');

    assertNoSecrets(client.texts, dataDir);
  });

  it('uses the qui API to list instances and send to multiple qBittorrent instances', async () => {
    const client = await setup();
    const { call, ctx } = client;
    const dataDir = ctx.store.dataDir;

    const indexer = await call<IndexerDto>('/api/indexers', {
      method: 'POST',
      body: { name: 'Qui Indexer', kind: 'torznab', baseUrl: stub.url, apiPath: '/api', apiKey: TORZNAB_KEY },
    });
    expect(indexer.status).toBe(201);
    const duneSearch = await call<SearchResponse>('/api/search', { method: 'POST', body: { query: 'dune' } });
    const magnetSearch = await call<SearchResponse>('/api/search', { method: 'POST', body: { query: 'magnet' } });
    const duneRef = duneSearch.data.items[0]!.sources[0]!.ref;
    const magnetRef = magnetSearch.data.items[0]!.sources[0]!.ref;

    // List the qBittorrent instances behind qui. The URL is normalized and the key is not returned.
    const listed = await call<QuiInstanceDto[]>('/api/downloaders/qui/instances', {
      method: 'POST',
      body: { url: `${stub.url}/api`, apiKey: QUI_KEY },
    });
    expect(listed.status).toBe(200);
    expect(listed.data).toEqual([
      { id: 1, name: 'Seedbox', connected: true },
      { id: 2, name: 'Home', connected: true },
    ]);
    expect(listed.text).not.toContain(QUI_KEY);
    const instanceRequest = [...stub.requests].reverse().find((request) => request.url.pathname === '/api/instances');
    expect(instanceRequest?.headers['x-api-key']).toBe(QUI_KEY);

    // A wrong key is rejected.
    const badList = await call<{ error: string }>('/api/downloaders/qui/instances', {
      method: 'POST',
      body: { url: stub.url, apiKey: 'wrong-qui-key' },
    });
    expect(badList.status).toBe(502);
    expect(badList.data.error).toMatch(/rejected the API key/);

    // A qui client must select an instance.
    const noInstance = await call<{ error: string }>('/api/downloaders', {
      method: 'POST',
      body: { name: 'No Instance', type: 'qui', url: stub.url, password: QUI_KEY },
    });
    expect(noInstance.status).toBe(400);
    expect(noInstance.data.error).toMatch(/Choose a qui instance/);

    // Add one Torrent Wire client for each qui instance.
    const seedbox = await call<DownloaderDto>('/api/downloaders', {
      method: 'POST',
      body: {
        name: 'qui Seedbox',
        type: 'qui',
        url: `${stub.url}/api`,
        password: QUI_KEY,
        quiInstanceId: 1,
        quiInstanceName: 'Seedbox',
        category: 'movies',
      },
    });
    expect(seedbox.status).toBe(201);
    expect(seedbox.data).toMatchObject({
      type: 'qui',
      url: stub.url,
      category: 'movies',
      hasPassword: true,
      quiInstanceId: 1,
      quiInstanceName: 'Seedbox',
    });
    expect(seedbox.data).not.toHaveProperty('password');
    expect(seedbox.data).not.toHaveProperty('apiKey');
    const home = await call<DownloaderDto>('/api/downloaders', {
      method: 'POST',
      body: { name: 'qui Home', type: 'qui', url: stub.url, password: QUI_KEY, quiInstanceId: 2, quiInstanceName: 'Home', category: 'kids' },
    });
    expect(home.status).toBe(201);

    // Test connection reports the instance and the qBittorrent version.
    const seedboxTest = await call<SimpleOkResponse>(`/api/downloaders/${seedbox.data.id}/test`, { method: 'POST' });
    expect(seedboxTest.status).toBe(200);
    expect(seedboxTest.data.message).toBe('Connected to qui instance “Seedbox” (qBittorrent v5.0.0).');

    // An instance ID that qui does not have gives a clear error.
    const ghost = await call<DownloaderDto>('/api/downloaders', {
      method: 'POST',
      body: { name: 'qui Ghost', type: 'qui', url: stub.url, password: QUI_KEY, quiInstanceId: 99, quiInstanceName: 'Ghost' },
    });
    expect(ghost.status).toBe(201);
    const ghostTest = await call<{ error: string }>(`/api/downloaders/${ghost.data.id}/test`, { method: 'POST' });
    expect(ghostTest.status).toBe(502);
    expect(ghostTest.data.error).toMatch(/qui has no instance #99/);
    const ghostDelete = await call<SimpleOkResponse>(`/api/downloaders/${ghost.data.id}`, { method: 'DELETE' });
    expect(ghostDelete.status).toBe(200);

    // Category lists come from the selected instance.
    const seedboxCategories = await call<DownloaderCategoryInfoDto>(`/api/downloaders/${seedbox.data.id}/categories`);
    expect(seedboxCategories.status).toBe(200);
    expect(seedboxCategories.data).toEqual({ categories: ['movies', 'tv'], recent: [], labelsSupported: null, rpcVersion: null });
    const homeCategories = await call<DownloaderCategoryInfoDto>(`/api/downloaders/${home.data.id}/categories`);
    expect(homeCategories.status).toBe(200);
    expect(homeCategories.data).toEqual({ categories: ['kids', 'movies'], recent: [], labelsSupported: null, rpcVersion: null });

    // Send the same release to both qui instances. Each call goes to its own instance path with its own category.
    const seedboxSend = await call<SendResponse>('/api/send', { method: 'POST', body: { ref: duneRef, downloaderId: seedbox.data.id } });
    expect(seedboxSend.status).toBe(200);
    expect(seedboxSend.data.record).toMatchObject({
      status: 'sent',
      transfer: 'upload',
      remoteId: null,
      downloaderName: 'qui Seedbox',
      category: 'movies',
    });
    const seedboxUpload = findQuiAdd(stub.requests, 1);
    expect(seedboxUpload.headers['x-api-key']).toBe(QUI_KEY);
    expect(seedboxUpload.text).toContain('name="torrent"');
    expect(seedboxUpload.text).toMatch(/filename="Dune\.Part\.Two[^"]*\.torrent"/);
    expect(multipartField(seedboxUpload.text, 'category')).toBe('movies');

    const homeSend = await call<SendResponse>('/api/send', { method: 'POST', body: { ref: duneRef, downloaderId: home.data.id } });
    expect(homeSend.status).toBe(200);
    expect(homeSend.data.record).toMatchObject({ status: 'sent', transfer: 'upload', downloaderName: 'qui Home', category: 'kids' });
    const homeUpload = findQuiAdd(stub.requests, 2);
    expect(homeUpload.headers['x-api-key']).toBe(QUI_KEY);
    expect(multipartField(homeUpload.text, 'category')).toBe('kids');

    // A magnet goes straight to qui in the urls field, with the send-time category override.
    const magnetSend = await call<SendResponse>('/api/send', {
      method: 'POST',
      body: { ref: magnetRef, downloaderId: seedbox.data.id, category: 'anime' },
    });
    expect(magnetSend.status).toBe(200);
    expect(magnetSend.data.record).toMatchObject({ status: 'sent', transfer: 'link', category: 'anime' });
    const magnetUpload = findQuiAdd(stub.requests, 1);
    expect(multipartField(magnetUpload.text, 'urls')).toBe(MAGNET.magnet);
    expect(multipartField(magnetUpload.text, 'category')).toBe('anime');
    expect(magnetUpload.text).not.toContain('name="torrent"');

    // Recent categories are tracked per qui client.
    const seedboxRecent = await call<DownloaderCategoryInfoDto>(`/api/downloaders/${seedbox.data.id}/categories`);
    expect(seedboxRecent.data.recent).toEqual(['anime', 'movies']);
    const homeRecent = await call<DownloaderCategoryInfoDto>(`/api/downloaders/${home.data.id}/categories`);
    expect(homeRecent.data.recent).toEqual(['kids']);

    // Editing with a blank API key keeps the stored key.
    const edited = await call<DownloaderDto>(`/api/downloaders/${home.data.id}`, {
      method: 'PUT',
      body: { name: 'qui Home', type: 'qui', url: stub.url, password: '', quiInstanceId: 2, quiInstanceName: 'Home', category: 'kids', enabled: true },
    });
    expect(edited.status).toBe(200);
    expect(edited.data.hasPassword).toBe(true);
    expect(ctx.store.config.downloaders.find((item) => item.id === home.data.id)!.password).toBe(QUI_KEY);

    assertNoSecrets(client.texts, dataDir);
  });
});
