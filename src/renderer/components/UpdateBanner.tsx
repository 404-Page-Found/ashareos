import { useState } from 'react';
import { t } from '../../shared/i18n';
import type { UpdateStatus } from '../../shared/types';
import { api } from '../api';

/** Prompt shown at the top of the window when an update is available, downloading or ready. */
export function UpdateBanner({ status }: { status: UpdateStatus }) {
  const [dismissed, setDismissed] = useState<string | null>(null);

  if (status.state !== 'available' && status.state !== 'downloading' && status.state !== 'downloaded') return null;
  const key = status.state === 'downloading' ? 'downloading' : `${status.state}:${status.version}`;
  if (dismissed === key) return null;

  return (
    <div className="update-banner" role="status" data-testid="update-banner">
      {status.state === 'available' && (
        <>
          <span>{t('update.available', { version: status.version })}</span>
          <button className="primary" onClick={() => void api.invoke('update:download')}>
            {t('update.download')}
          </button>
          <button onClick={() => void api.invoke('app:openExternal', 'releases')}>{t('update.viewReleases')}</button>
          <button onClick={() => setDismissed(key)}>{t('update.later')}</button>
        </>
      )}
      {status.state === 'downloading' && <span>{t('update.downloading', { percent: status.percent })}</span>}
      {status.state === 'downloaded' && (
        <>
          <span>{t('update.downloaded', { version: status.version })}</span>
          <button className="primary" onClick={() => void api.invoke('update:install')}>
            {t('update.restart')}
          </button>
          <button onClick={() => setDismissed(key)}>{t('update.later')}</button>
        </>
      )}
    </div>
  );
}

export function updateStatusText(status: UpdateStatus): string {
  switch (status.state) {
    case 'idle':
      return t('update.idle');
    case 'disabled':
      return status.reason === 'dev' ? t('update.disabledDev') : t('update.disabledOffline');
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
