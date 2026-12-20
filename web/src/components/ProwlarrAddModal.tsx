import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, ArrowLeft, ChevronDown, LoaderCircle, Search, TriangleAlert } from 'lucide-react';
import type { ProwlarrAddResultDto, ProwlarrCatalogDetailDto, ProwlarrCatalogSummaryDto, ProwlarrFieldDto } from '../../../shared/types';
import { api, getErrorMessage } from '../api';
import { Modal } from './Modal';
import { Switch } from './Switch';

interface ProwlarrAddModalProps {
  onClose: () => void;
  onDone: (result: ProwlarrAddResultDto, entryName: string) => void;
}

function asBool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}

function asText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }
  return String(value);
}

function isSecretField(field: ProwlarrFieldDto): boolean {
  const privacy = field.privacy.toLowerCase();
  const type = field.type.toLowerCase();
  return type === 'password' || privacy.includes('key') || privacy.includes('password') || privacy.includes('secret');
}

function catalogMonogram(name: string): string {
  const words = name.replace(/[^a-zA-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'IX';
  if (words.length === 1) return (words[0] as string).slice(0, 2).toUpperCase();
  return `${(words[0] as string)[0] ?? ''}${(words[1] as string)[0] ?? ''}`.toUpperCase();
}

export function ProwlarrAddModal({ onClose, onDone }: ProwlarrAddModalProps) {
  const [step, setStep] = useState<'choose' | 'configure'>('choose');
  const [catalog, setCatalog] = useState<ProwlarrCatalogSummaryDto[] | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<ProwlarrCatalogSummaryDto | null>(null);
  const [detail, setDetail] = useState<ProwlarrCatalogDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [name, setName] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [addToMyIndexers, setAddToMyIndexers] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const detailSeq = useRef(0);

  async function loadCatalog(): Promise<void> {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const list = await api.prowlarr.catalog();
      setCatalog(list);
    } catch (caught) {
      setCatalogError(getErrorMessage(caught));
    } finally {
      setCatalogLoading(false);
    }
  }

  useEffect(() => {
    void loadCatalog();
    return () => {
      detailSeq.current += 1;
    };
  }, []);

  const filteredCatalog = useMemo(() => {
    if (!catalog) return [];
    const needle = filter.trim().toLowerCase();
    if (!needle) return catalog;
    return catalog.filter((entry) =>
      [entry.name, entry.description, entry.implementation, entry.language, ...entry.indexerUrls].join(' ').toLowerCase().includes(needle),
    );
  }, [catalog, filter]);

  async function choose(entry: ProwlarrCatalogSummaryDto) {
    detailSeq.current += 1;
    const seq = detailSeq.current;
    setSelected(entry);
    setStep('configure');
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    setValues({});
    setName(entry.name);
    setSubmitError(null);
    setShowAdvanced(false);
    try {
      const loaded = await api.prowlarr.catalogDetail(entry.id);
      if (seq !== detailSeq.current) return;
      setDetail(loaded);
      const initial: Record<string, unknown> = {};
      for (const field of loaded.fields) {
        initial[field.name] = field.value ?? '';
      }
      setValues(initial);
      const basic = loaded.fields.filter((field) => !field.advanced);
      setShowAdvanced(basic.length === 0 && loaded.fields.some((field) => field.advanced));
      if (!name.trim()) setName(loaded.name);
    } catch (caught) {
      if (seq === detailSeq.current) setDetailError(getErrorMessage(caught));
    } finally {
      if (seq === detailSeq.current) setDetailLoading(false);
    }
  }

  function backToCatalog() {
    if (submitting) return;
    detailSeq.current += 1;
    setStep('choose');
    setSelected(null);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(false);
    setSubmitError(null);
  }

  function updateValue(fieldName: string, next: unknown) {
    setValues((current) => ({ ...current, [fieldName]: next }));
    setSubmitError(null);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!selected || !detail) return;
    if (!name.trim()) {
      setSubmitError('Give this indexer a name.');
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await api.prowlarr.addIndexer({
        catalogId: selected.id,
        name: name.trim(),
        fields: values,
        addToMyIndexers,
      });
      setSubmitting(false);
      onDone(result, selected.name);
    } catch (caught) {
      setSubmitError(getErrorMessage(caught));
      setSubmitting(false);
    }
  }

  const basicFields = detail ? detail.fields.filter((field) => !field.advanced) : [];
  const advancedFields = detail ? detail.fields.filter((field) => field.advanced) : [];
  const visibleFields = showAdvanced ? [...basicFields, ...advancedFields] : basicFields;

  function renderField(field: ProwlarrFieldDto) {
    const id = `prowlarr-field-${field.name}`;
    const value = values[field.name];
    const options = field.selectOptions ?? [];
    const helpText = field.helpText;
    const warningText = field.helpTextWarning;
    const type = field.type.toLowerCase();

    if (type === 'checkbox') {
      return (
        <div className="check-field" key={field.name}>
          <input
            id={id}
            type="checkbox"
            checked={asBool(value)}
            onChange={(event) => updateValue(field.name, event.target.checked)}
            disabled={submitting}
          />
          <div className="check-field-text">
            <label htmlFor={id}>{field.label || field.name}</label>
            {helpText ? <span className="field-help">{helpText}</span> : null}
            {warningText ? (
              <span className="field-warning">
                <TriangleAlert size={13} /> {warningText}
              </span>
            ) : null}
          </div>
        </div>
      );
    }

    let control;
    if (options.length > 0) {
      const currentText = asText(value);
      const hasMatch = options.some((option) => String(option.value) === currentText || option.name === currentText);
      control = (
        <select
          id={id}
          className="input select-input"
          value={hasMatch ? (options.find((option) => String(option.value) === currentText)?.value ?? currentText) : currentText}
          onChange={(event) => {
            const picked = options.find((option) => String(option.value) === event.target.value);
            updateValue(field.name, picked ? picked.value : event.target.value);
          }}
          disabled={submitting}
        >
          {!hasMatch ? <option value={currentText}>{currentText || 'Choose an option'}</option> : null}
          {options.map((option, index) => (
            <option key={`${String(option.value)}-${index}`} value={String(option.value)}>
              {option.name || String(option.value)}
            </option>
          ))}
        </select>
      );
    } else if (type === 'textarea') {
      control = (
        <textarea
          id={id}
          className="input textarea-input"
          rows={3}
          value={asText(value)}
          onChange={(event) => updateValue(field.name, event.target.value)}
          placeholder={field.placeholder || undefined}
          spellCheck={false}
          disabled={submitting}
        />
      );
    } else {
      const placeholder =
        field.placeholder ||
        (field.name.toLowerCase() === 'baseurl' || field.name.toLowerCase() === 'url' ? selected?.indexerUrls[0] ?? '' : '');
      control = (
        <input
          id={id}
          className={`input ${type === 'number' || field.name.toLowerCase() === 'categories' ? 'mono-input' : ''}`}
          type={isSecretField(field) ? 'password' : 'text'}
          inputMode={type === 'number' ? 'numeric' : undefined}
          value={asText(value)}
          onChange={(event) => updateValue(field.name, event.target.value)}
          placeholder={placeholder}
          autoComplete={isSecretField(field) ? 'new-password' : 'off'}
          spellCheck={false}
          disabled={submitting}
        />
      );
    }

    return (
      <label className="field" key={field.name}>
        <span className="field-label">
          {field.label || field.name}
          {field.unit ? <span className="field-unit">{field.unit}</span> : null}
        </span>
        {control}
        {helpText ? <span className="field-help">{helpText}</span> : null}
        {warningText ? (
          <span className="field-warning">
            <TriangleAlert size={13} /> {warningText}
          </span>
        ) : null}
      </label>
    );
  }

  const title = step === 'choose' ? 'Add an indexer from Prowlarr' : 'Configure indexer';
  const description =
    step === 'choose'
      ? 'Browse the Torrent indexers in Prowlarr’s catalog. Prowlarr holds the settings and tests the connection for you.'
      : 'Fill in the settings below. Prowlarr tests the connection before it saves the indexer.';

  const footer =
    step === 'choose' ? (
      <div className="foot-right foot-right-only">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    ) : (
      <>
        <button type="button" className="btn btn-secondary" onClick={backToCatalog} disabled={submitting}>
          <ArrowLeft size={16} />
          Back to catalog
        </button>
        <div className="foot-right">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button type="submit" form="prowlarr-add-form" className="btn btn-primary" disabled={submitting || detailLoading || !detail || !selected}>
            {submitting ? <LoaderCircle size={16} className="spin" /> : null}
            {submitting ? 'Adding and testing…' : 'Add indexer'}
          </button>
        </div>
      </>
    );

  return (
    <Modal eyebrow={step === 'choose' ? 'Prowlarr catalog' : 'Step 2 of 2'} title={title} description={description} size="xl" busy={submitting} onClose={onClose} footer={footer}>
      {step === 'choose' ? (
        <div className="catalog-step">
          <div className="catalog-toolbar">
            <div className="search-field">
              <Search size={17} aria-hidden="true" />
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="Filter by name, description or site…"
                aria-label="Filter Prowlarr catalog"
                autoFocus
              />
            </div>
            <span className="catalog-count">{catalog ? `${filteredCatalog.length} of ${catalog.length}` : ''}</span>
          </div>

          {catalogLoading && !catalog ? (
            <div className="modal-loading">
              <LoaderCircle size={22} className="spin" />
              <span>Loading Prowlarr’s catalog…</span>
            </div>
          ) : catalogError ? (
            <div className="modal-message is-error" role="alert">
              <AlertCircle size={20} />
              <div>
                <strong>Could not load the catalog</strong>
                <p>{catalogError}</p>
                <button type="button" className="btn btn-secondary btn-small" onClick={() => void loadCatalog()}>
                  Try again
                </button>
              </div>
            </div>
          ) : filteredCatalog.length === 0 ? (
            <div className="modal-message">
              <div>
                <strong>No indexers match “{filter}”.</strong>
                <p>Try a shorter name, or clear the filter to see every Torrent indexer in Prowlarr’s catalog.</p>
              </div>
            </div>
          ) : (
            <div className="catalog-grid">
              {filteredCatalog.map((entry) => (
                <button key={entry.id} type="button" className="catalog-card" onClick={() => void choose(entry)}>
                  <span className="catalog-monogram" aria-hidden="true">
                    {catalogMonogram(entry.name)}
                  </span>
                  <span className="catalog-card-body">
                    <span className="catalog-card-top">
                      <strong>{entry.name}</strong>
                      <span className="catalog-impl">{entry.implementation}</span>
                    </span>
                    <span className="catalog-desc">{entry.description || 'No description in Prowlarr.'}</span>
                    <span className="catalog-card-foot">
                      {entry.indexerUrls[0] ? <span>{entry.indexerUrls[0].replace(/^https?:\/\//, '').replace(/\/+$/, '')}</span> : <span>No public URL</span>}
                      <span>{entry.fieldCount} settings</span>
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="configure-step">
          {selected ? (
            <div className="selected-card">
              <span className="catalog-monogram" aria-hidden="true">
                {catalogMonogram(selected.name)}
              </span>
              <div className="selected-card-text">
                <strong>{selected.name}</strong>
                <span>
                  {selected.implementation}
                  {selected.language ? ` · ${selected.language}` : ''}
                  {selected.indexerUrls[0] ? ` · ${selected.indexerUrls[0]}` : ''}
                </span>
              </div>
            </div>
          ) : null}

          {detailLoading ? (
            <div className="modal-loading">
              <LoaderCircle size={22} className="spin" />
              <span>Loading settings for {selected?.name}…</span>
            </div>
          ) : detailError ? (
            <div className="modal-message is-error" role="alert">
              <AlertCircle size={20} />
              <div>
                <strong>Could not load these settings</strong>
                <p>{detailError}</p>
                <button type="button" className="btn btn-secondary btn-small" onClick={backToCatalog}>
                  Back to catalog
                </button>
              </div>
            </div>
          ) : detail ? (
            <form id="prowlarr-add-form" className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
              {submitError ? (
                <div className="form-error" role="alert">
                  <AlertCircle size={17} />
                  <span>{submitError}</span>
                </div>
              ) : null}

              <label className="field">
                <span className="field-label">Name in Prowlarr</span>
                <input
                  className="input"
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    setSubmitError(null);
                  }}
                  placeholder="A name other apps will see"
                  maxLength={100}
                  disabled={submitting}
                />
                <span className="field-help">Other apps see this name when they use Prowlarr. It must be unique in Prowlarr.</span>
              </label>

              {basicFields.length === 0 && advancedFields.length > 0 ? (
                <p className="list-summary">This indexer only has advanced settings. Fill in the fields below.</p>
              ) : null}

              {visibleFields.map((field) => renderField(field))}

              {advancedFields.length > 0 && basicFields.length > 0 ? (
                <div className="disclosure-wrap">
                  <button
                    type="button"
                    className={`disclosure ${showAdvanced ? 'is-open' : ''}`}
                    aria-expanded={showAdvanced}
                    onClick={() => setShowAdvanced((open) => !open)}
                    disabled={submitting}
                  >
                    <ChevronDown size={16} aria-hidden="true" />
                    Advanced settings
                    <span className="disclosure-hint">
                      {advancedFields.length} {advancedFields.length === 1 ? 'option' : 'options'}
                    </span>
                  </button>
                  {showAdvanced ? <div className="advanced-panel">{advancedFields.map((field) => renderField(field))}</div> : null}
                </div>
              ) : null}

              <div className="switch-row">
                <div>
                  <strong>Also add it to my indexers</strong>
                  <small>Start fetching this indexer through Prowlarr on the wire. You can pause or remove it later.</small>
                </div>
                <Switch checked={addToMyIndexers} onChange={setAddToMyIndexers} label="Also add it to my indexers" disabled={submitting} />
              </div>

              <p className="form-footnote">Prowlarr tests the connection before saving. Some tests can take a few seconds.</p>
            </form>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
