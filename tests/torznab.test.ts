import { describe, expect, it } from 'vitest';
import { AppError } from '../server/errors';
import { buildIndexerQueryUrl, findTorznabError, parseTorznab } from '../server/torznab';
import { groupEntries, type GroupEntry } from '../server/feed';
import { assertTorrentBytes, isMagnetUrl, torrentFilename } from '../server/torrent';
import { buildCatalogEntries } from '../server/prowlarr';
import { normalizeBaseUrl, normalizeApiPath } from '../server/net';

const FEED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <channel>
    <title>Test Indexer</title>
    <item>
      <title>Dune.Part.Two.2024.2160p.UHD.BluRay.x265-GRP</title>
      <guid isPermaLink="false">dune-1</guid>
      <link>https://indexer.example/api?t=get&amp;id=dune-1&amp;apikey=SECRET</link>
      <pubDate>Sat, 19 Dec 2026 12:00:00 +0000</pubDate>
      <category>Movies &gt; UHD</category>
      <enclosure url="https://indexer.example/api?t=get&amp;id=dune-1&amp;apikey=SECRET" length="1234" type="application/x-bittorrent" />
      <torznab:attr name="category" value="2045" />
      <torznab:attr name="size" value="64424509440" />
      <torznab:attr name="seeders" value="42" />
      <torznab:attr name="peers" value="9" />
      <torznab:attr name="files" value="3" />
    </item>
    <item>
      <title>Ubuntu 24.04 LTS Desktop amd64</title>
      <guid isPermaLink="false">ubuntu-1</guid>
      <link>magnet:?xt=urn:btih:abcdef1234567890abcdef1234567890abcdef12&amp;dn=Ubuntu</link>
      <pubDate>Fri, 18 Dec 2026 08:30:00 +0000</pubDate>
      <enclosure url="/api?t=get&amp;id=ubuntu-1&amp;apikey=SECRET" length="6000000000" type="application/x-bittorrent" />
      <torznab:attr name="category" value="4020" />
      <torznab:attr name="seeders" value="7" />
      <torznab:attr name="peers" value="2" />
    </item>
  </channel>
