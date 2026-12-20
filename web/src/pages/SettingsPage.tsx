import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, Check, Info, LoaderCircle, Moon, Plus, RefreshCw, Tags, X } from 'lucide-react';
import type { ReleaseGroupMode, SettingsDto, SettingsUpdateResponse } from '../../../shared/types';
import {
  isValidReleaseGroup,
  MAX_RELEASE_GROUPS,
  normalizeReleaseGroup,
  REFRESH_INTERVAL_CHOICES,
} from '../../../shared/settings';
import { api, getErrorMessage } from '../api';
import { Switch } from '../components/Switch';
import { formatIntervalLabel } from '../format';
import type { Theme } from '../theme';

interface SettingsPageProps {
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  onSettingsSaved: (response: SettingsUpdateResponse) => void;
}

const MODE_OPTIONS: Array<{ value: ReleaseGroupMode; title: string; detail: string }> = [
  { value: 'all', title: 'Show all', detail: 'Keep every release group.' },
  { value: 'hide', title: 'Hide listed', detail: 'Drop releases from the groups below.' },
  { value: 'only', title: 'Only listed', detail: 'Keep just releases from the groups below.' },
];

function sameGroups(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value.toLowerCase() === (b[index] ?? '').toLowerCase());
}

export function SettingsPage({ theme, onThemeChange, onSettingsSaved }: SettingsPageProps) {
  const [loaded, setLoaded] = useState<SettingsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [intervalMinutes, setIntervalMinutes] = useState<number>(5);
  const [mode, setMode] = useState<ReleaseGroupMode>('all');
  const [groups, setGroups] = useState<string[]>([]);
  const [groupInput, setGroupInput] = useState('');
  const [groupError, setGroupError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const loadSeq = useRef(0);

  const applyLoaded = useCallback((settings: SettingsDto) => {
    setLoaded(settings);
    setAutoRefresh(settings.autoRefresh);
    setIntervalMinutes(settings.refreshIntervalMinutes);
    setMode(settings.releaseGroupMode);
    setGroups([...settings.releaseGroups]);
    setGroupInput('');
    setGroupError(null);
    setFormError(null);
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.settings.get();
      if (seq !== loadSeq.current) return;
      applyLoaded(data);
    } catch (caught) {
      if (seq === loadSeq.current) setLoadError(getErrorMessage(caught));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [applyLoaded]);

  useEffect(() => {
    void load();
    return () => {
      loadSeq.current += 1;
    };
  }, [load]);

  const dirty = useMemo(() => {
    if (!loaded) return false;
    return (
      autoRefresh !== loaded.autoRefresh ||
      intervalMinutes !== loaded.refreshIntervalMinutes ||
      mode !== loaded.releaseGroupMode ||
      !sameGroups(groups, loaded.releaseGroups)
    );
  }, [loaded, autoRefresh, intervalMinutes, mode, groups]);

  const intervalChoices = useMemo(() => {
    const choices: number[] = [...REFRESH_INTERVAL_CHOICES];
    if (!choices.includes(intervalMinutes)) choices.push(intervalMinutes);
    return choices.sort((a, b) => a - b);
  }, [intervalMinutes]);

  function handleAddGroup(event: FormEvent) {
    event.preventDefault();
    setGroupError(null);
    const tokens = groupInput
      .split(/[,\s]+/)
      .map((token) => normalizeReleaseGroup(token))
      .filter(Boolean);
    if (tokens.length === 0) {
      setGroupError('Type a release group first, such as NTb.');
      return;
    }
    const invalid = tokens.find((token) => !isValidReleaseGroup(token));
    if (invalid) {
      setGroupError(`“${invalid}” is not a valid release group. Use letters, numbers, dots, or underscores.`);
      return;
    }
    const next = [...groups];
    for (const token of tokens) {
      if (next.some((group) => group.toLowerCase() === token.toLowerCase())) continue;
      if (next.length >= MAX_RELEASE_GROUPS) {
        setGroupError(`Use ${MAX_RELEASE_GROUPS} release groups or fewer.`);
        break;
      }
      next.push(token);
    }
    setGroups(next);
    setGroupInput('');
  }

  function handleRemoveGroup(group: string) {
    setGroupError(null);
    setGroups((current) => current.filter((entry) => entry !== group));
  }

  function handleDiscard() {
    if (loaded) applyLoaded(loaded);
  }

  async function handleSave() {
    setFormError(null);
    if (mode === 'only' && groups.length === 0) {
      setFormError('Add at least one release group, or choose “Show all”.');
      return;
    }
    setSaving(true);
    try {
      const response = await api.settings.update({
        autoRefresh,
        refreshIntervalMinutes: intervalMinutes,
        releaseGroupMode: mode,
        releaseGroups: groups,
      });
      applyLoaded(response.settings);
      onSettingsSaved(response);
    } catch (caught) {
      setFormError(getErrorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  const groupHint =
    mode === 'all'
      ? 'All release groups show on the wire. Your list is kept for when you choose a filter mode.'
      : mode === 'hide'
        ? 'Releases from listed groups are hidden on the wire and in search.'
        : 'Only releases from listed groups show on the wire and in search. Releases without a group are also hidden.';

  return (
    <main className="page settings-page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Workstation</p>
          <h1>Settings</h1>
          <p className="lede">Choose how the desk looks, when the wire refreshes, and which release groups reach your feed.</p>
        </div>
      </header>

      {loading && !loaded ? (
        <div className="page-loading" role="status">
          <LoaderCircle size={24} className="spin" />
          <span>Reading your settings…</span>
        </div>
      ) : loadError && !loaded ? (
        <div className="state-card" role="alert">
          <span className="state-icon is-bad">
            <AlertCircle size={24} />
          </span>
          <h2>Could not load your settings.</h2>
          <p>{loadError}</p>
          <button type="button" className="btn btn-primary" onClick={() => void load()}>
            <RefreshCw size={16} />
            Try again
          </button>
        </div>
      ) : (
        <div className="settings-stack">
          <section className="settings-panel" aria-labelledby="settings-appearance">
            <div className="settings-panel-head">
              <span className="settings-icon" aria-hidden="true">
                <Moon size={19} />
              </span>
              <div>
                <p className="eyebrow">Appearance</p>
                <h2 id="settings-appearance">Dark mode</h2>
                <p>Use a dark newsroom palette across every page. This choice is saved in this browser.</p>
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-copy">
                <strong>Dark mode</strong>
                <small>{theme === 'dark' ? 'The desk is dark. Turn this off for the warm paper palette.' : 'Turn this on to dim the desk for low light.'}</small>
              </div>
              <Switch checked={theme === 'dark'} onChange={(next) => onThemeChange(next ? 'dark' : 'light')} label="Dark mode" />
            </div>
          </section>

          <section className="settings-panel" aria-labelledby="settings-refresh">
            <div className="settings-panel-head">
              <span className="settings-icon" aria-hidden="true">
                <RefreshCw size={19} />
              </span>
              <div>
                <p className="eyebrow">Schedule</p>
                <h2 id="settings-refresh">Auto refresh</h2>
                <p>Let the server gather a new edition on its own. Manual refresh from the top bar always works.</p>
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-copy">
                <strong>Auto refresh</strong>
                <small>{autoRefresh ? `The wire refreshes every ${formatIntervalLabel(intervalMinutes)}.` : 'Auto refresh is off. New releases arrive only when you press Refresh now.'}</small>
              </div>
              <Switch checked={autoRefresh} onChange={setAutoRefresh} label="Auto refresh" disabled={saving} />
            </div>
            <div className="setting-subrow">
              <label htmlFor="refresh-interval">Refresh every</label>
              <select
                id="refresh-interval"
                className="input select-input"
                value={intervalMinutes}
                onChange={(event) => setIntervalMinutes(Number(event.target.value))}
                disabled={saving || !autoRefresh}
              >
                {intervalChoices.map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {formatIntervalLabel(minutes)}
                  </option>
                ))}
              </select>
            </div>
            <p className="setting-hint">
              <Info size={14} aria-hidden="true" />
              <span>Changes apply when you save. If you shorten the schedule, the next refresh is measured from the last completed refresh.</span>
            </p>
          </section>

          <section className="settings-panel" aria-labelledby="settings-groups">
            <div className="settings-panel-head">
              <span className="settings-icon" aria-hidden="true">
                <Tags size={19} />
              </span>
              <div>
                <p className="eyebrow">Feed filter</p>
                <h2 id="settings-groups">Release groups</h2>
                <p>
                  Release groups are the letters after the last dash in a release name, such as NTb or FLUX. Hide the groups you do not want, or
                  show only the groups you trust.
                </p>
              </div>
            </div>

            <div className="filter-mode-grid" role="group" aria-label="Release group filter mode">
              {MODE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`filter-mode ${mode === option.value ? 'is-selected' : ''}`}
                  aria-pressed={mode === option.value}
                  onClick={() => setMode(option.value)}
                  disabled={saving}
                >
                  <strong>{option.title}</strong>
                  <small>{option.detail}</small>
                </button>
              ))}
            </div>

            <div className="group-editor">
              <span className="field-label">
                Listed release groups
                <span className="field-saved">{groups.length}</span>
              </span>
              <form className="group-add-row" onSubmit={handleAddGroup}>
                <input
                  className="input"
                  value={groupInput}
                  onChange={(event) => {
                    setGroupInput(event.target.value);
                    setGroupError(null);
                  }}
                  placeholder="NTb, FLUX"
                  aria-label="Add a release group"
                  maxLength={120}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={saving}
                />
                <button type="submit" className="btn btn-secondary" disabled={saving}>
                  <Plus size={15} />
                  Add group
                </button>
              </form>
              {groupError ? (
                <p className="field-error" role="alert">
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>{groupError}</span>
                </p>
              ) : null}
              {groups.length === 0 ? (
                <p className="group-empty">No release groups listed yet. Add names like NTb or FLUX.</p>
              ) : (
                <div className="group-chips" aria-label="Listed release groups">
                  {groups.map((group) => (
                    <span key={group} className="group-chip">
                      {group}
                      <button type="button" aria-label={`Remove ${group}`} title={`Remove ${group}`} onClick={() => handleRemoveGroup(group)} disabled={saving}>
                        <X size={13} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <p className="setting-hint">
                <Info size={14} aria-hidden="true" />
                <span>{groupHint}</span>
              </p>
              {mode === 'only' && groups.length === 0 ? (
                <p className="field-warning" role="note">
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>Add at least one group, or choose “Show all”.</span>
                </p>
              ) : null}
            </div>
          </section>

          {formError ? (
            <div className="form-error" role="alert">
              <AlertCircle size={17} aria-hidden="true" />
              <span>{formError}</span>
            </div>
          ) : null}

          <div className="settings-actions">
            <p className={`settings-save-note ${dirty ? 'is-dirty' : ''}`} role="status">
              {dirty ? 'You have unsaved changes.' : 'Settings are saved. Dark mode applies right away.'}
            </p>
            <div className="settings-action-buttons">
              {dirty ? (
                <button type="button" className="btn btn-ghost" onClick={handleDiscard} disabled={saving}>
                  Discard
                </button>
              ) : null}
              <button type="button" className="btn btn-primary" onClick={() => void handleSave()} disabled={!dirty || saving}>
                {saving ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}
                {saving ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
