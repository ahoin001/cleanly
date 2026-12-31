import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { InstalledApp } from '../../shared/types';
import { winEnv } from './elevate';
import { plausibleInstallDir } from './logic/installDir';
import { decodeUserAssistName, lastRunFromHex } from './logic/userAssist';
import { psRows } from './ps';
import { regQuery, type RegKey } from './startup';
import { dirSize, isInside, samePath } from './walk';

interface RunResult {
  ok: boolean;
  stdout: string;
}

function run(file: string, args: string[], timeout = 15000): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      // On timeout execFile still hands back whatever was printed so far.
      resolve({ ok: !err, stdout: String(stdout ?? '') });
    });
  });
}

const shortHash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 16);

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/* ---------- Windows ---------- */

const UNINSTALL = 'Microsoft\\Windows\\CurrentVersion\\Uninstall';
const WIN_ROOTS = [
  `HKLM\\SOFTWARE\\${UNINSTALL}`,
  `HKLM\\SOFTWARE\\WOW6432Node\\${UNINSTALL}`,
  `HKCU\\Software\\${UNINSTALL}`,
];

/** What the registry says about one installed program. The renderer only ever sends ids. */
export interface WinEntry {
  /** full key path as reg.exe prints it: HKEY_LOCAL_MACHINE\SOFTWARE\...\Uninstall\Foo */
  keyPath: string;
  name: string;
  publisher?: string;
  /** InstallLocation as written by the installer; not yet checked for plausibility */
  location?: string;
  /** raw UninstallString */
  command?: string;
  displayIcon?: string;
}
export interface MacEntry {
  path: string;
  name: string;
  bundleId?: string;
}

/** A Microsoft Store (packaged) app. */
export interface StoreEntry {
  fullName: string;
  name: string;
  publisher?: string;
}

const winEntries = new Map<string, WinEntry>();
const storeEntries = new Map<string, StoreEntry>();
export const storeEntry = (id: string) => storeEntries.get(id);
const macEntries = new Map<string, MacEntry>();

export const winEntry = (id: string) => winEntries.get(id);
export const macEntry = (id: string) => macEntries.get(id);

function str(key: RegKey, name: string): string | undefined {
  const v = key.values.get(name)?.data.trim();
  return v ? v : undefined;
}

function dword(key: RegKey, name: string): number | undefined {
  const v = key.values.get(name);
  if (!v || !/^REG_(D|Q)WORD$/.test(v.type)) return undefined;
  const n = parseInt(v.data, 16);
  return Number.isFinite(n) ? n : undefined;
}

function parseInstallDate(s?: string): number | undefined {
  const m = s && /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (!m) return undefined;
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Number.isFinite(t) && t > 0 ? t : undefined;
}

function expandEnv(p: string): string {
  return p.replace(/%([^%]+)%/g, (whole, name: string) => {
    const key = Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase());
    return (key && process.env[key]) || whole;
  });
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isFile();
  } catch {
    return false;
  }
}

/** `"C:\X\x.exe",0` -> `C:\X\x.exe`; DLL icons are skipped because only their generic icon can be shown. */
async function fromDisplayIcon(raw?: string): Promise<string | undefined> {
  if (!raw) return undefined;
  let p = raw.trim().replace(/,\s*-?\d+$/, '').trim();
  const quoted = /^"([^"]+)"$/.exec(p);
  if (quoted) p = quoted[1].trim();
  p = expandEnv(p);
  if (!/^[a-zA-Z]:\\/.test(p) || !/\.(exe|ico|png)$/i.test(p)) return undefined;
  return (await isFile(p)) ? p : undefined;
}

const NOT_MAIN_EXE = /unins|uninst|setup|install|update|crash|helper|elevat|notif|squirrel|reporter|launcher_?stub|vcredist|dotnet/i;
const GENERIC_WORDS = new Set([
  'microsoft', 'windows', 'runtime', 'redistributable', 'tools', 'update', 'driver', 'support', 'software', 'edition',
  'version', 'application', 'desktop', 'client', 'the', 'for', 'and', 'x64', 'x86', 'bit', 'app', 'service', 'services',
]);
const squash = (s: string) =>s.toLowerCase().replace(/[^a-z0-9]/g, '');

async function exesIn(dir: string): Promise<{ file: string; size: number }[]> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: { file: string; size: number }[] = [];
  for (const e of entries) {
    if (!e.isFile() || !/\.exe$/i.test(e.name) || NOT_MAIN_EXE.test(e.name)) continue;
    const file = path.join(dir, e.name);
    try {
      out.push({ file, size: (await fs.stat(file)).size });
    } catch {
      // vanished or unreadable
    }
  }
  return out;
}

