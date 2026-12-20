import type { SettingsDto } from './types';

export const DEFAULT_REFRESH_INTERVAL_MINUTES = 5;
export const MIN_REFRESH_INTERVAL_MINUTES = 1;
export const MAX_REFRESH_INTERVAL_MINUTES = 1440;
export const REFRESH_INTERVAL_CHOICES = [1, 5, 10, 15, 30, 60] as const;
export const MAX_RELEASE_GROUPS = 50;
export const MAX_RELEASE_GROUP_LENGTH = 40;

export const DEFAULT_SETTINGS: Readonly<SettingsDto> = Object.freeze({
  autoRefresh: true,
  refreshIntervalMinutes: DEFAULT_REFRESH_INTERVAL_MINUTES,
  releaseGroupMode: 'all',
  releaseGroups: [],
});

export function defaultSettings(): SettingsDto {
  return { ...DEFAULT_SETTINGS, releaseGroups: [] };
}

/** Strip leading dashes and surrounding spaces from a release group name. */
export function normalizeReleaseGroup(raw: string): string {
  return raw.trim().replace(/^[-–—]+/, '').trim();
}

export function isValidReleaseGroup(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._]{0,39}$/.test(value);
}

/** Clean a list of group names: strip dashes, drop blanks, and remove case-insensitive duplicates. */
export function normalizeReleaseGroups(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const groups: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const group = normalizeReleaseGroup(raw);
    if (!group || !isValidReleaseGroup(group)) continue;
    const key = group.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    groups.push(group);
    if (groups.length >= MAX_RELEASE_GROUPS) break;
  }
  return groups;
}

export function isValidRefreshIntervalMinutes(value: number): boolean {
  return Number.isInteger(value) && value >= MIN_REFRESH_INTERVAL_MINUTES && value <= MAX_REFRESH_INTERVAL_MINUTES;
}
