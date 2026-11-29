import { useState } from 'react';
import { t } from '../../shared/i18n';
import type { UpdateStatus } from '../../shared/types';
import { api } from '../api';

/** Prompt shown at the top of the window when an update is available, downloading, ready or failed. */
export function UpdateBanner({ status }: { status: UpdateStatus }) {
  const [dismissed, setDismissed] = useState<string | null>(null);

  const key =
    status.state === 'downloading'
      ? 'downloading'
      : status.state === 'available' || status.state === 'downloaded'
        ? `${status.state}:${status.version}`
        : status.state === 'error'
          ? `error:${status.message}`
          : null;
  const hidden = key === null || dismissed === key;

  return (
    <div className="update-banner" data-testid="update-banner" hidden={hidden}>
      <span role="status" aria-live="polite">
        {hidden ? '' : updateStatusText(status)}
      </span>
      {!hidden && status.state === 'available' && (
        <>
          <button className="primary" onClick={() => void api.invoke('update:download')}>
            {t('update.download')}
          </button>
          <button onClick={() => void api.invoke('app:openExternal', 'releases')}>{t('update.viewReleases')}</button>
          <button onClick={() => setDismissed(key)}>{t('update.later')}</button>
        </>
      )}
      {!hidden && status.state === 'downloaded' && (
        <>
          <button className="primary" onClick={() => void api.invoke('update:install')}>
            {t('update.restart')}
          </button>
          <button onClick={() => setDismissed(key)}>{t('update.later')}</button>
        </>
      )}
      {!hidden && status.state === 'error' && <button onClick={() => setDismissed(key)}>{t('update.later')}</button>}
    </div>
  );
}

export function updateStatusText(status: UpdateStatus): string {
  switch (status.state) {
    case 'idle':
      return t('update.idle');
    case 'disabled':
      if (status.reason === 'dev') return t('update.disabledDev');
      return status.reason === 'portable' ? t('update.disabledPortable') : t('update.disabledOffline');
    case 'checking':
      return t('update.checking');
    case 'available':
      return t('update.available', { version: status.version });
    case 'not-available':
      return t('update.notAvailable', { version: status.version });
    case 'downloading':
      return t('update.downloading', { percent: status.percent });
    case 'downloaded':
      return t('update.downloaded', { version: status.version });
    case 'error':
      return t('update.error', { message: status.message });
  }
}
