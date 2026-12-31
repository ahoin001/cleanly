import './boot';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_METHODS,
  channelFor,
  PROGRESS_CHANNEL,
  type CleanlyApi,
  type ScanProgress,
  type SystemInfo,
  type Theme,
} from '../shared/types';
import { askAi } from './services/ai';
import { listApps } from './services/apps';
import { cancelTask, isRunning, withTask } from './services/cancel';
import { getDisk, listDisks } from './services/disk';
import { getFileIcons } from './services/icons';
import { addHistory, listHistory } from './services/history';
import { startScheduler } from './services/scheduler';
import { checkForUpdates, downloadUpdate, installUpdate, startUpdateChecks, updateState } from './services/updates';
import { saveSnapshot, spaceGrowth } from './services/snapshots';
import { openStorageSettings, runSystemTasks, systemTasks } from './services/systemCleanup';
import { closeApp, openTrash, removeLeftovers, runUninstaller, scanLeftovers, scanOrphans, undoHistory, uninstallPlan } from './services/uninstall';
import { scanDuplicates } from './services/duplicates';
import { sendFeedback } from './services/feedback';
import { cleanJunk, scanJunk } from './services/junk';
import { scanLargeFiles } from './services/largeFiles';
import { getProtection } from './services/protection';
import { getSettings, setApiKey, setSettings } from './services/settings';
import { scanFolder, scanSpaces } from './services/spaces';
import { listStartup, setStartup } from './services/startup';
import { createTipCheckout, getTipsProfile } from './services/tips';
import { trashPaths } from './services/trash';

const here = path.dirname(fileURLToPath(import.meta.url));
const devServer = process.env.VITE_DEV_SERVER_URL;
let win: BrowserWindow | null = null;

const progress = (p: ScanProgress) => win?.webContents.send(PROGRESS_CHANNEL, p);

// Window chrome per resolved theme: the paper colour behind the page and the Windows caption glyphs.
const CHROME = {
  light: { background: '#f2f3f6', symbol: '#3c4250' },
  dark: { background: '#161618', symbol: '#c7c7cc' },
} as const;
const chrome = () => CHROME[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'];

/** Follow the saved appearance; 'system' hands the choice back to the OS. The renderer's prefers-color-scheme follows too. */
function applyTheme(theme: Theme) {
  if (nativeTheme.themeSource !== theme) nativeTheme.themeSource = theme;
  syncChrome();
}

function syncChrome() {
  if (!win || win.isDestroyed()) return;
  const c = chrome();
  win.setBackgroundColor(c.background);
  if (process.platform !== 'darwin') win.setTitleBarOverlay({ color: '#00000000', symbolColor: c.symbol, height: 44 });
}

function systemInfo(): SystemInfo {
  const platform = process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux';
  return {
    platform,
    arch: process.arch,
    osVersion: typeof os.version === 'function' ? `${os.version()} (${os.release()})` : os.release(),
    appVersion: app.getVersion(),
    homeDir: os.homedir(),
  };
}

/** Only https links leave the app, and only into the user's default browser. */
function isSafeExternal(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

const indexHtml = path.join(here, '../dist/index.html');

/** Our own page only: any other local file:// page (e.g. a downloaded .html) must not reach the API. */
function isAppUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (devServer) return u.origin === new URL(devServer).origin;
    if (u.protocol !== 'file:') return false;
    const a = path.resolve(fileURLToPath(u));
    const b = path.resolve(indexHtml);
    return process.platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase();
  } catch {
    return false;
  }
}

/** Local absolute paths only. A UNC path (\\host\share) would make Explorer contact that host. */
function revealablePath(p: unknown): string {
  if (typeof p !== 'string' || p.length === 0 || p.length > 4096 || p.includes('\0')) throw new Error('That item cannot be shown');
  let abs = p;
  if (abs === '~' || abs.startsWith('~/') || abs.startsWith('~\\')) abs = path.join(os.homedir(), abs.slice(1));
  if (/^[\\/]{2}/.test(abs) || !path.isAbsolute(abs)) throw new Error('That item cannot be shown');
  if (process.platform === 'win32' && !/^[a-zA-Z]:[\\/]/.test(abs)) throw new Error('That item cannot be shown');
  return path.resolve(abs);
}

type Handlers = Omit<CleanlyApi, 'onProgress'>;

