import { AlertCircle } from 'lucide-react';
import type { HealthDto } from '../../../shared/types';
import { formatRelative, pluralize } from '../format';

interface HealthLineProps {
  health: HealthDto | null | undefined;
  kind: 'indexer' | 'downloader';
}

export function HealthLine({ health, kind }: HealthLineProps) {
  if (!health || health.ok === null) {
    return (
      <div className="health">
        <span className="status-dot neutral" aria-hidden="true" />
        <span className="health-main">Not checked yet</span>
      </div>
    );
  }

  if (health.ok) {
    let main = 'Healthy';
    if (kind === 'indexer') {
      const parts: string[] = [];
      if (health.lastCount !== null) parts.push(pluralize(health.lastCount, 'release'));
      if (health.latencyMs !== null) parts.push(`${Math.round(health.latencyMs)} ms`);
      main = parts.length ? `Healthy · ${parts.join(' · ')}` : 'Healthy';
    } else {
      main = 'Responding normally';
    }
    return (
      <div className="health">
        <span className="status-dot ok" aria-hidden="true" />
        <span className="health-main">{main}</span>
        {health.lastSuccessAt ? <span className="health-time">checked {formatRelative(health.lastSuccessAt)}</span> : null}
      </div>
    );
  }

  return (
    <div className="health-block">
      <div className="health">
        <span className="status-dot bad" aria-hidden="true" />
        <span className="health-main">Last check failed</span>
        {health.lastAttemptAt ? <span className="health-time">{formatRelative(health.lastAttemptAt)}</span> : null}
      </div>
      {health.lastError ? (
        <p className="health-error">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{health.lastError}</span>
        </p>
      ) : null}
    </div>
  );
}
