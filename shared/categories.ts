import type { DownloaderCategoryDefaults } from './types';

export interface CategoryBucket {
  id: number;
  label: string;
}

export const CATEGORY_BUCKETS: CategoryBucket[] = [
  { id: 2000, label: 'Movies' },
  { id: 5000, label: 'TV' },
  { id: 3000, label: 'Audio' },
  { id: 7000, label: 'Books' },
  { id: 4000, label: 'Software' },
  { id: 1000, label: 'Games' },
  { id: 6000, label: 'Adult' },
  { id: 8000, label: 'Other' },
];

const BUCKET_IDS = new Set(CATEGORY_BUCKETS.map((bucket) => bucket.id));

export const CATEGORY_NAMES: Record<number, string> = {
  1000: 'Console',
  1010: 'NDS',
  1020: 'PSP',
  1030: 'Wii',
  1040: 'Xbox',
  1050: 'Xbox 360',
  1060: 'WiiWare',
  1070: 'Xbox One',
  1080: 'PS3',
  1090: 'PS4',
  1110: '3DS',
  1120: 'PS Vita',
  1130: 'Wii U',
  1140: 'Switch',
  1180: 'PS2',
  2000: 'Movies',
  2010: 'Movies · Foreign',
  2020: 'Movies · Other',
  2030: 'Movies · SD',
  2040: 'Movies · HD',
  2045: 'Movies · UHD',
  2050: 'Movies · BluRay',
  2060: 'Movies · 3D',
  2070: 'Movies · DVD',
  2080: 'Movies · WEB-DL',
  2090: 'Movies · x265',
  2100: 'Movies · Remux',
  2110: 'Movies · 4K',
  3000: 'Audio',
  3010: 'Audio · MP3',
  3020: 'Audio · Video',
  3030: 'Audio · Audiobook',
  3040: 'Audio · Lossless',
  3050: 'Audio · Other',
  3060: 'Audio · AAC',
  4000: 'PC',
  4010: 'PC · 0day',
  4020: 'PC · ISO',
  4030: 'PC · Mac',
  4040: 'PC · Mobile',
  4050: 'PC · Games',
  4060: 'PC · iOS',
  4070: 'PC · Android',
  5000: 'TV',
  5010: 'TV · WEB-DL',
  5020: 'TV · SD',
  5030: 'TV · HD',
  5040: 'TV · UHD',
  5045: 'TV · BluRay',
  5050: 'TV · SD BluRay',
  5060: 'TV · Sports',
  5070: 'TV · Anime',
  5080: 'TV · Documentary',
  5090: 'TV · Other',
  6000: 'Adult',
  6010: 'Adult · DVD',
  6020: 'Adult · WMV',
  6030: 'Adult · XviD',
  6040: 'Adult · x264',
  6050: 'Adult · UHD',
  6060: 'Adult · Pack',
  6070: 'Adult · Imageset',
  6080: 'Adult · Other',
  7000: 'Books',
  7010: 'Books · EBook',
  7020: 'Books · Comics',
  7030: 'Books · Magazines',
  7040: 'Books · Technical',
  7050: 'Books · Other',
  7060: 'Books · Foreign',
  8000: 'Other',
  8010: 'Other · Misc',
};

export function topLevelCategory(id: number): number {
  if (!Number.isFinite(id)) return 8000;
  const top = Math.floor(id / 1000) * 1000;
  return BUCKET_IDS.has(top) ? top : 8000;
}

export function bucketLabel(bucketId: number): string {
  return CATEGORY_BUCKETS.find((bucket) => bucket.id === bucketId)?.label ?? 'Other';
}

export function categoryName(id: number): string | null {
  return CATEGORY_NAMES[id] ?? null;
}

export function pickPrimaryCategory(
  categoryIds: number[],
  fallbackLabel?: string | null,
): { id: number; name: string; bucketId: number; bucketLabel: string } {
  const ranked = [...categoryIds]
    .filter((id) => Number.isFinite(id))
    .sort((a, b) => {
      const aTop = a % 1000 === 0 ? 1 : 0;
      const bTop = b % 1000 === 0 ? 1 : 0;
      if (aTop !== bTop) return aTop - bTop;
      const aKnown = CATEGORY_NAMES[a] ? 0 : 1;
      const bKnown = CATEGORY_NAMES[b] ? 0 : 1;
      return aKnown - bKnown;
    });
  const primaryId = ranked[0] ?? 8000;
  const bucketId = topLevelCategory(primaryId);
  const fallback = fallbackLabel?.trim();
  const known = CATEGORY_NAMES[primaryId];
  const name = known ?? (primaryId === 8000 || !primaryId ? fallback || 'Other' : `Category ${primaryId}${fallback ? ` · ${fallback}` : ''}`);
  return { id: primaryId, name, bucketId, bucketLabel: bucketLabel(bucketId) };
}

export function normalizeTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export type CategoryDefaultSource = 'indexer' | 'mediaType' | 'client' | 'none';

export interface ResolvedCategoryDefault {
  category: string;
  source: CategoryDefaultSource;
}

/** Choose the default category for a release: indexer rule, then media type rule, then the client default. */
export function resolveDefaultCategory(
  clientDefault: string,
  defaults: DownloaderCategoryDefaults | undefined,
  indexerId: string | undefined,
  bucketId: number | null | undefined,
): ResolvedCategoryDefault {
  const indexerCategory = indexerId ? (defaults?.byIndexer?.[indexerId] ?? '').trim() : '';
  if (indexerCategory) return { category: indexerCategory, source: 'indexer' };
  const mediaCategory = bucketId !== null && bucketId !== undefined ? (defaults?.byMediaType?.[String(bucketId)] ?? '').trim() : '';
  if (mediaCategory) return { category: mediaCategory, source: 'mediaType' };
  const fallback = clientDefault.trim();
  if (fallback) return { category: fallback, source: 'client' };
  return { category: '', source: 'none' };
}
