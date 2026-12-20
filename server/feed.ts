import { createHash, randomUUID } from 'node:crypto';
import { normalizeTitle, pickPrimaryCategory } from '../shared/categories';
import type { FeedItemDto, FeedResponse, IndexerKind, ReleaseGroupMode, SearchErrorDto, SearchResponse, SentTargetDto, SourceDto } from '../shared/types';
import { badRequest, conflict, gone, redactSecrets } from './errors';
import type { FetchLike } from './dto';
import { asErrorMessage } from './errors';
import type { TorznabClient, ParsedRelease, SearchOptions } from './torznab';
import type { DataStore, IndexerConfig, SendRecord, StoredRelease } from './store';

const NON_GROUP_SUFFIXES = new Set([
  'x264',
  'x265',
  'h264',
  'h265',
  'hevc',
  'avc',
  'av1',
  'xvid',
  'divx',
  '10bit',
  '8bit',
  'proper',
  'repack',
  'internal',
  'limited',
  'remux',
  'web',
  'webrip',
  'webdl',
  'dl',
  'bluray',
  'bdrip',
  'brrip',
  'hdrip',
  'dvdrip',
  'hdtv',
  'pdtv',
  'sdtv',
  'uhd',
  '4k',
  '1080p',
  '720p',
  '480p',
  '2160p',
  'hdr',
  'hdr10',
  'dv',
  'flac',
  'mp3',
  'aac',
  'alac',
  'iso',
  'epub',
  'amd64',
  'x64',
  'x86',
]);

/**
 * Read the release group from the end of a scene-style release name, such as -NTb or -FLUX.
 * Common codec, source and format suffixes are not groups.
 */
export function extractReleaseGroup(title: string): string | null {
  const match = /-([A-Za-z0-9][A-Za-z0-9._]{0,29})$/.exec(title.trim());
  if (!match) return null;
  const token = match[1] as string;
  const lower = token.toLowerCase();
  if (NON_GROUP_SUFFIXES.has(lower) || /^\d+$/.test(lower)) return null;
  return token;
}

export function isReleaseGroupAllowed(title: string, mode: ReleaseGroupMode, groups: readonly string[]): boolean {
  if (mode === 'all') return true;
  const group = extractReleaseGroup(title);
  const listed = new Set(groups.map((value) => value.trim().toLowerCase()).filter(Boolean));
  if (mode === 'only') return group !== null && listed.has(group.toLowerCase());
  return group === null || !listed.has(group.toLowerCase());
}

export interface GroupEntry {
  ref: string;
  indexerId: string;
  indexerName: string;
  indexerKind: IndexerKind;
  title: string;
  publishedAt: string | null;
  firstSeenAt: string | null;
  categoryIds: number[];
  categoryLabel: string | null;
  sizeBytes: number | null;
  seeders: number | null;
  leechers: number | null;
}

export function makeReleaseId(indexerId: string, guid: string): string {
  return createHash('sha1').update(`${indexerId}\u0000${guid}`).digest('hex').slice(0, 20);
}

function maxNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

function latestDate(values: Array<string | null>): string | null {
  let best: string | null = null;
  for (const value of values) {
    if (!value) continue;
    if (!best || value > best) best = value;
  }
  return best;
}

function earliestDate(values: Array<string | null>): string | null {
  let best: string | null = null;
  for (const value of values) {
    if (!value) continue;
    if (!best || value < best) best = value;
  }
  return best;
}

function sentTargetsForTitle(title: string, sends: readonly SendRecord[]): SentTargetDto[] {
  const key = normalizeTitle(title);
  if (!key) return [];
  const seen = new Set<string>();
  const targets: SentTargetDto[] = [];
  for (const send of sends) {
    if (send.status !== 'sent' || !send.downloaderId) continue;
    if (normalizeTitle(send.title) !== key) continue;
    if (seen.has(send.downloaderId)) continue;
    seen.add(send.downloaderId);
    targets.push({
      downloaderId: send.downloaderId,
      downloaderName: send.downloaderName,
      sentAt: send.createdAt,
      category: send.category,
    });
  }
  return targets;
}

