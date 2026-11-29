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
  private channel: UpdateChannel | null = null;
  /** Channel the current download was started on; its events are ignored once the channel changes. */
  private downloadChannel: UpdateChannel | null = null;

  constructor(private readonly options: UpdaterOptions) {
    this.status = options.disabledReason ? { state: 'disabled', reason: options.disabledReason } : { state: 'idle' };
    if (options.disabledReason) return;

    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.on('checking-for-update', () => this.set({ state: 'checking' }));
    autoUpdater.on('update-available', (info) => this.set({ state: 'available', version: info.version }));
    autoUpdater.on('update-not-available', (info) => this.set({ state: 'not-available', version: info.version }));
    autoUpdater.on('download-progress', (progress) => {
      if (this.isStaleDownload()) return;
      this.set({ state: 'downloading', percent: Math.round(progress.percent) });
    });
    autoUpdater.on('update-downloaded', (info) => {
      if (this.isStaleDownload()) return;
      this.set({ state: 'downloaded', version: info.version });
    });
    autoUpdater.on('error', (error) => this.set({ state: 'error', message: message(error) }));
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
    this.channel = channel;
    autoUpdater.channel = channel;
    autoUpdater.allowPrerelease = channel === 'beta';
    // Setting `channel` turns downgrades on; switching back to stable should not roll the app back.
    autoUpdater.allowDowngrade = false;
    // An offer or download from the previous channel no longer applies and must be checked again before use.
    if (['available', 'downloading', 'downloaded'].includes(this.status.state)) this.set({ state: 'idle' });
  }

  private isStaleDownload(): boolean {
    return this.downloadChannel !== this.channel;
  }


  async check(): Promise<UpdateStatus> {
    if (this.options.disabledReason) return this.status;
    if (['checking', 'downloading', 'downloaded'].includes(this.status.state)) return this.status;
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      this.set({ state: 'error', message: message(error) });
    }
    return this.status;
  }

  async download(): Promise<void> {
    if (this.options.disabledReason || this.status.state !== 'available') return;
    this.downloadChannel = this.channel;
    this.set({ state: 'downloading', percent: 0 });
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      this.set({ state: 'error', message: message(error) });
    }
  }

  install(): void {
    if (this.options.disabledReason || this.status.state !== 'downloaded') return;
    autoUpdater.quitAndInstall();
  }
}
