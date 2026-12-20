import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronRight, Inbox, LoaderCircle, RefreshCw, XCircle } from 'lucide-react';
import type { ActivityResponse, RefreshRunDto, SendRecordDto, StatusResponse } from '../../../shared/types';
import { api, getErrorMessage } from '../api';
import {
  DOWNLOADER_LABEL,
  formatDateTime,
  formatDuration,
  formatIntervalLabel,
  formatNumber,
  pluralize,
  triggerLabel,
} from '../format';

interface ActivityPageProps {
  status: StatusResponse | null;
  feedTick: number;
  goFeed: () => void;
}

function SendCard({ send }: { send: SendRecordDto }) {
  const sent = send.status === 'sent';
  const transferText = send.transfer === 'upload' ? 'torrent uploaded' : send.transfer === 'link' ? 'magnet or link fallback' : null;
  return (
    <article className={`activity-card ${sent ? '' : 'is-failed'}`}>
      <span className={`activity-icon ${sent ? 'is-ok' : 'is-bad'}`} aria-hidden="true">
        {sent ? <CheckCircle2 size={20} /> : <XCircle size={20} />}
      </span>
      <div className="activity-main">
        <div className="activity-title-row">
          <h3>{send.title}</h3>
          <span className={`status-pill ${sent ? 'is-sent' : 'is-failed'}`}>{sent ? 'Sent' : 'Failed'}</span>
        </div>
        <p className="activity-meta">
          To <strong>{send.downloaderName}</strong> ({DOWNLOADER_LABEL[send.downloaderType]}) via {send.indexerName} · {formatDateTime(send.createdAt)} ·{' '}
          {formatDuration(send.durationMs)}
          {send.category ? ` · category ${send.category}` : ''}
          {transferText ? ` · ${transferText}` : ''}
        </p>
        {sent && send.remoteId ? (
          <p className="activity-remote">
            Client reference <span className="mono">{send.remoteId}</span>
          </p>
        ) : null}
        {!sent && send.error ? (
          <p className="activity-error" role="note">
            <AlertCircle size={15} aria-hidden="true" />
            <span>{send.error}</span>
          </p>
        ) : null}
      </div>
    </article>
  );
}