/** Merge releases with the same normalized title into one feed item with multiple sources. */
export function groupEntries(entries: GroupEntry[], newSince: string | null, nowIso: string, sends: readonly SendRecord[] = []): FeedItemDto[] {
  const buckets = new Map<string, GroupEntry[]>();
  for (const entry of entries) {
    const normalized = normalizeTitle(entry.title);
    const key = normalized || `__ref:${entry.ref}`;
    const list = buckets.get(key);
    if (list) list.push(entry);
    else buckets.set(key, [entry]);
  }

  const items: FeedItemDto[] = [];
  for (const [key, group] of buckets) {
    const sorted = [...group].sort((a, b) => {
      const seeders = (b.seeders ?? -1) - (a.seeders ?? -1);
      if (seeders !== 0) return seeders;
      const size = (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1);
      if (size !== 0) return size;
      return (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '');
    });

    // Prefer the title that appears most often across sources; ties go to the first source.
    const titleCounts = new Map<string, number>();
    for (const entry of sorted) titleCounts.set(entry.title, (titleCounts.get(entry.title) ?? 0) + 1);
    let title = sorted[0]?.title ?? 'Untitled';
    let bestCount = 0;
    for (const entry of sorted) {
      const count = titleCounts.get(entry.title) ?? 0;
      if (count > bestCount) {
        bestCount = count;
        title = entry.title;
      }
    }

    const categoryIds = [...new Set(sorted.flatMap((entry) => entry.categoryIds))].sort((a, b) => a - b);
    const fallbackLabel = sorted.find((entry) => entry.categoryLabel)?.categoryLabel ?? null;
    const primary = pickPrimaryCategory(categoryIds, fallbackLabel);
    const publishedAt = latestDate(sorted.map((entry) => entry.publishedAt)) ?? earliestDate(sorted.map((entry) => entry.firstSeenAt)) ?? nowIso;
    const firstSeenAt = earliestDate(sorted.map((entry) => entry.firstSeenAt)) ?? publishedAt;
    const sizeBytes = sorted.reduce<number | null>((acc, entry) => maxNullable(acc, entry.sizeBytes), null);
    const seeders = sorted.reduce<number | null>((acc, entry) => maxNullable(acc, entry.seeders), null);
    const leechers = sorted.reduce<number | null>((acc, entry) => maxNullable(acc, entry.leechers), null);
    const isNew = Boolean(newSince && sorted.some((entry) => entry.firstSeenAt && entry.firstSeenAt >= newSince));
    const sources: SourceDto[] = sorted.map((entry) => ({
      ref: entry.ref,
      indexerId: entry.indexerId,
      indexerName: entry.indexerName,
      indexerKind: entry.indexerKind,
      sizeBytes: entry.sizeBytes,
      publishedAt: entry.publishedAt,
      seeders: entry.seeders,
      leechers: entry.leechers,
    }));
    const id = createHash('sha1').update(key).digest('hex').slice(0, 16);

    items.push({
      id,
      title,
      categoryIds,
      categoryLabel: primary.name,
      bucketId: primary.bucketId,
      bucketLabel: primary.bucketLabel,
      sizeBytes,
      publishedAt,
      firstSeenAt,
      seeders,
      leechers,
      releaseGroup: extractReleaseGroup(title),
      isNew,
      sourceCount: sources.length,
      sources,
      sentTo: sentTargetsForTitle(title, sends),
    });
  }

  items.sort((a, b) => {
    const byDate = b.publishedAt.localeCompare(a.publishedAt);
    if (byDate !== 0) return byDate;
    return b.firstSeenAt.localeCompare(a.firstSeenAt);
  });
  return items;
}

interface SearchSession {
  expiresAt: number;
  refs: Map<string, { release: ParsedRelease; indexerId: string }>;
}