const handlers: Handlers = {
  system: async () => systemInfo(),
  disk: () => getDisk(),
  disks: () => listDisks(),
  fileIcons: (paths) => getFileIcons(paths),
  scanJunk: () => withTask('junk', (signal) => scanJunk(progress, signal)),
  cleanJunk: async (ids, skip) => {
    const res = await cleanJunk(ids, progress, skip);
    const n = Array.isArray(ids) ? ids.length : 0;
    await addHistory({ kind: 'clean', title: `Cleanup of ${n} ${n === 1 ? 'category' : 'categories'}`, freed: res.freed, trashed: res.trashed, removed: res.removed, items: res.skipped });
    return res;
  },
  scanSpaces: async (root) => {
    const tree = await withTask('spaces', (signal) => scanSpaces(progress, root, signal));
    await saveSnapshot(root, tree);
    return tree;
  },
  spaceGrowth: (root) => spaceGrowth(root),
  scanFolder: (dir) => withTask('spaces', (signal) => scanFolder(dir, progress, signal)),
  scanLargeFiles: (minBytes) => withTask('large', (signal) => scanLargeFiles(minBytes, progress, signal)),
  scanDuplicates: () => withTask('dupes', (signal) => scanDuplicates(progress, signal)),
  trashPaths: async (paths) => {
    const res = await trashPaths(paths);
    const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [];
    await addHistory({ kind: 'trash', title: `${res.removed} ${res.removed === 1 ? 'item' : 'items'} moved to the Trash`, freed: 0, trashed: res.trashed, removed: res.removed, items: res.failed === 0 ? list : [] });
    return res;
  },
  revealPath: async (p) => {
    shell.showItemInFolder(revealablePath(p));
  },
  startupItems: () => listStartup(),
  setStartupItem: (id, enabled) => setStartup(id, enabled),
  installedApps: () => listApps(),
  uninstallPlan: (id) => uninstallPlan(id),
  closeApp: (id) => closeApp(id),
  runUninstaller: async (id) => {
    const res = await runUninstaller(id, progress);
    if (res.status === 'removed') await addHistory({ kind: 'uninstall', title: res.message, freed: 0, trashed: 0, removed: 1, items: [] });
    return res;
  },
  scanLeftovers: (ids, mode) => withTask('leftovers', (signal) => scanLeftovers(ids, mode, progress, signal)),
  removeLeftovers: (ids) => removeLeftovers(ids, progress),
  scanOrphans: () => withTask('leftovers', (signal) => scanOrphans(progress, signal)),
  systemTasks: () => systemTasks(),
  runSystemTasks: (ids) => runSystemTasks(ids, progress),
  openStorageSettings: () => openStorageSettings(),
  history: () => listHistory(),
  undoHistory: (id) => undoHistory(id),
  openTrash: () => openTrash(),
  updateState: async () => updateState(),
  checkForUpdates: () => checkForUpdates(),
  downloadUpdate: () => downloadUpdate(),
  installUpdate: async () => installUpdate(),
  protection: () => getProtection(),
  getSettings: () => getSettings(),
  setSettings: async (patch) => {
    const next = await setSettings(patch);
    applyTheme(next.theme);
    return next;
  },
  setApiKey: (provider, key) => setApiKey(provider, key),
  askAi: (question, context) => askAi(question, context),
  tipsProfile: () => getTipsProfile(),
  startTip: async (req) => {
    const checkout = await createTipCheckout(req);
    if (isSafeExternal(checkout.url)) await shell.openExternal(checkout.url);
    return checkout;
  },
  sendFeedback: (payload) => sendFeedback(payload, systemInfo()),
  openExternal: async (url) => {
    if (isSafeExternal(url)) await shell.openExternal(url);
  },
  cancelScan: async (task) => cancelTask(task),
  pickFolder: async () => {
    if (!win) return null;
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Choose a folder' });
    return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
  },
};

function registerIpc() {
  for (const method of API_METHODS) {
    ipcMain.handle(channelFor(method), (event, ...args: unknown[]) => {
      // Only our own renderer may call into the main process.
      const from = event.senderFrame?.url ?? '';
      if (!isAppUrl(from)) throw new Error('Blocked IPC from an untrusted frame');
      const fn = handlers[method] as (...a: unknown[]) => unknown;
      return fn(...args);
    });
  }
}

function createWindow() {
  const isMac = process.platform === 'darwin';
  win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 1120,
    minHeight: 740,
    show: false,
    backgroundColor: chrome().background,
    title: 'Cleanly',
    titleBarStyle: 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 20, y: 16 } }
      : { titleBarOverlay: { color: '#00000000', symbolColor: chrome().symbol, height: 44 } }),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => {
    win = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternal(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    if (isSafeExternal(url)) void shell.openExternal(url);
  });

  if (devServer) void win.loadURL(devServer);
  else void win.loadFile(indexHtml);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(async () => {
    // before the first window, so it opens in the right colours without a flash
    const saved = await getSettings().catch(() => null);
    nativeTheme.themeSource = saved?.theme ?? 'system';
    nativeTheme.on('updated', syncChrome);
    registerIpc();
    createWindow();
    startUpdateChecks();
    startScheduler(
      () => {
        if (!win) createWindow();
        else {
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
        }
      },
      () => isRunning('junk'),
    );
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
