import { randomUUID } from 'node:crypto';
import { DEFAULT_REFRESH_INTERVAL_MINUTES } from '../shared/settings';
import type { RefreshRun, RefreshTrigger } from './store';
import type { DataStore } from './store';

type RefreshFn = (trigger: RefreshTrigger, startedAtMs: number) => Promise<RefreshRun>;

/**
 * Runs the feed refresh on the schedule stored in settings (5 minutes by default).
 * Only one refresh runs at a time, and the next run starts one interval after the last one finishes.
 * A fixed interval can be passed for tests; otherwise settings control both the interval and auto refresh.
 */
export class FeedScheduler {
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<RefreshRun> | null = null;
  private stopped = true;
  private readonly fixedIntervalMs?: number;

  constructor(
    private readonly store: DataStore,
    private readonly refreshFn: RefreshFn,
    intervalMs?: number,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.fixedIntervalMs = intervalMs;
  }

  get isRefreshing(): boolean {
    return this.current !== null;
  }

  private get autoRefreshEnabled(): boolean {
    return this.store.config.settings.autoRefresh !== false;
  }

  private get intervalMs(): number {
    if (this.fixedIntervalMs !== undefined) return this.fixedIntervalMs;
    const minutes = this.store.config.settings.refreshIntervalMinutes;
    const safeMinutes = Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_REFRESH_INTERVAL_MINUTES;
    return safeMinutes * 60_000;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    if (!this.autoRefreshEnabled) {
      this.store.state.nextRefreshAt = null;
      void this.store.saveState().catch(() => undefined);
      return;
    }
    const hasEnabled = this.store.config.indexers.some((indexer) => indexer.enabled);
    const nextMs = this.store.state.nextRefreshAt ? Date.parse(this.store.state.nextRefreshAt) : Number.NaN;
    if (!hasEnabled) {
      this.armNextCycle();
      return;
    }
    if (Number.isFinite(nextMs) && nextMs > this.now() && this.store.state.lastRefreshAt && nextMs - this.now() <= this.intervalMs + 1000) {
      this.arm(nextMs - this.now());
      return;
    }
    void this.trigger('startup').catch(() => undefined);
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
  }

  /**
   * Apply settings changes while running. Turning auto refresh off clears the timer.
   * Changing the interval recomputes the next run from the last finished refresh.
   */
  applySettings(): void {
    if (this.stopped) return;
    this.clearTimer();
    if (!this.autoRefreshEnabled) {
      this.store.state.nextRefreshAt = null;
      void this.store.saveState().catch(() => undefined);
      return;
    }
    if (this.current) return;
    const hasEnabled = this.store.config.indexers.some((indexer) => indexer.enabled);
    if (!hasEnabled) {
      this.armNextCycle();
      return;
    }
    const lastMs = this.store.state.lastRefreshAt ? Date.parse(this.store.state.lastRefreshAt) : Number.NaN;
    if (Number.isFinite(lastMs)) {
      const nextMs = lastMs + this.intervalMs;
      if (nextMs <= this.now()) {
        void this.trigger('schedule').catch(() => undefined);
        return;
      }
      this.store.state.nextRefreshAt = new Date(nextMs).toISOString();
      void this.store.saveState().catch(() => undefined);
      this.arm(nextMs - this.now());
      return;
    }
    this.armNextCycle();
  }

  /** Request a refresh now. If one is already running, the same promise is returned. */
  trigger(trigger: RefreshTrigger): Promise<RefreshRun> {
    if (this.current) return this.current;
    this.clearTimer();
    const startedAtMs = this.now();
    this.store.state.refreshing = true;
    this.store.state.lastRefreshStartedAt = new Date(startedAtMs).toISOString();
    this.store.state.nextRefreshAt = null;

    const job = (async (): Promise<RefreshRun> => {
      let run: RefreshRun;
      try {
        await this.store.saveState();
        run = await this.refreshFn(trigger, startedAtMs);
      } catch {
        // The refresh service catches per-indexer errors. This guards against storage failures.
        const finishedMs = this.now();
        run = {
          id: randomUUID(),
          trigger,
          startedAt: new Date(startedAtMs).toISOString(),
          finishedAt: new Date(finishedMs).toISOString(),
          durationMs: Math.max(0, finishedMs - startedAtMs),
          newCount: 0,
          results: [],
        };
        this.store.state.runs.unshift(run);
        if (this.store.state.runs.length > 40) this.store.state.runs.length = 40;
        this.store.state.lastRefreshAt = run.finishedAt;
      }
      this.store.state.refreshing = false;
      if (this.autoRefreshEnabled) {
        const nextMs = this.now() + this.intervalMs;
        this.store.state.nextRefreshAt = new Date(nextMs).toISOString();
        await this.store.saveState().catch(() => undefined);
        this.arm(Math.max(0, nextMs - this.now()));
      } else {
        this.store.state.nextRefreshAt = null;
        await this.store.saveState().catch(() => undefined);
        this.clearTimer();
      }
      return run;
    })();

    this.current = job;
    const clear = (): void => {
      if (this.current === job) this.current = null;
    };
    job.then(clear, clear);
    return job;
  }

  private armNextCycle(): void {
    if (!this.autoRefreshEnabled) {
      this.store.state.nextRefreshAt = null;
      void this.store.saveState().catch(() => undefined);
      return;
    }
    const nextMs = this.now() + this.intervalMs;
    this.store.state.nextRefreshAt = new Date(nextMs).toISOString();
    void this.store.saveState().catch(() => undefined);
    this.arm(this.intervalMs);
  }

  private arm(delayMs: number): void {
    if (this.stopped) return;
    if (!this.autoRefreshEnabled) return;
    this.clearTimer();
    const delay = Math.min(Math.max(0, delayMs), this.intervalMs);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.trigger('schedule').catch(() => undefined);
    }, delay);
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