function RunCard({ run }: { run: RefreshRunDto }) {
  return (
    <article className="run-card">
      <div className="run-head">
        <div className="run-heading">
          <span className="run-trigger">{triggerLabel(run.trigger)}</span>
          <span className="run-time">{formatDateTime(run.finishedAt)}</span>
        </div>
        <div className="run-stats">
          {run.newCount > 0 ? <span className="run-pill is-new">{`+${formatNumber(run.newCount)} new`}</span> : <span className="run-pill">No new releases</span>}
          <span className="run-duration">{formatDuration(run.durationMs)}</span>
        </div>
      </div>
      {run.results.length === 0 ? (
        <p className="run-empty">No indexers were enabled for this refresh.</p>
      ) : (
        <div className="run-results">
          {run.results.map((result) => (
            <div key={result.indexerId} className={`run-row ${result.ok ? '' : 'is-bad'}`}>
              <span className={`status-dot ${result.ok ? 'ok' : 'bad'}`} aria-hidden="true" />
              <span className="run-row-name">{result.indexerName}</span>
              <span className="run-row-detail">
                {result.ok ? `${pluralize(result.found, 'release')} found · ${result.added} new · ${result.updated} updated` : 'Did not answer'}
              </span>
              <span className="run-row-duration">{formatDuration(result.durationMs)}</span>
              {!result.ok && result.error ? (
                <p className="run-row-error">
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>{result.error}</span>
                </p>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

export function ActivityPage({ status, feedTick, goFeed }: ActivityPageProps) {
  const autoRefreshOn = status?.settings.autoRefresh ?? true;
  const refreshLabel = formatIntervalLabel(status?.settings.refreshIntervalMinutes ?? 5);
  const [activity, setActivity] = useState<ActivityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<'sends' | 'runs'>('sends');
  const seq = useRef(0);
  const previousTick = useRef(feedTick);

  const load = useCallback(async (silent: boolean) => {
    const current = ++seq.current;
    if (!silent) setLoading(true);
    try {
      const data = await api.activity(100);
      if (current !== seq.current) return;
      setActivity(data);
      setError(null);
    } catch (caught) {
      if (current === seq.current) setError(getErrorMessage(caught));
    } finally {
      if (current === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    if (previousTick.current !== feedTick) {
      previousTick.current = feedTick;
      void load(true);
    }
  }, [feedTick, load]);

  const sends = activity?.sends ?? [];
  const runs = activity?.runs ?? [];
  const sentCount = sends.filter((send) => send.status === 'sent').length;
  const failedCount = sends.length - sentCount;

  return (
    <main className="page activity-page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Logbook</p>
          <h1>Activity</h1>
          <p className="lede">Every hand-off to a download client and every refresh of the wire, newest first.</p>
        </div>
        <button type="button" className="btn btn-secondary head-action" onClick={() => void load(false)} disabled={loading}>
          <RefreshCw size={16} className={loading && activity ? 'spin' : ''} />
          Reload log
        </button>
      </header>

      <nav className="tabs" aria-label="Activity sections">
        <button type="button" className={`tab ${section === 'sends' ? 'is-active' : ''}`} aria-current={section === 'sends' ? 'page' : undefined} onClick={() => setSection('sends')}>
          Send history
          <span className="tab-count">{sends.length}</span>
        </button>
        <button type="button" className={`tab ${section === 'runs' ? 'is-active' : ''}`} aria-current={section === 'runs' ? 'page' : undefined} onClick={() => setSection('runs')}>
          Refresh log
          <span className="tab-count">{runs.length}</span>
        </button>
      </nav>

      {error && activity ? (
        <div className="notice warning" role="alert">
          <AlertCircle size={17} aria-hidden="true" />
          <div>
            <p>Could not reload the log. Showing what was loaded before. {error}</p>
          </div>
          <button type="button" className="btn btn-secondary btn-small" onClick={() => void load(true)}>
            Retry
          </button>
        </div>
      ) : null}

      {loading && !activity ? (
        <div className="page-loading" role="status">
          <LoaderCircle size={24} className="spin" />
          <span>Opening the logbook…</span>
        </div>
      ) : error && !activity ? (
        <div className="state-card" role="alert">
          <span className="state-icon is-bad">
            <AlertCircle size={24} />
          </span>
          <h2>Could not load the logbook.</h2>
          <p>{error}</p>
          <button type="button" className="btn btn-primary" onClick={() => void load(false)}>
            <RefreshCw size={16} />
            Try again
          </button>
        </div>
      ) : section === 'sends' ? (
        <section className="tab-panel" aria-label="Send history">
          {sends.length === 0 ? (
            <div className="state-card is-compact">
              <span className="state-icon">
                <Inbox size={24} />
              </span>
              <h2>Nothing has been sent yet.</h2>
              <p>When you send a release to qBittorrent or Transmission, it shows up here with the category, client reference or error.</p>
              <button type="button" className="btn btn-primary" onClick={goFeed}>
                Go to the wire
                <ChevronRight size={16} />
              </button>
            </div>
          ) : (
            <>
              <p className="list-summary">
                {pluralize(sentCount, 'send')} succeeded{failedCount > 0 ? ` · ${pluralize(failedCount, 'send')} failed` : ''}. The newest send is at the top.
              </p>
              <div className="activity-list">
                {sends.map((send) => (
                  <SendCard key={send.id} send={send} />
                ))}
              </div>
            </>
          )}
        </section>
      ) : (
        <section className="tab-panel" aria-label="Refresh log">
          {runs.length === 0 ? (
            <div className="state-card is-compact">
              <span className="state-icon">
                <RefreshCw size={24} />
              </span>
              <h2>No refreshes yet.</h2>
              <p>
                {autoRefreshOn
                  ? `The wire refreshes every ${refreshLabel}. You can also refresh it by hand from the top of any page.`
                  : 'Auto refresh is off. Use Refresh now at the top of any page to fetch a new edition.'}
              </p>
              <button type="button" className="btn btn-primary" onClick={goFeed}>
                Go to the wire
                <ChevronRight size={16} />
              </button>
            </div>
          ) : (
            <>
              <p className="list-summary">
                Every refresh tries each enabled indexer. New releases merge into the wire; failures are listed with the reason. The latest {Math.min(runs.length, 100)} refreshes are kept.
              </p>
              <div className="run-list">
                {runs.map((run) => (
                  <RunCard key={run.id} run={run} />
                ))}
              </div>
            </>
          )}
        </section>
      )}
    </main>
  );
}
