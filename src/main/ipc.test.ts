import { beforeEach, describe, expect, it, vi } from 'vitest';

// ipc.ts imports `electron` and pulls in the updater / catalog provider at module
// load. Mock those (and the two collaborators the tested logic depends on) so the
// module imports cleanly under Vitest and the inputs are fully controllable. The
// shared `IpcChannels` map is intentionally NOT mocked so the handler test keys
// off the real channel name.
const {
  loadSettingsMock,
  saveSettingsMock,
  isFeatureEnabledMock,
  getFeatureFlagsMock,
  ipcMainMock,
  reportErrorMock,
  addBreadcrumbMock,
  grantPackageWriteAccessMock,
  validateGameRootMock,
  resolveGamePathsMock,
  detectDefaultGameRootsMock,
  getCatalogMock,
  installOrUpdateModMock,
} = vi.hoisted(() => ({
  loadSettingsMock: vi.fn(),
  saveSettingsMock: vi.fn(),
  isFeatureEnabledMock: vi.fn(),
  getFeatureFlagsMock: vi.fn(),
  ipcMainMock: { handle: vi.fn(), on: vi.fn() },
  reportErrorMock: vi.fn(),
  addBreadcrumbMock: vi.fn(),
  grantPackageWriteAccessMock: vi.fn(),
  validateGameRootMock: vi.fn(),
  resolveGamePathsMock: vi.fn(),
  detectDefaultGameRootsMock: vi.fn(),
  getCatalogMock: vi.fn(),
  installOrUpdateModMock: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: true },
  BrowserWindow: {},
  dialog: {},
  ipcMain: ipcMainMock,
}));
vi.mock('./updater', () => ({ quitAndInstallUpdate: vi.fn() }));
vi.mock('./providers/manifestCatalog', () => ({
  createManifestCatalogProvider: () => ({ getCatalog: getCatalogMock }),
}));
// The install pipeline's collaborators touch the network/filesystem; stub them so
// the installOrUpdate handler's progress wiring can be tested in isolation.
vi.mock('./modInstaller', () => ({ installOrUpdateMod: installOrUpdateModMock }));
vi.mock('./modStore', () => ({ createPackageModStore: vi.fn() }));
vi.mock('./providers/packageFolder', () => ({
  createPackageFolderProvider: () => ({ list: vi.fn().mockResolvedValue([]) }),
}));
vi.mock('./modResolver', () => ({
  catalogModIds: vi.fn(),
  resolveModList: () => ({ groups: [], metadata: {} }),
}));
vi.mock('./settingsStore', () => ({
  loadSettings: loadSettingsMock,
  saveSettings: saveSettingsMock,
}));
vi.mock('./featureFlags', () => ({
  isFeatureEnabled: isFeatureEnabledMock,
  getFeatureFlags: getFeatureFlagsMock,
}));
vi.mock('./elevation', () => ({ grantPackageWriteAccess: grantPackageWriteAccessMock }));
// gameLocation touches the filesystem; stub it so requireGamePaths is controllable.
vi.mock('./gameLocation', () => ({
  validateGameRoot: validateGameRootMock,
  resolveGamePaths: resolveGamePathsMock,
  detectDefaultGameRoots: detectDefaultGameRootsMock,
}));
vi.mock('./gameLauncher', () => ({
  detectLauncher: (path: string) => (path.includes('Steam') ? 'steam' : 'nexon'),
  startGame: vi.fn(),
}));
// telemetry pulls in @sentry/electron/main at import; stub it so ipc imports cleanly.
vi.mock('./telemetry', () => ({
  reportError: reportErrorMock,
  setErrorReportingEnabled: vi.fn(),
  addBreadcrumb: addBreadcrumbMock,
  setModContext: vi.fn(),
}));

import { arePrereleasesEligible, registerIpcHandlers } from './ipc';
import { IpcChannels } from '../shared/api';
import { PermissionError } from './permissions';

/** Find a registered `ipcMain.handle` handler by channel, failing if absent. */
const invokeHandlerFor = (channel: string): ((event: unknown, ...args: unknown[]) => unknown) => {
  const registration = ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel);
  expect(registration).toBeDefined();
  return registration![1];
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('arePrereleasesEligible', () => {
  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
    [false, false, false],
  ])('persisted=%s AND flag=%s -> %s', async (shouldIncludePrereleases, flagEnabled, expected) => {
    loadSettingsMock.mockResolvedValue({ gameRootPath: null, shouldIncludePrereleases });
    isFeatureEnabledMock.mockReturnValue(flagEnabled);

    expect(await arePrereleasesEligible()).toBe(expected);
  });

  it('gates on the prereleases feature flag when the user has opted in', async () => {
    loadSettingsMock.mockResolvedValue({ gameRootPath: null, shouldIncludePrereleases: true });
    isFeatureEnabledMock.mockReturnValue(false);

    await arePrereleasesEligible();

    expect(isFeatureEnabledMock).toHaveBeenCalledWith('prereleases');
  });
});

