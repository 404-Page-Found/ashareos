import { autoUpdater } from 'electron-updater';
import type { UpdateChannel, UpdateStatus } from '../shared/types';

export interface UpdaterOptions {
  /** Null when updates can run; otherwise why they are disabled. */
  disabledReason: 'dev' | 'offline' | 'portable' | null;
  notify: (status: UpdateStatus) => void;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 300);

/**
 * Wraps electron-updater. Updates come from this project's GitHub Releases
 * (configured by electron-builder's `publish` block); nothing is downloaded or
 * installed without the user confirming in the UI.
 */
export class Updater {
  private status: UpdateStatus;
  /** Bumped on every channel change; a check or download started under an older epoch is stale. */
  private epoch = 0;
  private checkEpoch: number | null = null;
  private downloadEpoch: number | null = null;

  constructor(private readonly options: UpdaterOptions) {
    this.status = options.disabledReason ? { state: 'disabled', reason: options.disabledReason } : { state: 'idle' };
    if (options.disabledReason) return;

    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.on('checking-for-update', () => this.set({ state: 'checking' }));
    autoUpdater.on('update-available', (info) => this.setCheckResult({ state: 'available', version: info.version }));
    autoUpdater.on('update-not-available', (info) => this.setCheckResult({ state: 'not-available', version: info.version }));
    autoUpdater.on('download-progress', (progress) => {
      if (this.isStaleDownload()) return;
      this.set({ state: 'downloading', percent: Math.round(progress.percent) });
    });
    autoUpdater.on('update-downloaded', (info) => {
      if (this.isStaleDownload()) return;
      this.set({ state: 'downloaded', version: info.version });
    });
    autoUpdater.on('error', (error) => {
      if (this.isStaleDownload()) return;
      this.set(this.isStaleCheck() ? { state: 'idle' } : { state: 'error', message: message(error) });
    });
  }

  private set(status: UpdateStatus): void {
    this.status = status;
    this.options.notify(status);
  }

  getStatus(): UpdateStatus {
    return this.status;
  }

  /** `beta` also accepts pre-releases; `latest` only stable releases. */
  setChannel(channel: UpdateChannel): void {
    if (this.options.disabledReason) return;
    this.epoch++;
    autoUpdater.channel = channel;
    autoUpdater.allowPrerelease = channel === 'beta';
    // Setting `channel` turns downgrades on; switching back to stable should not roll the app back.
    autoUpdater.allowDowngrade = false;
    // An offer or download from the previous channel no longer applies and must be checked again before use.
    if (['available', 'downloading', 'downloaded'].includes(this.status.state)) this.set({ state: 'idle' });
  }

  private isStaleCheck(): boolean {
    return this.checkEpoch !== null && this.checkEpoch !== this.epoch;
  }

  private isStaleDownload(): boolean {
    return this.downloadEpoch !== null && this.downloadEpoch !== this.epoch;
  }

  /** A result from a check that started on another channel is dropped; the check is then idle again. */
  private setCheckResult(status: UpdateStatus): void {
    this.set(this.isStaleCheck() ? { state: 'idle' } : status);
  }

  async check(): Promise<UpdateStatus> {
    if (this.options.disabledReason) return this.status;
    if (['checking', 'downloading', 'downloaded'].includes(this.status.state)) return this.status;
    this.checkEpoch = this.epoch;
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      this.set(this.isStaleCheck() ? { state: 'idle' } : { state: 'error', message: message(error) });
    } finally {
      this.checkEpoch = null;
    }
    return this.status;
  }

  async download(): Promise<void> {
    if (this.options.disabledReason || this.status.state !== 'available') return;
    this.downloadEpoch = this.epoch;
    this.set({ state: 'downloading', percent: 0 });
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      if (!this.isStaleDownload()) this.set({ state: 'error', message: message(error) });
    } finally {
      this.downloadEpoch = null;
    }
  }

  install(): void {
    if (this.options.disabledReason || this.status.state !== 'downloaded') return;
    if (process.platform === 'win32') {
      // Keep the NSIS wizard hidden and reopen the app after the update.
      autoUpdater.quitAndInstall(true, true);
    } else {
      autoUpdater.quitAndInstall();
    }
  }
}