/** The app's own exe in its install folder (or one level below), matched by name, largest first. */
async function mainExe(location: string | undefined, appName: string): Promise<string | undefined> {
  if (!location || !/^[a-zA-Z]:\\/.test(location)) return undefined;
  const dir = path.resolve(location);
  const top = await exesIn(dir);
  let all = top;
  if (path.parse(dir).root !== dir) {
    try {
      const subs = (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).slice(0, 12);
      for (const s of subs) all = all.concat(await exesIn(path.join(dir, s.name)));
    } catch {
      // top level only
    }
  }
  const words = appName.split(/[\s\-_.()]+/).map(squash).filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !GENERIC_WORDS.has(w));
  const full = squash(appName);
  const matches = all.filter(({ file }) => {
    const base = squash(path.basename(file, path.extname(file)));
    if (base.length < 3) return false;
    return full.includes(base) || (full.length >= 3 && base.includes(full)) || words.some((w) => base.includes(w));
  });
  const pick = (list: typeof all) => list.sort((a, b) => b.size - a.size)[0]?.file;
  if (matches.length) return pick(matches);
  return top.length === 1 ? top[0].file : undefined;
}

async function listWindows(): Promise<InstalledApp[]> {
  const fresh = new Map<string, WinEntry>();
  const byKey = new Map<string, { app: InstalledApp; command?: string; displayIcon?: string; keyPath: string; score: number }>();
  const all = await Promise.all(WIN_ROOTS.map((root) => regQuery(root, true)));
  for (const key of all.flat()) {
    const name = str(key, 'DisplayName');
    if (!name) continue;
    if (dword(key, 'SystemComponent') === 1) continue;
    if (str(key, 'ParentKeyName')) continue;
    const release = str(key, 'ReleaseType');
    if (release && /update|hotfix/i.test(release)) continue;

    const command = str(key, 'UninstallString') ?? str(key, 'QuietUninstallString');
    const kb = dword(key, 'EstimatedSize');
    const location = str(key, 'InstallLocation')?.replace(/^"|"$/g, '');
    const app: InstalledApp = {
      id: `win:${shortHash(key.path.toLowerCase())}`,
      name,
      version: str(key, 'DisplayVersion'),
      publisher: str(key, 'Publisher'),
      size: kb ? kb * 1024 : undefined,
      installed: parseInstallDate(str(key, 'InstallDate')),
      path: location,
      canUninstall: Boolean(command) && dword(key, 'NoRemove') !== 1,
    };
    const score = (app.size ? 2 : 0) + (command ? 4 : 0) + (app.publisher ? 1 : 0);
    const dedupe = `${name.toLowerCase()}|${app.version ?? ''}`;
    const prev = byKey.get(dedupe);
    if (!prev || score > prev.score) byKey.set(dedupe, { app, command, displayIcon: str(key, 'DisplayIcon'), keyPath: key.path, score });
  }
  const entries = [...byKey.values()];
  await mapLimit(entries, 8, async (e) => {
    try {
      e.app.iconPath = (await fromDisplayIcon(e.displayIcon)) ?? (await mainExe(e.app.path, e.app.name));
    } catch {
      e.app.iconPath = undefined;
    }
  });
  // The registry size is optional and many installers leave it out: measure the install folder instead.
  const ctx = { platform: 'win32' as const, home: os.homedir(), systemRoot: winEnv().systemRoot, programDirs: [...winEnv().programFiles, winEnv().programData] };
  const lastRuns = await userAssistRuns();
  await mapLimit(entries, 4, async (e) => {
    const dir = e.app.path && plausibleInstallDir(e.app.path, ctx) ? path.resolve(e.app.path) : undefined;
    if (dir && !e.app.size) {
      const measured = await dirSize(dir, { maxEntries: 150_000 }).catch(() => 0);
      if (measured > 0) e.app.size = measured;
    }
    if (dir) {
      let last = 0;
      for (const [exe, at] of lastRuns) if (at > last && isInside(dir, exe)) last = at;
      if (last > 0) e.app.lastUsed = last;
    }
  });
  const apps: InstalledApp[] = [];
  for (const { app, command, displayIcon, keyPath } of entries) {
    fresh.set(app.id, { keyPath, name: app.name, publisher: app.publisher, location: app.path, command: app.canUninstall ? command : undefined, displayIcon });
    apps.push(app);
  }
  // swap in one step so a lookup during a refresh never sees an empty table
  winEntries.clear();
  for (const [k, v] of fresh) winEntries.set(k, v);
  return apps;
}

