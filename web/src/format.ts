import type { DownloaderType, IndexerKind, RefreshTrigger } from '../../shared/types';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length);
  const value = bytes / 1024 ** exponent;
  const unit = units[exponent - 1] ?? 'B';
  const digits = exponent === 1 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${unit}`;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-GB').format(value);
}

export function formatRelative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const stamp = Date.parse(iso);
  if (!Number.isFinite(stamp)) return '—';
  const diff = now - stamp;
  const abs = Math.abs(diff);
  const future = diff < 0;
  if (abs < 45_000) return future ? 'in a moment' : 'just now';
  if (abs < 3_600_000) {
    const minutes = Math.max(1, Math.round(abs / 60_000));
    return future ? `in ${minutes}m` : `${minutes}m ago`;
  }
  if (abs < 86_400_000) {
    const hours = Math.max(1, Math.round(abs / 3_600_000));
    return future ? `in ${hours}h` : `${hours}h ago`;
  }
  if (abs < 7 * 86_400_000) {
    const days = Math.max(1, Math.round(abs / 86_400_000));
    return future ? `in ${days}d` : `${days}d ago`;
  }
  return formatShortDate(iso);
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const now = new Date();
  const year = date.getFullYear() === now.getFullYear() ? '' : ` ${date.getFullYear()}`;
  return `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]}${year}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]} ${date.getFullYear()}, ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function formatLongDate(date: Date): string {
  return `${WEEKDAYS[date.getDay()]}, ${date.getDate()} ${LONG_MONTHS[date.getMonth()]}`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function formatCountdown(nextIso: string | null, now: number, refreshing = false): string {
  if (refreshing) return 'SYNC';
  if (!nextIso) return '--:--';
  const next = Date.parse(nextIso);
  if (!Number.isFinite(next)) return '--:--';
  const remaining = Math.max(0, next - now);
  const totalSeconds = Math.ceil(remaining / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

export function countdownRemaining(nextIso: string | null, now: number): number {
  if (!nextIso) return 0;
  return Math.max(0, Date.parse(nextIso) - now);
}

export function pluralize(count: number, singular: string, plural?: string): string {
  return `${formatNumber(count)} ${count === 1 ? singular : plural ?? `${singular}s`}`;
}

export function formatIntervalLabel(minutes: number): string {
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

export function categoryClass(bucketId: number): string {
  return `cat-b${bucketId}`;
}

export const INDEXER_KIND_LABEL: Record<IndexerKind, string> = {
  torznab: 'Torznab',
  jackett: 'Jackett',
  prowlarr: 'Prowlarr',
};

export const INDEXER_KIND_MARK: Record<IndexerKind, string> = {
  torznab: 'T',
  jackett: 'J',
  prowlarr: 'P',
};

export const DOWNLOADER_LABEL: Record<DownloaderType, string> = {
  qbittorrent: 'qBittorrent',
  transmission: 'Transmission',
  qui: 'qui',
};

export const DOWNLOADER_MARK: Record<DownloaderType, string> = {
  qbittorrent: 'QBT',
  transmission: 'TR',
  qui: 'QUI',
};

export const TRIGGER_LABEL: Record<RefreshTrigger, string> = {
  manual: 'Manual refresh',
  schedule: 'Scheduled refresh',
  startup: 'Startup refresh',
  config: 'Config refresh',
};

export function triggerLabel(trigger: RefreshTrigger): string {
  return TRIGGER_LABEL[trigger] ?? trigger;
}

export function stripProtocol(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

export function sanitizeErrorMessage(message: string): string {
  return message.replace(/\s+/g, ' ').trim();
}

export function parseCategoryList(value: string): { categories: number[]; error: string | null } {
  const tokens = value
    .split(/[\s,]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) return { categories: [], error: null };
  if (tokens.length > 50) return { categories: [], error: 'Use 50 categories or fewer.' };
  const categories: number[] = [];
  for (const token of tokens) {
    if (!/^\d+$/.test(token)) return { categories: [], error: 'Categories must be Torznab numbers, such as 2000, 5000.' };
    const parsed = Number.parseInt(token, 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 9_999_999) {
      return { categories: [], error: 'Categories must be numbers between 1 and 9999999.' };
    }
    categories.push(parsed);
  }
  return { categories: [...new Set(categories)], error: null };
}
