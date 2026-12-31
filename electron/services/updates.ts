import { app, shell } from 'electron';
import electronUpdater from 'electron-updater';
import type { UpdateState } from '../../shared/types';

/**
 * Updates come from this project's GitHub Releases (see `publish` in electron-builder.yml).
 * Nothing is downloaded until the user asks, and the installer's checksum from the release is verified before it runs.
 * Only the Windows installer build can replace itself: the portable exe and the unsigned macOS build are
 * told about a new version and sent to the download page instead.
 */

// created on first use: reading this property builds the platform's updater
const updater = () => electronUpdater.autoUpdater;
const RELEASES = 'https://github.com/ahoin001/cleanly/releases/latest';
const CHECK_EVERY = 6 * 60 * 60_000;

const selfUpdating = () => process.platform === 'win32' && !process.env.PORTABLE_EXECUTABLE_DIR;

let state: UpdateState = { status: 'idle', current: app.getVersion(), canInstall: false };
const set = (patch: Partial<UpdateState>) => {
  state = { ...state, ...patch };
};

let wired = false;
function wire(): void {
  if (wired) return;
  wired = true;
  const autoUpdater = updater();
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = null;
  autoUpdater.on('update-available', (info) => set({ status: 'available', version: info.version, canInstall: selfUpdating(), message: undefined }));
  autoUpdater.on('update-not-available', () => set({ status: 'none', version: undefined, checkedAt: Date.now(), message: undefined }));
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => set({ status: 'ready', version: info.version, percent: 100 }));
  autoUpdater.on('error', (err) => set({ status: 'error', message: friendly(err) }));
}

function friendly(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ERR_INTERNET|ERR_NETWORK|net::/i.test(text)) return 'Could not reach GitHub. Check your connection and try again.';
  if (/404|latest.*yml|Cannot find/i.test(text)) return 'No published release was found yet.';
  return 'The update check did not finish. Try again later.';
}

export const updateState = (): UpdateState => state;

export async function checkForUpdates(): Promise<UpdateState> {
  if (!app.isPackaged) {
    set({ status: 'unsupported', message: 'Updates are checked in the installed app, not in a development run.' });
    return state;
  }
  if (state.status === 'checking' || state.status === 'downloading' || state.status === 'ready') return state;
  wire();
  set({ status: 'checking', message: undefined });
  try {
    await updater().checkForUpdates();
    set({ checkedAt: Date.now() });
  } catch (err) {
    set({ status: 'error', message: friendly(err) });
  }
  return state;
}

/** Starts the download where the app can update itself; otherwise opens the download page. */
export async function downloadUpdate(): Promise<UpdateState> {
  if (state.status !== 'available') return state;
  if (!state.canInstall) {
    await shell.openExternal(RELEASES);
    return state;
  }
  set({ status: 'downloading', percent: 0 });
  // progress and the result arrive through the events above
  updater().downloadUpdate().catch((err) => set({ status: 'error', message: friendly(err) }));
  return state;
}

/** Closes Cleanly, runs the downloaded installer and starts the new version. */
export function installUpdate(): void {
  if (state.status !== 'ready') return;
  setImmediate(() => updater().quitAndInstall(false, true));
}

export function startUpdateChecks(): void {
  if (!app.isPackaged) return;
  setTimeout(() => void checkForUpdates(), 20_000).unref();
  setInterval(() => void checkForUpdates(), CHECK_EVERY).unref();
}