describe('getFeatureFlags IPC handler', () => {
  it('serves the resolved flags synchronously via event.returnValue', () => {
    const flags = { prereleases: true };
    getFeatureFlagsMock.mockReturnValue(flags);

    registerIpcHandlers();

    const registration = ipcMainMock.on.mock.calls.find(
      ([channel]) => channel === IpcChannels.getFeatureFlags,
    );
    expect(registration).toBeDefined();

    const handler = registration![1] as (event: { returnValue?: unknown }) => void;
    const event: { returnValue?: unknown } = {};
    handler(event);

    expect(event.returnValue).toBe(flags);
  });
});

describe('getSetupState IPC handler', () => {
  it('reports the folder as not writable when no game folder is set', async () => {
    loadSettingsMock.mockResolvedValue({
      gameRootPath: null,
      shouldIncludePrereleases: false,
      isModSetupCompleted: false,
      isErrorReportingEnabled: true,
      shouldStartGameAutomatically: true,
    });
    isFeatureEnabledMock.mockReturnValue(false);

    registerIpcHandlers();
    const state = await invokeHandlerFor(IpcChannels.getSetupState)({});

    expect(state).toMatchObject({ isValid: false, isPackageWritable: false });
  });
});

describe('fixPackagePermissions IPC handler', () => {
  beforeEach(() => {
    loadSettingsMock.mockResolvedValue({
      gameRootPath: 'X:\\game\\appdata',
      shouldIncludePrereleases: false,
      isModSetupCompleted: true,
      isErrorReportingEnabled: true,
      shouldStartGameAutomatically: true,
    });
    isFeatureEnabledMock.mockReturnValue(false);
    validateGameRootMock.mockResolvedValue({ isOk: true });
    resolveGamePathsMock.mockReturnValue({
      root: 'X:\\game\\appdata',
      packageDir: 'X:\\game\\appdata\\package',
      disabledDir: 'X:\\game\\appdata\\package\\disabled',
      archivedDir: 'X:\\game\\appdata\\package\\archived',
    });
  });

  it('is registered', () => {
    registerIpcHandlers();
    expect(() => invokeHandlerFor(IpcChannels.fixPackagePermissions)).not.toThrow();
  });

  it('rethrows a filesystem permission error as a PermissionError, and still reports it', async () => {
    const eperm = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    grantPackageWriteAccessMock.mockRejectedValue(eperm);

    registerIpcHandlers();
    const handler = invokeHandlerFor(IpcChannels.fixPackagePermissions);

    await expect(handler({})).rejects.toBeInstanceOf(PermissionError);
    // Reported to Sentry with the original errno (visibility that the fix works).
    expect(reportErrorMock).toHaveBeenCalledWith(eperm, expect.anything());
  });

  it('rethrows a non-permission error unchanged', async () => {
    const boom = new Error('boom');
    grantPackageWriteAccessMock.mockRejectedValue(boom);

    registerIpcHandlers();
    const handler = invokeHandlerFor(IpcChannels.fixPackagePermissions);

    await expect(handler({})).rejects.toBe(boom);
    expect(reportErrorMock).toHaveBeenCalledWith(boom, expect.anything());
  });

  it('breadcrumbs and reports when the grant fails unexpectedly', async () => {
    grantPackageWriteAccessMock.mockResolvedValue({
      status: 'failed',
      isWritable: false,
      exitCode: 5,
      stdout: '',
      stderr: '',
      principal: '*S-1-5-21-1',
    });

    registerIpcHandlers();
    await invokeHandlerFor(IpcChannels.fixPackagePermissions)({});

    expect(addBreadcrumbMock).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'elevation', level: 'warning' }),
    );
    expect(reportErrorMock).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tags: { operation: 'fixPackagePermissions' } }),
    );
  });

  it('breadcrumbs but does NOT report when the user cancels the UAC prompt', async () => {
    grantPackageWriteAccessMock.mockResolvedValue({
      status: 'cancelled',
      isWritable: false,
      exitCode: 1223,
      stdout: '',
      stderr: '',
      principal: '*S-1-5-21-1',
    });

    registerIpcHandlers();
    await invokeHandlerFor(IpcChannels.fixPackagePermissions)({});

    expect(addBreadcrumbMock).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'elevation', level: 'warning' }),
    );
    expect(reportErrorMock).not.toHaveBeenCalled();
  });

  it('breadcrumbs without reporting when the grant succeeds', async () => {
    grantPackageWriteAccessMock.mockResolvedValue({
      status: 'granted',
      isWritable: true,
      exitCode: 0,
      stdout: '',
      stderr: '',
      principal: '*S-1-5-21-1',
    });

    registerIpcHandlers();
    await invokeHandlerFor(IpcChannels.fixPackagePermissions)({});

    expect(addBreadcrumbMock).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'elevation', level: 'info' }),
    );
    expect(reportErrorMock).not.toHaveBeenCalled();
  });
});

