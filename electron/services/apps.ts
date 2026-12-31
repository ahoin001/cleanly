import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { InstalledApp } from '../../shared/types';
import { regQuery, type RegKey } from './startup';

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

export async function listApps(): Promise<InstalledApp[]> {
  let apps: InstalledApp[] = [];
  try {
    if (process.platform === 'win32') apps = await listWindows();
    else if (process.platform === 'darwin') apps = await listMac();
  } catch {
    apps = [];
  }
  return apps.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}