/** When each program was last started from Explorer, by full exe path. Empty when Windows keeps no record. */
async function userAssistRuns(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    const keys = await regQuery('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UserAssist', true);
    for (const key of keys) {
      if (!/\\Count$/i.test(key.path)) continue;
      for (const [name, v] of key.values) {
        if (v.type !== 'REG_BINARY') continue;
        const decoded = decodeUserAssistName(name);
        const at = decoded ? lastRunFromHex(v.data) : null;
        if (!decoded || !at) continue;
        const exe = path.resolve(expandEnv(decoded));
        if (at > (out.get(exe) ?? 0)) out.set(exe, at);
      }
    }
  } catch {
    // no record: "last used" stays empty
  }
  return out;
}

/** Microsoft Store apps the user installed (frameworks and Windows' own parts are left out). */
async function listStore(): Promise<InstalledApp[]> {
  const rows = await psRows<{ Name?: unknown; PackageFullName?: unknown; Publisher?: unknown; Version?: unknown; InstallLocation?: unknown; Display?: unknown }>(
    "Get-AppxPackage | Where-Object { -not $_.IsFramework -and -not $_.IsResourcePackage -and $_.SignatureKind -eq 'Store' -and -not $_.NonRemovable } | ForEach-Object { " +
      "$d = $null; try { $d = (Get-AppxPackageManifest $_).Package.Properties.DisplayName } catch {}; " +
      "[pscustomobject]@{ Name=$_.Name; PackageFullName=$_.PackageFullName; Publisher=$_.Publisher; Version=\"$($_.Version)\"; InstallLocation=$_.InstallLocation; Display=$d } } | ConvertTo-Json -Compress",
    60_000,
  );
  const fresh = new Map<string, StoreEntry>();
  const apps: InstalledApp[] = [];
  await mapLimit(rows, 4, async (r) => {
    if (typeof r.Name !== 'string' || typeof r.PackageFullName !== 'string') return;
    // names that were never translated ("ms-resource:AppName") fall back to the package name's last part
    const display = typeof r.Display === 'string' && r.Display && !/^ms-resource:/i.test(r.Display) ? r.Display : r.Name.split('.').pop() || r.Name;
    const publisher = typeof r.Publisher === 'string' ? /CN=([^,]+)/.exec(r.Publisher)?.[1] : undefined;
    const location = typeof r.InstallLocation === 'string' && r.InstallLocation ? r.InstallLocation : undefined;
    const id = `store:${shortHash(r.Name.toLowerCase())}`;
    const size = location ? await dirSize(location, { maxEntries: 150_000 }).catch(() => 0) : 0;
    fresh.set(id, { fullName: r.PackageFullName, name: display, publisher });
    apps.push({ id, name: display, version: typeof r.Version === 'string' ? r.Version : undefined, publisher, size: size || undefined, store: true, canUninstall: true });
  });
  storeEntries.clear();
  for (const [k, v] of fresh) storeEntries.set(k, v);
  return apps;
}

/* ---------- macOS ---------- */

interface MacBundle {
  path: string;
  name: string;
  bundleId?: string;
  version?: string;
}

async function findAppBundles(): Promise<string[]> {
  const roots = ['/Applications', path.join(os.homedir(), 'Applications')];
  const found: string[] = [];
  for (const root of roots) {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const full = path.join(root, e.name);
      if (e.name.endsWith('.app')) {
        found.push(full);
        continue;
      }
      // Vendors often nest apps one level down, e.g. /Applications/Adobe Photoshop 2025/Adobe Photoshop 2025.app.
      if (e.name === 'Utilities') continue;
      try {
        for (const sub of await fs.readdir(full, { withFileTypes: true })) {
          if (sub.isDirectory() && sub.name.endsWith('.app')) found.push(path.join(full, sub.name));
        }
      } catch {
        // Unreadable folder: skip.
      }
    }
  }
  return found;
}

async function readBundle(appPath: string): Promise<MacBundle> {
  const fallback = path.basename(appPath, '.app');
  const res = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(appPath, 'Contents', 'Info.plist')], 8000);
  if (!res.ok) return { path: appPath, name: fallback };
  try {
    const info = JSON.parse(res.stdout) as Record<string, unknown>;
    const s = (k: string) => (typeof info[k] === 'string' && info[k] ? (info[k] as string) : undefined);
    return {
      path: appPath,
      name: s('CFBundleDisplayName') ?? fallback,
      bundleId: s('CFBundleIdentifier'),
      version: s('CFBundleShortVersionString') ?? s('CFBundleVersion'),
    };
  } catch {
    return { path: appPath, name: fallback };
  }
}

