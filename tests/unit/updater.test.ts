import { describe, expect, it, vi } from 'vitest';
import { autoUpdater } from 'electron-updater';
import type { UpdateCheckResult, UpdateInfo } from 'electron-updater';
import { Updater } from '../../src/main/updater';

vi.mock('electron-updater', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    autoUpdater: Object.assign(new EventEmitter(), {
      checkForUpdates: vi.fn(async () => null),
      downloadUpdate: vi.fn(async () => []),
      quitAndInstall: vi.fn(),
    }),
  };
});

const info = (version: string) => ({ version }) as UpdateInfo;

const deferred = <T,>() => {
  let reject!: (error: Error) => void;
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('Updater channel changes', () => {
  it('accepts a check result when the channel did not change', () => {
    const updater = new Updater({ disabledReason: null, notify: () => undefined });
    autoUpdater.emit('update-available', info('1.2.3'));
    expect(updater.getStatus()).toEqual({ state: 'available', version: '1.2.3' });
  });

  it('drops the result of a check that started on another channel', async () => {
    const updater = new Updater({ disabledReason: null, notify: () => undefined });
    const check = deferred<UpdateCheckResult | null>();
    vi.mocked(autoUpdater.checkForUpdates).mockReturnValueOnce(check.promise);
    const pending = updater.check();
    autoUpdater.emit('checking-for-update');
    updater.setChannel('beta');
    autoUpdater.emit('update-available', info('9.9.9'));
    expect(updater.getStatus()).toEqual({ state: 'idle' });
    check.resolve(null);
    await pending;
    expect(updater.getStatus()).toEqual({ state: 'idle' });
  });

  it('does not report the error of a download invalidated by a channel change', async () => {
    const updater = new Updater({ disabledReason: null, notify: () => undefined });
    autoUpdater.emit('update-available', info('1.2.3'));
    const download = deferred<string[]>();
    vi.mocked(autoUpdater.downloadUpdate).mockReturnValueOnce(download.promise);
    const pending = updater.download();
    updater.setChannel('latest');
    download.reject(new Error('network down'));
    await pending;
    expect(updater.getStatus()).toEqual({ state: 'idle' });
  });
});
