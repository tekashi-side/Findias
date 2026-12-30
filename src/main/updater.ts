import { app, type BrowserWindow } from 'electron';
// electron-updater is CommonJS; import the default and destructure so the
// electron-vite (Rollup) interop resolves `autoUpdater` correctly.
import electronUpdater from 'electron-updater';
import { IpcChannels, type UpdateStatus } from '../shared/api';
import { reportError } from './telemetry';

const { autoUpdater } = electronUpdater;

/** The slice of a BrowserWindow the updater needs to forward status events. */
type UpdateStatusTarget = Pick<BrowserWindow, 'isDestroyed'> & {
  webContents: Pick<BrowserWindow['webContents'], 'send'>;
};
type GetWindow = () => UpdateStatusTarget | null;

/**
 * Transient connectivity failures (offline, DNS, timeouts, resets). Expected on
 * a background check and not actionable, so they aren't reported.
 */
const NETWORK_ERROR_PATTERN =
  /net::ERR_|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up/i;

/** Whether an updater error is a transient network failure rather than a real bug. */
export const isNetworkError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  return NETWORK_ERROR_PATTERN.test(message);
};

/** No-op for promise rejections the 'error' listener has already handled. */
const ignoreHandledError = (): void => undefined;

/** Forward an update event to the renderer, if a live window exists. */
const emit = (getWindow: GetWindow, status: UpdateStatus): void => {
  const window = getWindow();
  if (window && !window.isDestroyed()) {
    window.webContents.send(IpcChannels.updateStatus, status);
  }
};

/**
 * Wire electron-updater (GitHub provider -> tekashi-side/Findias) and forward its
 * lifecycle over IPC. Checks once on launch and downloads automatically; the
 * renderer prompts "restart to install" when `update-downloaded` fires.
 *
 * A no-op in dev/unpackaged builds: there is no `app-update.yml`, so
 * `checkForUpdates()` would throw. `autoInstallOnAppQuit` is left at its default
 * (on), so an ignored-but-downloaded update installs on the next normal quit.
 */
export const initUpdater = (getWindow: GetWindow): void => {
  if (!app.isPackaged) return;

  autoUpdater.autoDownload = true;

  autoUpdater.on('checking-for-update', () => emit(getWindow, { state: 'checking' }));
  autoUpdater.on('update-available', (info) =>
    emit(getWindow, { state: 'available', version: info.version }),
  );
  autoUpdater.on('update-not-available', () => emit(getWindow, { state: 'not-available' }));
  autoUpdater.on('download-progress', (progress) =>
    emit(getWindow, { state: 'progress', percent: progress.percent }),
  );
  autoUpdater.on('update-downloaded', (info) =>
    emit(getWindow, { state: 'downloaded', version: info.version }),
  );
  autoUpdater.on('error', (error) => {
    emit(getWindow, { state: 'error', message: error?.message ?? 'Update failed.' });
    // Report real failures (e.g. a broken download) so they stay visible, but
    // not transient network errors, which every offline launch would produce.
    if (!isNetworkError(error)) reportError(error, { tags: { source: 'updater' } });
  });

  // The 'error' listener above already handles both check and download
  // failures. Catch the promises too, or each failure is also recorded as an
  // unhandled rejection: checkForUpdates() rejects when the check fails, and the
  // auto-download's promise rejects when the download fails.
  autoUpdater
    .checkForUpdates()
    .then((result) => result?.downloadPromise?.catch(ignoreHandledError))
    .catch(ignoreHandledError);
};

/** Quit and install a downloaded update, restarting into the new version. */
export const quitAndInstallUpdate = (): void => {
  autoUpdater.quitAndInstall();
};
