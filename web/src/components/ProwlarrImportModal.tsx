import { useEffect, useState } from 'react';
import { AlertCircle, LoaderCircle, RefreshCw } from 'lucide-react';
import type { ProwlarrImportResultDto, ProwlarrIndexerDto } from '../../../shared/types';
import { api, getErrorMessage } from '../api';
import { Modal } from './Modal';

interface ProwlarrImportModalProps {
  onClose: () => void;
  onDone: (result: ProwlarrImportResultDto) => void;
}

function unavailableReason(item: ProwlarrIndexerDto): string | null {
  if (item.imported) return 'Already added';
  if (item.protocol !== 'torrent') return 'Usenet indexer — not supported';
  if (!item.enable) return 'Disabled in Prowlarr';
  return null;
}

export function ProwlarrImportModal({ onClose, onDone }: ProwlarrImportModalProps) {
  const [items, setItems] = useState<ProwlarrIndexerDto[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function load(): Promise<void> {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await api.prowlarr.listIndexers();
      setItems(list);
      setSelected(new Set(list.filter((item) => unavailableReason(item) === null).map((item) => item.id)));
    } catch (caught) {
      setLoadError(getErrorMessage(caught));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function toggle(id: number) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setSubmitError(null);
  }

  async function handleImport() {
    if (selected.size === 0) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await api.prowlarr.importIndexers([...selected]);
      setSubmitting(false);
      onDone(result);
    } catch (caught) {
      setSubmitError(getErrorMessage(caught));
      setSubmitting(false);
    }
  }

  const availableCount = items?.filter((item) => unavailableReason(item) === null).length ?? 0;

  return (
    <Modal
      eyebrow="Prowlarr"
      title="Import from Prowlarr"
      description="Choose Torrent indexers that are already set up in Prowlarr. Torrent Wire queries them through Prowlarr’s Torznab proxy."
      size="lg"
      busy={submitting}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={() => void load()} disabled={loading || submitting}>
            <RefreshCw size={15} className={loading ? 'spin' : ''} />
            Reload list
          </button>
          <div className="foot-right">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={submitting}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void handleImport()} disabled={submitting || loading || selected.size === 0}>
              {submitting ? <LoaderCircle size={16} className="spin" /> : null}
              {submitting ? 'Importing…' : `Import ${selected.size || ''} ${selected.size === 1 ? 'indexer' : 'indexers'}`.replace(/\s+/g, ' ').trim()}
            </button>
          </div>
        </>
      }
    >
      {submitError ? (
        <div className="form-error" role="alert">
          <AlertCircle size={17} />
          <span>{submitError}</span>
        </div>
      ) : null}

      {loading && !items ? (
        <div className="modal-loading">
          <LoaderCircle size={22} className="spin" />
          <span>Reading indexers from Prowlarr…</span>
        </div>
      ) : loadError ? (
        <div className="modal-message is-error" role="alert">
          <AlertCircle size={20} />
          <div>
            <strong>Could not load Prowlarr indexers</strong>
            <p>{loadError}</p>
          </div>
        </div>
      ) : items && items.length === 0 ? (
        <div className="modal-message">
          <div>
            <strong>Prowlarr has no indexers yet.</strong>
            <p>Use “Add a new indexer” to create one from Prowlarr’s catalog, or add it in Prowlarr and reload this list.</p>
          </div>
        </div>
      ) : items ? (
        <>
          <p className="list-summary">
            {availableCount > 0 ? `${availableCount} ${availableCount === 1 ? 'indexer is' : 'indexers are'} ready to import.` : 'No new Torrent indexers are available to import.'}
            {availableCount > 0 ? ' Untick any you do not want.' : ''}
          </p>
          <div className="import-list">
            {items.map((item) => {
              const reason = unavailableReason(item);
              const disabled = reason !== null || submitting;
              const checked = selected.has(item.id);
              return (
                <label key={item.id} className={`import-row ${disabled ? 'is-disabled' : ''} ${checked ? 'is-checked' : ''}`}>
                  <input type="checkbox" checked={checked && !disabled} disabled={disabled} onChange={() => toggle(item.id)} />
                  <span className="import-main">
                    <span className="import-name">
                      {item.name}
                      <span className={`protocol-pill ${item.protocol === 'torrent' ? 'is-torrent' : ''}`}>{item.protocol === 'torrent' ? 'Torrent' : item.protocol || 'Other'}</span>
                    </span>
                    <span className="import-url">{item.indexerUrls[0] ? item.indexerUrls[0] : `Prowlarr indexer #${item.id}`}</span>
                  </span>
                  <span className={`import-status ${reason ? '' : 'is-ready'}`}>{reason ?? 'Ready to import'}</span>
                </label>
              );
            })}
          </div>
        </>
      ) : null}
    </Modal>
  );
}