describe('setGameFolder IPC handler', () => {
  beforeEach(() => {
    loadSettingsMock.mockResolvedValue({
      gameRootPath: null,
      shouldIncludePrereleases: false,
      isModSetupCompleted: false,
      isErrorReportingEnabled: true,
      shouldStartGameAutomatically: true,
    });
    isFeatureEnabledMock.mockReturnValue(false);
    saveSettingsMock.mockResolvedValue(undefined);
  });

  it('persists a valid path and returns setup state', async () => {
    validateGameRootMock.mockResolvedValue({ isOk: true });
    loadSettingsMock.mockResolvedValue({
      gameRootPath: 'C:\\game\\appdata',
      shouldIncludePrereleases: false,
      isModSetupCompleted: false,
      isErrorReportingEnabled: true,
      shouldStartGameAutomatically: true,
    });
    resolveGamePathsMock.mockReturnValue({
      root: 'C:\\game\\appdata',
      packageDir: 'C:\\game\\appdata\\package',
      disabledDir: 'C:\\game\\appdata\\package\\disabled',
      archivedDir: 'C:\\game\\appdata\\package\\archived',
    });

    registerIpcHandlers();
    const result = await invokeHandlerFor(IpcChannels.setGameFolder)({}, 'C:\\game\\appdata');

    expect(validateGameRootMock).toHaveBeenCalledWith('C:\\game\\appdata');
    expect(saveSettingsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        gameRootPath: 'C:\\game\\appdata',
        isModSetupCompleted: false,
      }),
    );
    expect(result).toMatchObject({ isOk: true, state: { isValid: true } });
  });

  it('rejects an invalid path without saving', async () => {
    validateGameRootMock.mockResolvedValue({ isOk: false, error: 'nope' });

    registerIpcHandlers();
    const result = await invokeHandlerFor(IpcChannels.setGameFolder)({}, 'C:\\bad');

    expect(saveSettingsMock).not.toHaveBeenCalled();
    expect(result).toEqual({ isOk: false, error: 'nope' });
  });
});

describe('detectGameFolders IPC handler', () => {
  it('maps found paths to their launcher labels', async () => {
    detectDefaultGameRootsMock.mockResolvedValue([
      'C:\\Nexon\\Library\\mabinogi\\appdata',
      'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Mabinogi\\appdata',
    ]);

    registerIpcHandlers();
    const result = await invokeHandlerFor(IpcChannels.detectGameFolders)({});

    expect(result).toEqual({
      found: [
        { path: 'C:\\Nexon\\Library\\mabinogi\\appdata', launcher: 'nexon' },
        {
          path: 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Mabinogi\\appdata',
          launcher: 'steam',
        },
      ],
    });
  });

  it('returns an empty list when no install is found', async () => {
    detectDefaultGameRootsMock.mockResolvedValue([]);

    registerIpcHandlers();
    const result = await invokeHandlerFor(IpcChannels.detectGameFolders)({});

    expect(result).toEqual({ found: [] });
  });
});

describe('installOrUpdate IPC handler', () => {
  const variant = { modId: 'cool-mod', size: 100 };

  beforeEach(() => {
    loadSettingsMock.mockResolvedValue({
      gameRootPath: 'C:\\game\\appdata',
      shouldIncludePrereleases: false,
    });
    isFeatureEnabledMock.mockReturnValue(false);
    validateGameRootMock.mockResolvedValue({ isOk: true });
    resolveGamePathsMock.mockReturnValue({
      root: 'C:\\game\\appdata',
      packageDir: 'C:\\game\\appdata\\package',
      disabledDir: 'C:\\game\\appdata\\package\\disabled',
      archivedDir: 'C:\\game\\appdata\\package\\archived',
    });
    getCatalogMock.mockResolvedValue({
      metadata: {},
      groups: [{ isMutuallyExclusive: false, variants: [variant] }],
    });
    // Simulate the downloader reporting progress mid-download.
    installOrUpdateModMock.mockImplementation(
      async (params: { onProgress?: (receivedBytes: number) => void }) => {
        params.onProgress?.(42);
      },
    );
  });

  it('streams download progress to a live renderer', async () => {
    const sender = { isDestroyed: vi.fn(() => false), send: vi.fn() };

    registerIpcHandlers();
    await invokeHandlerFor(IpcChannels.installOrUpdate)({ sender }, 'cool-mod');

    expect(sender.send).toHaveBeenCalledWith(IpcChannels.downloadProgress, {
      modId: 'cool-mod',
      receivedBytes: 42,
      totalBytes: 100,
    });
  });

  it('skips progress and still completes the install when the window is destroyed', async () => {
    const sender = {
      isDestroyed: vi.fn(() => true),
      send: vi.fn(() => {
        throw new TypeError('Object has been destroyed');
      }),
    };

    registerIpcHandlers();
    const result = await invokeHandlerFor(IpcChannels.installOrUpdate)({ sender }, 'cool-mod');

    expect(sender.send).not.toHaveBeenCalled();
    expect(reportErrorMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ catalog: { isAvailable: true } });
  });
});
