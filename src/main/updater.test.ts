import { beforeEach, describe, expect, it, vi } from 'vitest';

const { appMock, autoUpdaterMock, reportErrorMock, sendMock } = vi.hoisted(() => ({
  appMock: { isPackaged: true },
  autoUpdaterMock: {
    autoDownload: false,
    on: vi.fn(),
    checkForUpdates: vi.fn(),
    quitAndInstall: vi.fn(),
  },
  reportErrorMock: vi.fn(),
  sendMock: vi.fn(),
}));

vi.mock('electron', () => ({ app: appMock }));
vi.mock('electron-updater', () => ({ default: { autoUpdater: autoUpdaterMock } }));
vi.mock('./telemetry', () => ({ reportError: reportErrorMock }));

import { IpcChannels } from '../shared/api';
import { initUpdater, isNetworkError } from './updater';

const window = { isDestroyed: (): boolean => false, webContents: { send: sendMock } };
const getWindow = (): typeof window => window;

const flushPromises = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const listenerFor = (eventName: string): ((...args: unknown[]) => void) => {
  const registration = autoUpdaterMock.on.mock.calls.find(([name]) => name === eventName);
  expect(registration).toBeDefined();
  return registration?.[1];
};

beforeEach(() => {
  vi.clearAllMocks();
  appMock.isPackaged = true;
});

describe('isNetworkError', () => {
  it.each([
    'net::ERR_CONNECTION_TIMED_OUT',
    'net::ERR_INTERNET_DISCONNECTED',
    'net::ERR_NAME_NOT_RESOLVED',
  ])('treats %s as a network error', (message) => {
    expect(isNetworkError(new Error(message))).toBe(true);
  });

  it.each([
    "ENOENT: no such file or directory, rename 'temp-Findias-Setup-1.31.0.exe'",
    'Cannot find latest.yml in the latest release artifacts: HttpError: 404',
  ])('treats %s as a real failure', (message) => {
    expect(isNetworkError(new Error(message))).toBe(false);
  });

  it('treats a non-Error value as a real failure', () => {
    expect(isNetworkError('net::ERR_CONNECTION_TIMED_OUT')).toBe(false);
  });
});

describe('initUpdater', () => {
  it('is a no-op when unpackaged', () => {
    appMock.isPackaged = false;

    initUpdater(getWindow);

    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled();
  });

  it('checks once and lets electron-updater download automatically', () => {
    autoUpdaterMock.checkForUpdates.mockResolvedValue(null);

    initUpdater(getWindow);

    expect(autoUpdaterMock.autoDownload).toBe(true);
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  // Vitest fails on unhandled rejections, so these pass only if the promises are caught.
  it('catches a failed check', async () => {
    autoUpdaterMock.checkForUpdates.mockRejectedValue(new Error('net::ERR_CONNECTION_TIMED_OUT'));

    initUpdater(getWindow);
    await flushPromises();
  });

  it('catches a failed auto-download', async () => {
    autoUpdaterMock.checkForUpdates.mockResolvedValue({
      isUpdateAvailable: true,
      downloadPromise: Promise.reject(new Error('ENOENT: rename temp-Findias-Setup-1.31.0.exe')),
    });

    initUpdater(getWindow);
    await flushPromises();
  });

  it('forwards an error to the renderer without reporting a network failure', () => {
    initUpdater(getWindow);

    listenerFor('error')(new Error('net::ERR_CONNECTION_TIMED_OUT'));

    expect(sendMock).toHaveBeenCalledWith(IpcChannels.updateStatus, {
      state: 'error',
      message: 'net::ERR_CONNECTION_TIMED_OUT',
    });
    expect(reportErrorMock).not.toHaveBeenCalled();
  });

  it('reports a non-network updater error', () => {
    const error = new Error('ENOENT: rename temp-Findias-Setup-1.31.0.exe');
    initUpdater(getWindow);

    listenerFor('error')(error);

    expect(reportErrorMock).toHaveBeenCalledWith(error, { tags: { source: 'updater' } });
  });
});