export interface ResolvedRelease {
  release: Pick<ParsedRelease, 'title' | 'downloadUrl' | 'guid' | 'categoryIds' | 'categoryLabel'> & { id?: string };
  indexer: IndexerConfig;
}

export interface SearchInput {
  query: string;
  category?: number;
  indexerIds?: string[];
  limit?: number;
}

const MAX_SEARCH_SESSIONS = 12;
const SEARCH_TTL_MS = 20 * 60 * 1000;

export class ReleaseService {
  private readonly searches = new Map<string, SearchSession>();

  constructor(
    private readonly store: DataStore,
    private readonly torznab: TorznabClient,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private enabledIndexers(): IndexerConfig[] {
    return this.store.config.indexers.filter((indexer) => indexer.enabled);
  }

  getFeed(): FeedResponse {
    const nowIso = new Date(this.now()).toISOString();
    const settings = this.store.config.settings;
    const indexerMap = new Map(this.enabledIndexers().map((indexer) => [indexer.id, indexer]));
    const onWire = this.store.state.releases.filter((release) => indexerMap.has(release.indexerId));
    const active = onWire.filter((release) => isReleaseGroupAllowed(release.title, settings.releaseGroupMode, settings.releaseGroups));
    const entries: GroupEntry[] = [];
    for (const release of active) {
      const indexer = indexerMap.get(release.indexerId);
      if (!indexer) continue;
      entries.push({
        ref: `feed:${release.id}`,
        indexerId: indexer.id,
        indexerName: indexer.name,
        indexerKind: indexer.kind,
        title: release.title,
        publishedAt: release.publishedAt,
        firstSeenAt: release.firstSeenAt,
        categoryIds: release.categoryIds,
        categoryLabel: release.categoryLabel,
        sizeBytes: release.sizeBytes,
        seeders: release.seeders,
        leechers: release.leechers,
      });
    }
    const items = groupEntries(entries, this.store.state.lastRefreshStartedAt, nowIso, this.store.state.sends);
    return {
      items,
      total: items.length,
      totalReleases: active.length,
      hiddenByGroup: onWire.length - active.length,
      newCount: items.filter((item) => item.isNew).length,
      generatedAt: nowIso,
    };
  }

  pruneSearchSessions(): void {
    const now = this.now();
    for (const [id, session] of this.searches) {
      if (session.expiresAt <= now) this.searches.delete(id);
    }
    while (this.searches.size > MAX_SEARCH_SESSIONS) {
      const oldest = this.searches.keys().next().value;
      if (oldest === undefined) break;
      this.searches.delete(oldest);
    }
  }

  async search(input: SearchInput): Promise<SearchResponse> {
    const query = input.query.trim();
    if (!query) throw badRequest('Enter a search term.');
    const started = this.now();
    const allIndexers = this.enabledIndexers();
    const selected = input.indexerIds?.length ? allIndexers.filter((indexer) => input.indexerIds?.includes(indexer.id)) : allIndexers;
    const indexers = input.indexerIds?.length ? selected : allIndexers;
    const options: SearchOptions = { q: query, limit: Math.min(Math.max(input.limit ?? 50, 1), 100), category: input.category };
    const sessionId = randomUUID();
    const refs: SearchSession['refs'] = new Map();
    let counter = 0;
    const entries: GroupEntry[] = [];
    const errors: SearchErrorDto[] = [];
    const secrets = this.store.allSecrets();
    const settings = this.store.config.settings;
    let hiddenByGroup = 0;

    const results = await Promise.all(
      indexers.map(async (indexer) => {
        try {
          const result = await this.torznab.search(indexer, options);
          return { indexer, releases: result.releases, error: null as string | null };
        } catch (error) {
          return { indexer, releases: [] as ParsedRelease[], error: redactSecrets(asErrorMessage(error), secrets) };
        }
      }),
    );

    for (const result of results) {
      if (result.error) {
        errors.push({ indexerId: result.indexer.id, indexerName: result.indexer.name, message: result.error });
        continue;
      }
      for (const release of result.releases) {
        if (!isReleaseGroupAllowed(release.title, settings.releaseGroupMode, settings.releaseGroups)) {
          hiddenByGroup += 1;
          continue;
        }
        const ref = `search:${sessionId}:${counter}`;
        counter += 1;
        refs.set(ref, { release, indexerId: result.indexer.id });
        entries.push({
          ref,
          indexerId: result.indexer.id,
          indexerName: result.indexer.name,
          indexerKind: result.indexer.kind,
          title: release.title,
          publishedAt: release.publishedAt,
          firstSeenAt: null,
          categoryIds: release.categoryIds,
          categoryLabel: release.categoryLabel,
          sizeBytes: release.sizeBytes,
          seeders: release.seeders,
          leechers: release.leechers,
        });
      }
    }

    if (refs.size > 0) {
      this.searches.set(sessionId, { expiresAt: this.now() + SEARCH_TTL_MS, refs });
      this.pruneSearchSessions();
    }

    const items = groupEntries(entries, null, new Date(this.now()).toISOString(), this.store.state.sends);
    return {
      query,
      items,
      errors,
      hiddenByGroup,
      tookMs: Math.max(0, this.now() - started),
    };
  }

  resolveRef(ref: string): ResolvedRelease {
    const value = ref.trim();
    if (!value) throw badRequest('A release reference is required.');
    const feedMatch = /^feed:([a-f0-9]{1,64})$/.exec(value);
    if (feedMatch) {
      const id = feedMatch[1] as string;
      const release = this.store.state.releases.find((item) => item.id === id);
      if (!release) throw gone('This release is no longer in the feed. Refresh the feed and try again.');
      const indexer = this.store.config.indexers.find((item) => item.id === release.indexerId);
      if (!indexer) throw gone('The indexer for this release was removed.');
      if (!indexer.enabled) throw conflict(`${indexer.name} is disabled. Enable it and refresh the feed.`);
      return {
        release: {
          title: release.title,
          downloadUrl: release.downloadUrl,
          guid: release.guid,
          id: release.id,
          categoryIds: release.categoryIds,
          categoryLabel: release.categoryLabel,
        },
        indexer,
      };
    }
    const searchMatch = /^search:([a-f0-9-]{8,64}):(\d+)$/.exec(value);
    if (searchMatch) {
      const sessionId = searchMatch[1] as string;
      const session = this.searches.get(sessionId);
      if (!session) throw gone('Search results have expired. Run the search again.');
      if (session.expiresAt <= this.now()) {
        this.searches.delete(sessionId);
        throw gone('Search results have expired. Run the search again.');
      }
      const item = session.refs.get(value);
      if (!item) throw gone('That search result is no longer available. Run the search again.');
      const indexer = this.store.config.indexers.find((entry) => entry.id === item.indexerId);
      if (!indexer) throw gone('The indexer for this result was removed.');
      if (!indexer.enabled) throw conflict(`${indexer.name} is disabled. Enable it and search again.`);
      return { release: item.release, indexer };
    }
    throw badRequest('Invalid release reference. Load the feed or run the search again.');
  }
}

export function storedReleaseFromParsed(indexerId: string, parsed: ParsedRelease, nowIso: string): StoredRelease {
  return {
    id: makeReleaseId(indexerId, parsed.guid),
    indexerId,
    guid: parsed.guid,
    title: parsed.title,
    downloadUrl: parsed.downloadUrl,
    publishedAt: parsed.publishedAt,
    firstSeenAt: nowIso,
    lastSeenAt: nowIso,
    categoryIds: parsed.categoryIds,
    categoryLabel: parsed.categoryLabel,
    sizeBytes: parsed.sizeBytes,
    seeders: parsed.seeders,
    leechers: parsed.leechers,
    files: parsed.files,
    detailsUrl: parsed.detailsUrl,
  };
}