</rss>`;

describe('Torznab parser', () => {
  it('parses titles, attributes, dates, relative download URLs and magnet links', () => {
    const result = parseTorznab(FEED_XML, 'https://indexer.example/api?t=search&apikey=SECRET');
    expect(result.releases).toHaveLength(2);
    const dune = result.releases[0]!;
    expect(dune.title).toBe('Dune.Part.Two.2024.2160p.UHD.BluRay.x265-GRP');
    expect(dune.guid).toBe('dune-1');
    expect(dune.downloadUrl).toBe('https://indexer.example/api?t=get&id=dune-1&apikey=SECRET');
    expect(dune.publishedAt).toBe('2026-12-19T12:00:00.000Z');
    expect(dune.categoryIds).toEqual([2045]);
    expect(dune.categoryLabel).toBe('Movies > UHD');
    expect(dune.sizeBytes).toBe(64424509440);
    expect(dune.seeders).toBe(42);
    expect(dune.leechers).toBe(9);
    expect(dune.files).toBe(3);
    expect(dune.detailsUrl).toBeNull();

    const ubuntu = result.releases[1]!;
    expect(ubuntu.downloadUrl).toBe('magnet:?xt=urn:btih:abcdef1234567890abcdef1234567890abcdef12&dn=Ubuntu');
    expect(isMagnetUrl(ubuntu.downloadUrl)).toBe(true);
    expect(ubuntu.categoryIds).toEqual([4020]);
    expect(ubuntu.sizeBytes).toBe(6000000000);
    expect(ubuntu.seeders).toBe(7);
    expect(ubuntu.leechers).toBe(2);
  });

  it('parses a torznab magneturl attribute and falls back to grabs for seeders', () => {
    const xml = `<?xml version="1.0"?><rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel><item>
      <title>Magnet.Release.2026-GRP</title>
      <guid>magnet-1</guid>
      <link>https://indexer.example/details/1</link>
      <torznab:attr name="magneturl" value="magnet:?xt=urn:btih:1234567890abcdef1234567890abcdef12345678" />
      <torznab:attr name="grabs" value="15" />
    </item></channel></rss>`;
    const result = parseTorznab(xml, 'https://indexer.example/api');
    expect(result.releases).toHaveLength(1);
    expect(result.releases[0]!.downloadUrl).toMatch(/^magnet:\?xt=/);
    expect(result.releases[0]!.seeders).toBe(15);
    expect(result.releases[0]!.detailsUrl).toBe('https://indexer.example/details/1');
  });

  it('turns a Torznab error document into a clear error', () => {
    let caught: unknown;
    try {
      parseTorznab('<?xml version="1.0"?><error code="100" description="Incorrect user credentials"/>', 'https://indexer.example/api');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).message).toBe('Indexer error (code 100): Incorrect user credentials');
    expect(findTorznabError('<error code="101" description="Account expired"/>')).toEqual({ code: '101', description: 'Account expired' });
  });

  it('rejects HTML pages with an API path hint', () => {
    expect(() => parseTorznab('<!DOCTYPE html><html><body>Login</body></html>', 'https://indexer.example/api')).toThrow(/web page instead of Torznab XML/);
  });

  it('parses JSON Torznab responses as a fallback', () => {
    const body = JSON.stringify({
      channel: {
        response: { offset: 0, total: 1 },
        item: [
          {
            title: 'JSON.Release.2026',
            guid: 'json-1',
            link: 'https://indexer.example/api?t=get&id=json-1&apikey=SECRET',
            pubDate: '2026-12-19T10:00:00Z',
            category: [{ '@id': '5040', '@name': 'TV' }],
            attr: [
              { name: 'size', value: '12345' },
              { name: 'seeders', value: '4' },
            ],
          },
        ],
      },
    });
    const result = parseTorznab(body, 'https://indexer.example/api');
    expect(result.total).toBe(1);
    expect(result.releases[0]).toMatchObject({ title: 'JSON.Release.2026', sizeBytes: 12345, seeders: 4, categoryIds: [5040] });
    expect(() => parseTorznab('{"error":{"code":"100","description":"Bad key"}}', 'https://x')).toThrow(/Bad key/);
  });

  it('accepts caps responses for connection tests', () => {
    expect(parseTorznab('<caps><server title="Test"/></caps>', 'https://indexer.example/api?t=caps')).toEqual({ releases: [], total: null });
  });
});

describe('Torznab query builder', () => {
  const indexer = {
    baseUrl: 'https://indexer.example',
    apiPath: '/api',
    apiKey: 'KEY123',
    categories: [2000, 5000],
    feedQuery: '',
  };

  it('builds a feed URL without q and with configured categories', () => {
    const url = new URL(buildIndexerQueryUrl(indexer, { limit: 50 }));
    expect(url.pathname).toBe('/api');
    expect(url.searchParams.get('t')).toBe('search');
    expect(url.searchParams.get('apikey')).toBe('KEY123');
    expect(url.searchParams.get('extended')).toBe('1');
    expect(url.searchParams.get('cat')).toBe('2000,5000');
    expect(url.searchParams.has('q')).toBe(false);
  });

  it('uses a feed query when configured and lets a search override it and category', () => {
    const feed = new URL(buildIndexerQueryUrl({ ...indexer, feedQuery: 'daily' }, {}));
    expect(feed.searchParams.get('q')).toBe('daily');
    const search = new URL(buildIndexerQueryUrl(indexer, { q: 'dune part two', category: 2000, limit: 20 }));
    expect(search.searchParams.get('q')).toBe('dune part two');
    expect(search.searchParams.get('cat')).toBe('2000');
    expect(search.searchParams.get('limit')).toBe('20');
  });
});

describe('Feed grouping', () => {
  const make = (overrides: Partial<GroupEntry>): GroupEntry => ({
    ref: 'feed:a',
    indexerId: 'i1',
    indexerName: 'Indexer One',
    indexerKind: 'torznab',
    title: 'Dune.Part.Two.2024.2160p.UHD.BluRay.x265-GRP',
    publishedAt: '2026-12-19T12:00:00.000Z',
    firstSeenAt: '2026-12-20T10:00:00.000Z',
    categoryIds: [2045],
    categoryLabel: 'Movies > UHD',
    sizeBytes: 1000,
    seeders: 5,
    leechers: 1,
    ...overrides,
  });

  it('merges the same release from multiple indexers and picks the best source first', () => {
    const items = groupEntries(
      [
        make({ ref: 'feed:1', indexerId: 'i1', indexerName: 'One', seeders: 2, sizeBytes: 900 }),
        make({ ref: 'feed:2', indexerId: 'i2', indexerName: 'Two', title: 'Dune Part Two 2024 2160p UHD BluRay x265-GRP', seeders: 20, sizeBytes: 1200 }),
      ],
      '2026-12-20T09:59:00.000Z',
      '2026-12-20T10:05:00.000Z',
    );
    expect(items).toHaveLength(1);
    const item = items[0]!;
    expect(item.sourceCount).toBe(2);
    expect(item.sources.map((source) => source.ref)).toEqual(['feed:2', 'feed:1']);
    expect(item.sizeBytes).toBe(1200);
    expect(item.seeders).toBe(20);
    expect(item.bucketId).toBe(2000);
    expect(item.bucketLabel).toBe('Movies');
    expect(item.categoryLabel).toBe('Movies · UHD');
    expect(item.isNew).toBe(true);
  });

  it('marks items as old when they were first seen before the latest refresh', () => {
    const items = groupEntries([make({ firstSeenAt: '2026-12-20T09:00:00.000Z' })], '2026-12-20T09:59:00.000Z', '2026-12-20T10:05:00.000Z');
    expect(items[0]!.isNew).toBe(false);
  });
});

describe('Helpers', () => {
  it('normalizes URLs and API paths', () => {
    expect(normalizeBaseUrl('localhost:9696/', 'Prowlarr URL', ['/api/v1', '/api'])).toBe('http://localhost:9696');
    expect(normalizeBaseUrl('http://host:8080/qbittorrent/api/v2', 'URL', ['/api/v2', '/api'])).toBe('http://host:8080/qbittorrent');
    expect(normalizeBaseUrl('http://host:9091/transmission/rpc', 'URL', ['/transmission/rpc', '/rpc'])).toBe('http://host:9091');
    expect(normalizeApiPath('api/', '/api')).toBe('/api');
    expect(() => normalizeBaseUrl('ftp://host', 'URL')).toThrow(/http/);
    expect(() => normalizeBaseUrl('http://user:pass@host', 'URL')).toThrow(/username or password/);
  });

  it('makes safe torrent filenames and validates torrent bytes', () => {
    expect(torrentFilename('Dune: Part/Two? <2024>')).toBe('Dune Part Two 2024.torrent');
    expect(torrentFilename('...')).toBe('release.torrent');
    const valid = Buffer.concat([Buffer.from('d8:announce35:http://tracker.example/announce'), Buffer.from('4:infod6:lengthi1024eee')]);
    assertTorrentBytes(valid);
    expect(() => assertTorrentBytes(Buffer.from('<html><body>Login</body></html>'))).toThrow(/web page instead of a torrent/);
    expect(() => assertTorrentBytes(Buffer.from('<error code="300" description="No such release"/>'))).toThrow(/No such release/);
    expect(() => assertTorrentBytes(Buffer.from('not a torrent'))).toThrow(/valid torrent file/);
  });

  it('flattens Prowlarr catalog presets and keeps only Torrent indexers', () => {
    const entries = buildCatalogEntries([
      { name: 'Torznab', implementation: 'Torznab', protocol: 'torrent', fields: [{ name: 'baseUrl', type: 'textbox', value: '' }] },
      {
        name: 'Cardigann',
        implementation: 'Cardigann',
        protocol: 'torrent',
        presets: [
          { name: '1337x', definitionName: '1337x', implementation: 'Cardigann', protocol: 'torrent', fields: [] },
          { name: 'Usenet Only', implementation: 'Newznab', protocol: 'usenet', fields: [] },
        ],
      },
    ]);
    expect(entries.map((entry) => entry.summary.name)).toEqual(['1337x', 'Torznab']);
    expect(entries[0]!.template.definitionName).toBe('1337x');
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(2);
  });

  it('fills base URL dropdown options from the parent definition URL list', () => {
    const entries = buildCatalogEntries([
      {
        name: 'Cardigann',
        implementation: 'Cardigann',
        protocol: 'torrent',
        indexerUrls: ['https://a.example', 'https://b.example'],
        presets: [
          {
            name: 'Multi Mirror',
            definitionName: 'multimirror',
            implementation: 'Cardigann',
            protocol: 'torrent',
            fields: [
              { name: 'baseUrl', type: 'select', value: '', selectOptionsProviderAction: 'getUrls' },
              { name: 'apiKey', type: 'textbox', value: '' },
            ],
          },
        ],
      },
    ]);
    const fields = entries[0]!.template.fields ?? [];
    expect(entries[0]!.summary.indexerUrls).toEqual(['https://a.example', 'https://b.example']);
    expect(fields[0]!.selectOptions?.map((option) => option.value)).toEqual(['https://a.example', 'https://b.example']);
    expect(fields[0]!.value).toBe('https://a.example');
    expect(fields[1]!.selectOptions).toBeFalsy();
  });
});