async function duSizes(paths: string[]): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  const chunks: string[][] = [];
  for (let i = 0; i < paths.length; i += 25) chunks.push(paths.slice(i, i + 25));
  await mapLimit(chunks, 3, async (chunk) => {
    const res = await run('/usr/bin/du', ['-sk', ...chunk], 45000);
    for (const line of res.stdout.split('\n')) {
      const m = /^(\d+)\t(.+)$/.exec(line);
      if (m) sizes.set(m[2], Number(m[1]) * 1024);
    }
  });
  return sizes;
}

async function lastUsedDates(paths: string[]): Promise<Map<string, number>> {
  const dates = new Map<string, number>();
  const chunks: string[][] = [];
  for (let i = 0; i < paths.length; i += 50) chunks.push(paths.slice(i, i + 50));
  await mapLimit(chunks, 2, async (chunk) => {
    const res = await run('/usr/bin/mdls', ['-raw', '-name', 'kMDItemLastUsedDate', ...chunk], 20000);
    // With several files and -raw, mdls separates the values with NUL.
    const values = res.stdout.split('\0');
    if (values.length < chunk.length) return;
    chunk.forEach((p, i) => {
      // "2025-03-14 09:26:53 +0000"
      const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/.exec(values[i]?.trim() ?? '');
      if (!m) return;
      const t = Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`);
      if (Number.isFinite(t)) dates.set(p, t);
    });
  });
  return dates;
}

async function listMac(): Promise<InstalledApp[]> {
  macEntries.clear();
  const bundlePaths = await findAppBundles();
  const [bundles, sizes, used] = await Promise.all([
    mapLimit(bundlePaths, 8, readBundle),
    duSizes(bundlePaths),
    lastUsedDates(bundlePaths),
  ]);
  const apps: InstalledApp[] = [];
  for (const b of bundles) {
    const isApple = (b.bundleId ?? '').startsWith('com.apple.');
    const id = `mac:${shortHash(b.path)}`;
    let installed: number | undefined;
    try {
      installed = Math.round((await fs.stat(b.path)).birthtimeMs) || undefined;
    } catch {
      installed = undefined;
    }
    if (!isApple) macEntries.set(id, { path: b.path, name: b.name, bundleId: b.bundleId });
    apps.push({
      id,
      name: b.name,
      version: b.version,
      publisher: isApple ? 'Apple' : undefined,
      size: sizes.get(b.path),
      installed,
      lastUsed: used.get(b.path),
      path: b.path,
      iconPath: b.path,
      canUninstall: !isApple,
    });
  }
  return apps;
}

export function isAllowedAppPath(p: string): boolean {
  const roots = ['/Applications/', path.join(os.homedir(), 'Applications') + '/'];
  const resolved = path.resolve(p);
  return resolved.endsWith('.app') && roots.some((r) => resolved.startsWith(r)) && !resolved.startsWith('/System/');
}

/* ---------- Public API ---------- */

let lastApps: InstalledApp[] | null = null;
let listing: Promise<InstalledApp[]> | null = null;

export function listApps(): Promise<InstalledApp[]> {
  // one listing at a time: a second caller gets the same answer
  listing ??= (async () => {
    let apps: InstalledApp[] = [];
    try {
      if (process.platform === 'win32') {
        const [classic, store] = await Promise.all([listWindows(), listStore().catch(() => [])]);
        apps = [...classic, ...store];
      } else if (process.platform === 'darwin') apps = await listMac();
    } catch {
      apps = [];
    }
    lastApps = apps.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return lastApps;
  })().finally(() => {
    listing = null;
  });
  return listing;
}

/** Finds the installed app whose folder holds a path. Lists apps first when that has not happened yet. */
export async function appFinder(): Promise<(p: string) => { id: string; name: string } | undefined> {
  const apps = (lastApps ?? (await listApps().catch(() => []))).filter((a) => a.canUninstall && a.path && path.isAbsolute(a.path));
  const isWin = process.platform === 'win32';
  const ctx = isWin
    ? { platform: 'win32' as const, home: os.homedir(), systemRoot: winEnv().systemRoot, programDirs: [...winEnv().programFiles, winEnv().programData] }
    : { platform: process.platform === 'darwin' ? ('darwin' as const) : ('linux' as const), home: os.homedir() };
  const dirs = apps
    .filter((a) => !isWin || plausibleInstallDir(a.path, ctx))
    .map((a) => ({ dir: path.resolve(a.path!), id: a.id, name: a.name }))
    // the deepest folder wins, so a launcher does not claim the games inside it
    .sort((a, b) => b.dir.length - a.dir.length);
  return (p) => {
    const hit = dirs.find((d) => samePath(d.dir, p) || isInside(d.dir, p));
    return hit && { id: hit.id, name: hit.name };
  };
}
