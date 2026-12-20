import { useEffect, useState } from 'react';
import { AlertTriangle, Download, Layers, LoaderCircle, Send, Tag, X } from 'lucide-react';
import { resolveDefaultCategory } from '../../../shared/categories';
import {
  TRANSMISSION_LABELS_RPC_VERSION,
  type DownloaderCategoryInfoDto,
  type DownloaderDto,
  type FeedItemDto,
} from '../../../shared/types';
import { getErrorMessage } from '../api';
import {
  categoryClass,
  DOWNLOADER_LABEL,
  DOWNLOADER_MARK,
  formatBytes,
  formatNumber,
  formatRelative,
  INDEXER_KIND_MARK,
} from '../format';

interface ReleaseCardProps {
  item: FeedItemDto;
  downloaders: DownloaderDto[];
  onSend: (
    ref: string,
    downloaderId: string,
    category?: string,
    options?: { allowDuplicate?: boolean },
  ) => Promise<boolean>;
  loadCategories: (downloaderId: string) => Promise<DownloaderCategoryInfoDto>;
  goToDelivery: () => void;
}

const CUSTOM_CATEGORY = '__custom__';

function uniqueCategories(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const name = raw.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(name);
  }
  return result;
}

export function ReleaseCard({ item, downloaders, onSend, loadCategories, goToDelivery }: ReleaseCardProps) {
  const [open, setOpen] = useState(false);
  const [selectedRef, setSelectedRef] = useState(item.sources[0]?.ref ?? '');
  const [selectedDownloaderId, setSelectedDownloaderId] = useState(() => downloaders[0]?.id ?? '');
  const [category, setCategory] = useState('');
  const [customCategory, setCustomCategory] = useState('');
  const [categoryInfo, setCategoryInfo] = useState<DownloaderCategoryInfoDto | null>(null);
  const [categoryLoading, setCategoryLoading] = useState(false);
  const [categoryError, setCategoryError] = useState<string | null>(null);
  const [allowResend, setAllowResend] = useState(false);
  const [sending, setSending] = useState(false);
  const chosenSource = item.sources.find((source) => source.ref === selectedRef) ?? item.sources[0];
  const chosenDownloader = downloaders.find((downloader) => downloader.id === selectedDownloaderId) ?? downloaders[0];
  const activeDownloaderId = chosenDownloader?.id ?? '';
  const sentTo = item.sentTo ?? [];
  const previousSend = chosenDownloader ? sentTo.find((target) => target.downloaderId === chosenDownloader.id) : undefined;
  const trayId = `send-tray-${item.id}`;
  const selectId = `send-category-${item.id}`;
  const busy = sending;
  const shownSources = item.sources.slice(0, 3);
  const hiddenSources = item.sources.length - shownSources.length;

  useEffect(() => {
    if (downloaders.length === 0) {
      if (selectedDownloaderId) setSelectedDownloaderId('');
      return;
    }
    if (!downloaders.some((downloader) => downloader.id === selectedDownloaderId)) {
      setSelectedDownloaderId(downloaders[0]!.id);
      setCategory('');
      setCustomCategory('');
    }
  }, [downloaders, selectedDownloaderId]);

  useEffect(() => {
    if (!open || !activeDownloaderId) {
      setCategoryInfo(null);
      setCategoryError(null);
      setCategoryLoading(false);
      return;
    }
    let alive = true;
    setCategoryLoading(true);
    setCategoryError(null);
    loadCategories(activeDownloaderId)
      .then((info) => {
        if (alive) setCategoryInfo(info);
      })
      .catch((caught) => {
        if (!alive) return;
        setCategoryInfo(null);
        setCategoryError(getErrorMessage(caught));
      })
      .finally(() => {
        if (alive) setCategoryLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, activeDownloaderId, loadCategories]);

  function toggleTray() {
    if (!open) {
      setCategory('');
      setCustomCategory('');
      setAllowResend(false);
    }
    setOpen((value) => !value);
  }

  function chooseDownloader(downloaderId: string) {
    if (busy || downloaderId === activeDownloaderId) return;
    setSelectedDownloaderId(downloaderId);
    setCategory('');
    setCustomCategory('');
    setCategoryInfo(null);
    setCategoryError(null);
    setAllowResend(false);
  }

  function chooseCategory(value: string) {
    setCategory(value);
    if (value !== CUSTOM_CATEGORY) setCustomCategory('');
  }

  async function handleSend() {
    if (!chosenSource || !chosenDownloader || busy) return;
    if (previousSend && !allowResend) return;
    setSending(true);
    const override = category === CUSTOM_CATEGORY ? customCategory.trim() : category.trim();
    const ok = await onSend(chosenSource.ref, chosenDownloader.id, override || undefined, {
      allowDuplicate: Boolean(previousSend),
    });
    setSending(false);
    if (ok) {
      setOpen(false);
      setCategory('');
      setCustomCategory('');
      setAllowResend(false);
    }
  }

  const resolvedDefault = chosenDownloader
    ? resolveDefaultCategory(chosenDownloader.category, chosenDownloader.categoryDefaults, chosenSource?.indexerId, item.bucketId)
    : { category: '', source: 'none' as const };
  const recentOptions: string[] = [];
  const clientOptions: string[] = [];
  if (chosenDownloader) {
    const seen = new Set<string>();
    const defaultKey = resolvedDefault.category.trim().toLowerCase();
    if (defaultKey) seen.add(defaultKey);
    const addOptions = (values: string[], target: string[]) => {
      for (const name of uniqueCategories(values)) {
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        target.push(name);
      }
    };
    addOptions(categoryInfo?.recent ?? [], recentOptions);
    addOptions(categoryInfo?.categories ?? [], clientOptions);
  }
  const labelWarning = chosenDownloader?.type === 'transmission' && categoryInfo?.labelsSupported === false;
  const categoryWord = chosenDownloader?.type === 'transmission' ? 'label' : 'category';
  const defaultLabel = !chosenDownloader
    ? 'Client default'
    : !resolvedDefault.category
      ? 'No default category'
      : resolvedDefault.source === 'client'
        ? `Client default (${resolvedDefault.category})`
        : `Default: ${resolvedDefault.category}`;
  const defaultNote =
    chosenDownloader && resolvedDefault.category && category === ''
      ? resolvedDefault.source === 'indexer'
        ? `Using the indexer default for ${chosenSource?.indexerName ?? 'this indexer'}.`
        : resolvedDefault.source === 'mediaType'
          ? `Using the ${item.bucketLabel} media type default.`
          : 'Using the client default.'
      : null;
  const labelWarningText =
    categoryInfo?.rpcVersion === null || categoryInfo?.rpcVersion === undefined
      ? `Torrent Wire could not read the RPC version of this Transmission server. Labels need RPC version ${TRANSMISSION_LABELS_RPC_VERSION} (Transmission 4) or newer. The torrent will be sent without a label.`
      : `This Transmission server uses RPC version ${categoryInfo.rpcVersion}. Labels need RPC version ${TRANSMISSION_LABELS_RPC_VERSION} (Transmission 4) or newer. The torrent will be sent without a label.`;

  const metaBits: string[] = [formatRelative(item.publishedAt)];
  if (item.sizeBytes !== null) metaBits.push(formatBytes(item.sizeBytes));
  if (item.seeders !== null) metaBits.push(`${formatNumber(item.seeders)} seeders`);
  if (item.leechers !== null) metaBits.push(`${formatNumber(item.leechers)} leechers`);

  return (
    <article className={`release ${open ? 'is-open' : ''} ${item.isNew ? 'is-new' : ''}`} data-bucket={item.bucketId}>
      <div className="release-rail" aria-hidden="true" />
      <div className="release-body">
        <div className="release-meta">
          <span className={`category-tag ${categoryClass(item.bucketId)}`}>{item.categoryLabel}</span>
          {sentTo.length > 0 ? (
            <span
              className="sent-tag"
              title={sentTo
                .map((target) => `Sent to ${target.downloaderName}${target.category ? ` (${target.category})` : ''} ${formatRelative(target.sentAt)}`)
                .join('\n')}
            >
              Sent to {sentTo.map((target) => target.downloaderName).join(', ')}
            </span>
          ) : null}
          {item.isNew ? <span className="new-tag">New</span> : null}
          {item.releaseGroup ? (
            <span className="group-tag" title={`Release group ${item.releaseGroup}`}>
              Group <strong>{item.releaseGroup}</strong>
            </span>
          ) : null}
          <span className="release-meta-text">{metaBits.join(' · ')}</span>
        </div>
        <h3 className="release-title">{item.title}</h3>
        <div className="release-sources">
          {item.sourceCount > 1 ? (
            <span className="source-count">
              <Layers size={13} aria-hidden="true" />
              {item.sourceCount} sources
            </span>
          ) : null}
          <span className="source-chips">
            {shownSources.map((source) => (
              <span key={source.ref} className={`source-chip kind-${source.indexerKind}`} title={`${source.indexerName} · ${formatBytes(source.sizeBytes)}`}>
                <span className="source-mark" aria-hidden="true">
                  {INDEXER_KIND_MARK[source.indexerKind]}
                </span>
                {source.indexerName}
              </span>
            ))}
            {hiddenSources > 0 ? <span className="source-more">+{hiddenSources}</span> : null}
          </span>
        </div>
      </div>

      <div className="release-action">
        <button type="button" className={`btn-send ${open ? 'is-active' : ''}`} aria-expanded={open} aria-controls={trayId} onClick={toggleTray}>
          {open ? <X size={15} /> : <Send size={15} />}
          {open ? 'Close' : 'Send'}
        </button>
      </div>

      {open ? (
        <div className="send-tray" id={trayId}>
          <div className="tray-head">
            <div>
              <span className="tray-kicker">Quick send</span>
              <p>The server fetches the .torrent with your indexer key, then hands it to the client you choose. If the fetch fails, it sends the download link or magnet.</p>
            </div>
            <button type="button" className="icon-btn tray-close" aria-label="Close send options" onClick={toggleTray} disabled={busy}>
              <X size={17} />
            </button>
          </div>

          {item.sources.length > 1 ? (
            <div className="tray-group">
              <span className="tray-label">Source</span>
              <div className="source-options" role="group" aria-label="Choose a source indexer">
                {item.sources.map((source) => {
                  const active = chosenSource?.ref === source.ref;
                  return (
                    <button
                      key={source.ref}
                      type="button"
                      className={`source-option ${active ? 'is-selected' : ''}`}
                      aria-pressed={active}
                      disabled={busy}
                      onClick={() => setSelectedRef(source.ref)}
                    >
                      <span className="source-mark" aria-hidden="true">
                        {INDEXER_KIND_MARK[source.indexerKind]}
                      </span>
                      <span className="source-option-name">{source.indexerName}</span>
                      <span className="source-option-size">{formatBytes(source.sizeBytes)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="tray-group">
            <span className="tray-label">Send to</span>
            {downloaders.length === 0 ? (
              <div className="tray-empty">
                <p>No download client is ready yet. Add qBittorrent, Transmission, or qui to send releases.</p>
                <button type="button" className="btn btn-secondary btn-small" onClick={goToDelivery}>
                  <Download size={15} />
                  Set up delivery
                </button>
              </div>
            ) : (
              <>
                <div className="delivery-options" role="group" aria-label="Choose a download client">
                  {downloaders.map((downloader) => {
                    const active = chosenDownloader?.id === downloader.id;
                    const word = downloader.type === 'transmission' ? 'label' : 'category';
                    const sentTarget = sentTo.find((target) => target.downloaderId === downloader.id);
                    const optionDefault = resolveDefaultCategory(
                      downloader.category,
                      downloader.categoryDefaults,
                      chosenSource?.indexerId,
                      item.bucketId,
                    );
                    return (
                      <button
                        key={downloader.id}
                        type="button"
                        className={`delivery-option ${active ? 'is-selected' : ''}`}
                        aria-pressed={active}
                        disabled={busy}
                        onClick={() => chooseDownloader(downloader.id)}
                      >
                        <span className={`client-mark client-${downloader.type}`} aria-hidden="true">
                          {DOWNLOADER_MARK[downloader.type]}
                        </span>
                        <span className="delivery-option-text">
                          <strong>{downloader.name}</strong>
                          <small>
                            {DOWNLOADER_LABEL[downloader.type]}
                            {optionDefault.category ? ` · default ${word} ${optionDefault.category}` : ` · no default ${word}`}
                          </small>
                          {sentTarget ? <small className="sent-note">Already sent {formatRelative(sentTarget.sentAt)}</small> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {chosenDownloader ? (
                  <>
                    <div className="field tray-category">
                      <label className="tray-label" htmlFor={selectId}>
                        Category
                      </label>
                      <div className="tray-category-row">
                        <span className="tray-category-icon" aria-hidden="true">
                          <Tag size={15} />
                        </span>
                        <select
                          id={selectId}
                          className="input select-input"
                          value={category}
                          onChange={(event) => chooseCategory(event.target.value)}
                          disabled={busy || categoryLoading}
                        >
                          <option value="">{defaultLabel}</option>
                          {recentOptions.length > 0 ? (
                            <optgroup label="Recent">
                              {recentOptions.map((name) => (
                                <option key={`recent:${name}`} value={name}>
                                  {name}
                                </option>
                              ))}
                            </optgroup>
                          ) : null}
                          {clientOptions.length > 0 ? (
                            <optgroup label="Client categories">
                              {clientOptions.map((name) => (
                                <option key={`client:${name}`} value={name}>
                                  {name}
                                </option>
                              ))}
                            </optgroup>
                          ) : null}
                          <option value={CUSTOM_CATEGORY}>Custom category…</option>
                        </select>
                      </div>
                      {defaultNote ? <span className="tray-default-note">{defaultNote}</span> : null}
                      {category === CUSTOM_CATEGORY ? (
                        <input
                          className="input tray-custom-input"
                          aria-label="Custom category"
                          value={customCategory}
                          onChange={(event) => setCustomCategory(event.target.value)}
                          placeholder={`Type a ${categoryWord} name`}
                          maxLength={80}
                          spellCheck={false}
                          disabled={busy}
                        />
                      ) : null}
                      {categoryLoading ? (
                        <span className="tray-category-status" role="status">
                          <LoaderCircle size={13} className="spin" aria-hidden="true" />
                          Reading categories…
                        </span>
                      ) : null}
                      {categoryError ? (
                        <p className="field-warning" role="status">
                          <AlertTriangle size={14} aria-hidden="true" />
                          <span>Could not read categories from {chosenDownloader.name}: {categoryError} You can still use the client default or type one.</span>
                        </p>
                      ) : null}
                      {labelWarning ? (
                        <p className="field-warning" role="status">
                          <AlertTriangle size={14} aria-hidden="true" />
                          <span>{labelWarningText}</span>
                        </p>
                      ) : null}
                      <span className="field-help">
                        {chosenDownloader.type === 'qbittorrent'
                          ? 'Categories come from this qBittorrent client, plus the ones you used recently. Leave it on the default to use the indexer or media type rule, then the client default.'
                          : chosenDownloader.type === 'qui'
                            ? 'Categories come from this instance through qui, plus the ones you used recently. Leave it on the default to use the indexer or media type rule, then the client default.'
                            : 'Recent labels for this Transmission client appear here. Leave it on the default to use the indexer or media type rule, then the client default.'}
                      </span>
                    </div>

                    {previousSend ? (
                      <>
                        <p className="field-warning" role="status">
                          <AlertTriangle size={14} aria-hidden="true" />
                          <span>
                            This release was already sent to {chosenDownloader.name} {formatRelative(previousSend.sentAt)}
                            {previousSend.category ? ` in “${previousSend.category}”` : ''}. A second send creates another copy in the client.
                          </span>
                        </p>
                        <label className="tray-resend-check" htmlFor={`resend-${item.id}`}>
                          <input
                            id={`resend-${item.id}`}
                            type="checkbox"
                            checked={allowResend}
                            onChange={(event) => setAllowResend(event.target.checked)}
                            disabled={busy}
                          />
                          <span>Send a second copy to {chosenDownloader.name}</span>
                        </label>
                      </>
                    ) : null}

                    <div className="tray-send-row">
                      <button
                        type="button"
                        className="btn btn-primary tray-send-btn"
                        disabled={busy || !chosenSource || Boolean(previousSend && !allowResend)}
                        onClick={() => void handleSend()}
                      >
                        {busy ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
                        {busy
                          ? `Sending to ${chosenDownloader.name}…`
                          : previousSend
                            ? allowResend
                              ? `Send again to ${chosenDownloader.name}`
                              : `Already sent to ${chosenDownloader.name}`
                            : `Send to ${chosenDownloader.name}`}
                      </button>
                    </div>
                  </>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}
    </article>
  );
}
