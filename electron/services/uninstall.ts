import { shell } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CleanResult, Leftover, LeftoverKind, RemovalResult, ScanProgress, UninstallMode, UninstallOutcome, UninstallPlan } from '../../shared/types';
import { isAllowedAppPath, listApps, macEntry, storeEntry, winEntry } from './apps';
import { stopIfCancelled } from './cancel';
import { backupRoot, runElevatedOps, runMacAdminOps, winEnv, type MacAdminOp } from './elevate';
import { exclusionList, holdsExcluded, isExcluded } from './exclusions';
import { addHistory, historyBackups, markUndone } from './history';
import { parseUninstallCommand, type UninstallCommand } from './logic/command';
import type { ElevatedOp } from './logic/elevated';
import { plausibleInstallDir, type DirContext } from './logic/installDir';
import { CONFIDENCE_RANK, scoreLeftover, type AppIdentity, type AppRef, type Candidate } from './logic/leftovers';
import { publisherTokens, squash } from './logic/names';
import { orphanVerdict, type OrphanBase } from './logic/orphans';
import { ps, psLiteral, psRows, run, sys32 } from './ps';
import { regQuery } from './startup';
import { trashPaths } from './trash';
import { dirSize, displayPath, isInside, localAppData, mapLimit, roamingAppData, samePath, walk } from './walk';

type Progress = (p: ScanProgress) => void;

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const home = () => os.homedir();
const sha = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 20);

/* ---------- what we know about an app, recorded before anything is removed ---------- */

interface Recorded extends AppIdentity {
  /** Windows: the app's uninstall registry key */
  registryKey?: string;
  command?: UninstallCommand | null;
  /** macOS: the .app bundle */
  appPath?: string;
  /** Microsoft Store package */
  storeFullName?: string;
}

const recorded = new Map<string, Recorded>();

function expandEnv(p: string): string {
  return p.replace(/%([^%]+)%/g, (whole, name: string) => {
    const key = Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase());
    return (key && process.env[key]) || whole;
  });
}

function dirContext(): DirContext {
  const env = isWin ? winEnv() : null;
  return {
    platform: isWin ? 'win32' : isMac ? 'darwin' : 'linux',
    home: home(),
    systemRoot: env?.systemRoot,
    programDirs: env ? [...env.programFiles, env.programData] : undefined,
  };
}

/** Folders that hold installers' own bookkeeping, not the app. An uninstaller living there says nothing about the app's folder. */
const NOT_APP_DIR = /[\\/](package cache|installshield installation information|temp|tmp|downloaded installations|installer|uninstall information)([\\/]|$)/i;

async function exeNamesIn(dir: string | undefined): Promise<string[]> {
  if (!dir) return [];
  const out = new Set<string>();
  const scan = async (d: string, deeper: boolean) => {
    let list;
    try {
      list = await fs.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      if (out.size >= 60) return;
      if (e.isFile() && /\.exe$/i.test(e.name)) out.add(e.name.toLowerCase());
      else if (deeper && e.isDirectory()) await scan(path.join(d, e.name), false);
    }
  };
  await scan(dir, true);
  return [...out];
}

async function record(id: unknown): Promise<Recorded> {
  if (typeof id !== 'string' || id.length > 200) throw new Error('Invalid request');
  let win = isWin ? winEntry(id) : undefined;
  let mac = isMac ? macEntry(id) : undefined;
  let store = isWin ? storeEntry(id) : undefined;
  if (!win && !mac && !store) {
    await listApps();
    win = isWin ? winEntry(id) : undefined;
    mac = isMac ? macEntry(id) : undefined;
    store = isWin ? storeEntry(id) : undefined;
  }
  // Once an app is gone it drops out of the list; what we recorded earlier is all that is left to go on.
  const before = recorded.get(id);
  if (!win && !mac && !store) {
    if (before) return before;
    throw new Error('That app is no longer installed');
  }

  let rec: Recorded;
  if (store) {
    rec = { id, name: store.name, publisher: store.publisher, exeNames: [], storeFullName: store.fullName };
  } else if (win) {
    const ctx = dirContext();
    const command = win.command ? parseUninstallCommand(expandEnv(win.command), existsSync) : null;
    const candidates = [
      win.location ? expandEnv(win.location) : undefined,
      command?.kind === 'exe' && !NOT_APP_DIR.test(command.file) ? path.dirname(command.file) : undefined,
    ];
    const installDir = candidates.find((d) => plausibleInstallDir(d, ctx));
    rec = {
      id,
      name: win.name,
      publisher: win.publisher,
      installDir: installDir ? path.resolve(installDir) : undefined,
      exeNames: await exeNamesIn(installDir),
      registryKey: win.keyPath,
      command,
    };
  } else {
    const m = mac!;
    rec = { id, name: m.name, bundleId: m.bundleId, installDir: m.path, exeNames: [], appPath: m.path };
  }
  recorded.set(id, rec);
  return rec;
}

/* ---------- running programs ---------- */

interface Proc {
  pid: number;
  name: string;
}

async function runningProcs(rec: Recorded): Promise<Proc[]> {
  if (isWin) {
    if (!rec.installDir) return [];
    const rows = await psRows<{ Id?: unknown; ProcessName?: unknown; Path?: unknown }>(
      'Get-Process | Where-Object { $_.Path } | Select-Object Id,ProcessName,Path | ConvertTo-Json -Compress',
      15_000,
    );
    return rows
      .filter((r) => typeof r.Path === 'string' && isInside(rec.installDir!, r.Path) && Number(r.Id) !== process.pid)
      .map((r) => ({ pid: Number(r.Id), name: String(r.ProcessName ?? 'program') }))
      .filter((p) => Number.isInteger(p.pid) && p.pid > 4);
  }
  if (isMac && rec.appPath) {
    const res = await run('/usr/bin/pgrep', ['-f', `${rec.appPath}/Contents/`], 8000);
    return res.stdout
      .split('\n')
      .map((l) => Number(l.trim()))
      .filter((n) => Number.isInteger(n) && n > 1 && n !== process.pid)
      .map((pid) => ({ pid, name: rec.name }));
  }
  return [];
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function uninstallPlan(id: unknown): Promise<UninstallPlan> {
  const rec = await record(id);
  const cmd = rec.command;
  const hasUninstaller = rec.storeFullName || rec.appPath ? true : !!cmd && (cmd.kind === 'msi' || existsSync(cmd.file));
  return { id: rec.id, name: rec.name, installDir: rec.installDir, running: await runningProcs(rec), hasUninstaller };
}

/** Asks the app's programs to close, and ends the ones that do not within a few seconds. */
export async function closeApp(id: unknown): Promise<{ ok: boolean; message: string }> {
  const rec = await record(id);
  let procs = await runningProcs(rec);
  if (procs.length === 0) return { ok: true, message: `${rec.name} is not running` };
  if (isWin) {
    const taskkill = sys32('taskkill.exe');
    for (const p of procs) await run(taskkill, ['/PID', String(p.pid)], 8000);
    for (let i = 0; i < 4 && procs.length > 0; i++) {
      await sleep(1000);
      procs = await runningProcs(rec);
    }
    for (const p of procs) await run(taskkill, ['/F', '/T', '/PID', String(p.pid)], 8000);
  } else if (isMac) {
    if (rec.bundleId && /^[A-Za-z0-9._-]+$/.test(rec.bundleId)) {
      await run('/usr/bin/osascript', ['-e', `tell application id "${rec.bundleId}" to quit`], 8000);
    }
    for (let i = 0; i < 4 && procs.length > 0; i++) {
      await sleep(1000);
      procs = await runningProcs(rec);
    }
    for (const p of procs) {
      try {
        process.kill(p.pid, 'SIGTERM');
      } catch {
        // already gone, or not ours to end
      }
    }
  }
  await sleep(800);
  const left = await runningProcs(rec);
  return left.length === 0
    ? { ok: true, message: `${rec.name} was closed` }
    : { ok: false, message: `${rec.name} is still running. Close it yourself, then continue` };
}

/* ---------- the app's own uninstaller ---------- */

const UAC_CANCELLED = 1223;

async function keyExists(key: string): Promise<boolean> {
  const res = await run(sys32('reg.exe'), ['query', key], 10_000);
  return res.ok;
}

async function runWindowsUninstaller(rec: Recorded, progress: Progress): Promise<UninstallOutcome> {
  const cmd = rec.command;
  if (!cmd) return { status: 'missing', message: `${rec.name} has no uninstaller` };
  const file = cmd.kind === 'msi' ? sys32('msiexec.exe') : cmd.file;
  if (cmd.kind !== 'msi' && !existsSync(file)) {
    return { status: 'missing', message: `The uninstaller for ${rec.name} is missing from the disk` };
  }
  progress({ task: 'uninstall', phase: `Waiting for ${rec.name}'s uninstaller`, done: 0, total: 0 });
  // Start-Process goes through the shell, so an uninstaller that needs admin rights shows the Windows prompt
  // (a plain spawn would just fail), and -Wait also waits for the copy many uninstallers relaunch from Temp.
  const params = [`FilePath=${psLiteral(file)}`, 'Wait=$true', 'PassThru=$true'];
  if (cmd.args) params.push(`ArgumentList=${psLiteral(cmd.args)}`);
  if (cmd.kind !== 'msi') params.push(`WorkingDirectory=${psLiteral(path.dirname(file))}`);
  const script = `try { $a=@{${params.join(';')}}; $null = Start-Process @a; exit 0 } catch { exit ${UAC_CANCELLED} }`;
  const res = await ps(script, 2 * 60 * 60_000);
  if (res.code === UAC_CANCELLED) return { status: 'not-removed', message: `The uninstaller for ${rec.name} could not start, or permission was not given` };

  // The uninstall entry disappearing is what "done" means; give slow uninstallers a moment to write it.
  if (rec.registryKey) {
    for (let i = 0; i < 10; i++) {
      if (!(await keyExists(rec.registryKey))) return { status: 'removed', message: `${rec.name} was uninstalled` };
      await sleep(1500);
    }
    return { status: 'not-removed', message: `${rec.name} is still installed. Its uninstaller was closed or did not finish` };
  }
  return { status: 'removed', message: `${rec.name}'s uninstaller finished` };
}

async function removeStoreApp(rec: Recorded, progress: Progress): Promise<UninstallOutcome> {
  const full = rec.storeFullName!;
  if (!/^[A-Za-z0-9._~-]{5,300}$/.test(full)) return { status: 'failed', message: 'This app cannot be removed from Cleanly' };
  progress({ task: 'uninstall', phase: `Removing ${rec.name}`, done: 0, total: 0 });
  const res = await ps(`try { Remove-AppxPackage -Package ${psLiteral(full)} -ErrorAction Stop; exit 0 } catch { exit 1 }`, 5 * 60_000);
  return res.ok
    ? { status: 'removed', message: `${rec.name} was uninstalled` }
    : { status: 'failed', message: `Windows did not remove ${rec.name}` };
}

export async function runUninstaller(id: unknown, progress: Progress): Promise<UninstallOutcome> {
  const rec = await record(id);
  if (isWin) return rec.storeFullName ? removeStoreApp(rec, progress) : runWindowsUninstaller(rec, progress);
  if (isMac) {
    const appPath = rec.appPath;
    if (!appPath || !isAllowedAppPath(appPath)) return { status: 'failed', message: 'This app cannot be removed from Cleanly' };
    try {
      await fs.lstat(appPath);
    } catch {
      return { status: 'removed', message: `${rec.name} is already gone` };
    }
    try {
      await shell.trashItem(appPath);
      return { status: 'removed', message: `${rec.name} was moved to the Trash` };
    } catch {
      return { status: 'failed', message: 'macOS needs your permission. Drag the app to the Trash in Finder' };
    }
  }
  return { status: 'failed', message: 'Uninstalling is not supported on this system' };
}

/* ---------- leftovers: finding ---------- */

interface Found {
  leftover: Leftover;
  path: string;
  kind: LeftoverKind;
  /** startup value */
  value?: { key: string; name: string; type: string; data: string };
  task?: { path: string; name: string };
  service?: string;
  pkg?: string;
}

/** The last scan. removeLeftovers only acts on ids found here, never on anything the interface describes. */
let found = new Map<string, Found>();

async function realDirs(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

interface Pool {
  /** base folder -> names of the real folders directly inside */
  folders: Map<string, string[]>;
  /** loose files in base folders (macOS preference files and the like) */
  files: Map<string, string[]>;
  regRoots: Map<string, string[]>;
  shortcuts: Candidate[];
  startup: (Candidate & { value: NonNullable<Found['value']> })[];
  tasks: (Candidate & { task: NonNullable<Found['task']> })[];
  services: (Candidate & { service: string })[];
  receipts: string[];
}

const WIN_RUN_KEYS = [
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run',
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run',
];
const WIN_REG_ROOTS = ['HKEY_CURRENT_USER\\Software', 'HKEY_LOCAL_MACHINE\\SOFTWARE', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node'];

async function lnkFiles(dir: string, depth: number, out: string[]): Promise<void> {
  let list;
  try {
    list = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of list) {
    if (out.length >= 3000) return;
    const full = path.join(dir, e.name);
    if (e.isFile() && /\.lnk$/i.test(e.name)) out.push(full);
    else if (e.isDirectory() && depth > 1) await lnkFiles(full, depth - 1, out);
  }
}

async function subKeys(root: string): Promise<string[]> {
  const prefix = `${root.toLowerCase()}\\`;
  return (await regQuery(root))
    .map((k) => k.path)
    .filter((p) => p.toLowerCase().startsWith(prefix) && !p.slice(prefix.length).includes('\\'))
    .map((p) => p.slice(prefix.length));
}

function winBases(): { user: string[]; system: string[] } {
  const env = winEnv();
  const L = localAppData();
  return {
    user: [L, path.join(home(), 'AppData', 'LocalLow'), roamingAppData(), path.join(L, 'Programs')],
    system: [env.programData, ...env.programFiles],
  };
}

async function winPool(mode: UninstallMode): Promise<Pool> {
  const pool: Pool = { folders: new Map(), files: new Map(), regRoots: new Map(), shortcuts: [], startup: [], tasks: [], services: [], receipts: [] };
  const bases = winBases();
  for (const b of mode === 'reset' ? bases.user.slice(0, 3) : [...bases.user, ...bases.system]) pool.folders.set(b, await realDirs(b));
  if (mode === 'reset') return pool;

  for (const root of WIN_REG_ROOTS) pool.regRoots.set(root, await subKeys(root));

  const env = winEnv();
  const menu = path.join('Microsoft', 'Windows', 'Start Menu', 'Programs');
  const links: string[] = [];
  await lnkFiles(path.join(roamingAppData(), menu), 4, links);
  await lnkFiles(path.join(env.programData, menu), 4, links);
  await lnkFiles(path.join(home(), 'Desktop'), 1, links);
  await lnkFiles(path.join(env.publicDir, 'Desktop'), 1, links);
  for (const full of links) {
    try {
      const link = shell.readShortcutLink(full);
      if (link.target) pool.shortcuts.push({ kind: 'shortcut', path: full, name: path.basename(full), target: link.args ? `"${link.target}" ${link.args}` : `"${link.target}"` });
    } catch {
      // not a readable shortcut
    }
  }

  for (const key of WIN_RUN_KEYS) {
    const [k] = await regQuery(key);
    for (const [name, v] of k?.values ?? []) {
      if (!v.data || !/^REG_(EXPAND_)?SZ$/.test(v.type)) continue;
      pool.startup.push({ kind: 'startup', path: `${key}\\${name}`, name, target: expandEnv(v.data), value: { key, name, type: v.type, data: v.data } });
    }
  }

  const [tasks, services] = await Promise.all([
    psRows<{ Path?: unknown; Name?: unknown; Exec?: unknown }>(
      "Get-ScheduledTask | Where-Object { $_.TaskPath -notlike '\\Microsoft\\*' } | ForEach-Object { [pscustomobject]@{ Path=$_.TaskPath; Name=$_.TaskName; Exec=(@($_.Actions | ForEach-Object { \"$($_.Execute) $($_.Arguments)\" }) -join ' || ') } } | ConvertTo-Json -Compress",
      30_000,
    ),
    psRows<{ Name?: unknown; DisplayName?: unknown; PathName?: unknown }>(
      "Get-CimInstance Win32_Service | Where-Object { $_.PathName -and $_.PathName -notlike '*\\Windows\\*' } | Select-Object Name,DisplayName,PathName | ConvertTo-Json -Compress",
      30_000,
    ),
  ]);
  for (const t of tasks) {
    if (typeof t.Path !== 'string' || typeof t.Name !== 'string' || typeof t.Exec !== 'string') continue;
    const first = t.Exec.split(' || ')[0].trim();
    if (first) pool.tasks.push({ kind: 'task', path: `${t.Path}${t.Name}`, name: t.Name, target: expandEnv(first), task: { path: t.Path, name: t.Name } });
  }
  for (const s of services) {
    if (typeof s.Name !== 'string' || typeof s.PathName !== 'string') continue;
    pool.services.push({ kind: 'service', path: s.Name, name: typeof s.DisplayName === 'string' ? s.DisplayName : s.Name, target: s.PathName, service: s.Name });
  }
  return pool;
}

const MAC_USER_LIB = [
  'Application Support', 'Caches', 'Containers', 'Group Containers', 'Logs', 'Saved Application State', 'WebKit', 'HTTPStorages',
  'Preferences', 'Cookies', 'Application Scripts', 'LaunchAgents',
];
const MAC_SYSTEM_LIB = ['Application Support', 'LaunchAgents', 'LaunchDaemons', 'PrivilegedHelperTools', 'Preferences', 'Caches', 'Logs'];

async function macPool(mode: UninstallMode): Promise<Pool> {
  const pool: Pool = { folders: new Map(), files: new Map(), regRoots: new Map(), shortcuts: [], startup: [], tasks: [], services: [], receipts: [] };
  const bases = MAC_USER_LIB.filter((d) => mode !== 'reset' || d !== 'LaunchAgents').map((d) => path.join(home(), 'Library', d));
  if (mode !== 'reset') bases.push(...MAC_SYSTEM_LIB.map((d) => path.join('/Library', d)));
  for (const b of bases) {
    try {
      const list = await fs.readdir(b, { withFileTypes: true });
      pool.folders.set(b, list.filter((d) => d.isDirectory()).map((d) => d.name));
      pool.files.set(b, list.filter((d) => d.isFile()).map((d) => d.name));
    } catch {
      // missing or unreadable (Containers needs Full Disk Access): nothing to offer from there
    }
  }
  if (mode !== 'reset') {
    const res = await run('/usr/sbin/pkgutil', ['--pkgs'], 10_000);
    pool.receipts = res.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  }
  return pool;
}

function needsAdmin(p: string): boolean {
  if (isWin) {
    const env = winEnv();
    return [...env.programFiles, env.programData, env.systemRoot, env.publicDir].some((b) => isInside(b, p) || samePath(b, p));
  }
  return !isInside(home(), p);
}

const KIND_LABEL: Record<LeftoverKind, string> = {
  folder: 'Folder', file: 'File', registry: 'Registry settings', startup: 'Startup entry', shortcut: 'Shortcut',
  task: 'Scheduled task', service: 'Background service', receipt: 'Install record',
};

/** Finds what the given apps left behind (or, in reset mode, their data). Call uninstallPlan for each app first. */
export async function scanLeftovers(ids: unknown, mode: unknown, progress: Progress, signal?: AbortSignal): Promise<Leftover[]> {
  const m: UninstallMode = mode === 'force' || mode === 'reset' ? mode : 'uninstall';
  const wanted = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string').slice(0, 50) : [];
  const apps = wanted.map((id) => recorded.get(id)).filter((r): r is Recorded => !!r);
  found = new Map();
  if (apps.length === 0 || (!isWin && !isMac)) return [];

  progress({ task: 'leftovers', phase: 'Looking through app data', done: 0, total: apps.length + 1 });
  const [pool, installed, never] = await Promise.all([isWin ? winPool(m) : macPool(m), listApps(), exclusionList()]);
  stopIfCancelled(signal);
  const batch = new Set(wanted);
  const others: AppRef[] = installed
    .filter((a) => !batch.has(a.id))
    .map((a) => ({ name: a.name, publisher: a.publisher, installDir: a.path, bundleId: macEntry(a.id)?.bundleId }));
  const otherDirs = others.map((o) => o.installDir).filter((d): d is string => !!d && path.isAbsolute(d));

  const out: Found[] = [];
  const seen = new Set<string>();
  const add = (app: Recorded, c: Candidate, extra: Partial<Found> = {}) => {
    const verdict = scoreLeftover(c, app, others);
    if (!verdict) return;
    const key = `${c.kind}|${c.path.toLowerCase()}`;
    if (seen.has(key)) return;
    const isPath = c.kind === 'folder' || c.kind === 'file' || c.kind === 'shortcut';
    if (isPath) {
      if (isExcluded(c.path, never) || holdsExcluded(c.path, never)) return;
      // never offer a folder that holds another installed app
      if (c.kind === 'folder' && otherDirs.some((d) => samePath(d, c.path) || isInside(c.path, d))) return;
    }
    seen.add(key);
    const admin =
      isPath ? needsAdmin(c.path) : c.kind === 'task' || c.kind === 'service' || c.kind === 'receipt' || /^(HKLM|HKEY_LOCAL_MACHINE)\\/i.test(c.path);
    out.push({
      ...extra,
      path: c.path,
      kind: c.kind,
      leftover: {
        id: `lf:${sha(key)}`,
        appId: app.id,
        appName: app.name,
        kind: c.kind,
        label: c.kind === 'folder' || c.kind === 'file' ? c.name : `${KIND_LABEL[c.kind]}: ${c.name.replace(/\.lnk$/i, '')}`,
        detail: isPath ? displayPath(c.path) : c.path,
        size: 0,
        confidence: verdict.confidence,
        reason: verdict.reason,
        needsAdmin: admin,
        // files outside the home folder are deleted, not trashed; tasks, services and install records have no backup
        permanent: (isPath && admin) || c.kind === 'task' || c.kind === 'service' || c.kind === 'receipt',
      },
    });
  };

  for (let i = 0; i < apps.length; i++) {
    const app = apps[i];
    stopIfCancelled(signal);
    progress({ task: 'leftovers', phase: `Looking for what ${app.name} left behind`, done: i + 1, total: apps.length + 1 });
    const pub = new Set(publisherTokens(app.publisher));
    const vendor = app.bundleId?.split('.')[1]?.toLowerCase();
    const isVendor = (name: string) => pub.has(squash(name)) || (!!vendor && vendor.length >= 4 && squash(name) === vendor);

    if (m !== 'reset') {
      if (app.installDir && !app.appPath && existsSync(app.installDir)) {
        add(app, { kind: 'folder', path: app.installDir, name: path.basename(app.installDir), recorded: true });
      }
      if (m === 'force' && app.registryKey && (await keyExists(app.registryKey))) {
        add(app, { kind: 'registry', path: app.registryKey, name: app.name, recorded: true });
      }
    }

    for (const [base, names] of pool.folders) {
      for (const name of names) {
        const full = path.join(base, name);
        if (m === 'reset' && app.installDir && (samePath(full, app.installDir) || isInside(full, app.installDir))) continue;
        add(app, { kind: 'folder', path: full, name });
        if (isVendor(name)) for (const child of await realDirs(full)) add(app, { kind: 'folder', path: path.join(full, child), name: child, parentName: name });
      }
    }
    for (const [base, names] of pool.files) for (const name of names) add(app, { kind: 'file', path: path.join(base, name), name });
    for (const [root, names] of pool.regRoots) {
      for (const name of names) {
        add(app, { kind: 'registry', path: `${root}\\${name}`, name });
        if (isVendor(name)) for (const child of await subKeys(`${root}\\${name}`)) add(app, { kind: 'registry', path: `${root}\\${name}\\${child}`, name: child, parentName: name });
      }
    }
    for (const c of pool.shortcuts) add(app, c);
    for (const c of pool.startup) add(app, c, { value: c.value });
    for (const c of pool.tasks) add(app, c, { task: c.task });
    for (const c of pool.services) add(app, c, { service: c.service });
    for (const pkg of pool.receipts) add(app, { kind: 'receipt', path: pkg, name: pkg }, { pkg });
  }

  // A second look at folders matched by name only: one that holds the app's own program is surely its.
  for (const f of out) {
    if (f.kind !== 'folder' || f.leftover.confidence === 'high') continue;
    const app = apps.find((a) => a.id === f.leftover.appId);
    if (!app || app.exeNames.length === 0) continue;
    const inside = await exeNamesIn(f.path);
    if (!inside.some((n) => app.exeNames.includes(n))) continue;
    const again = scoreLeftover({ kind: 'folder', path: f.path, name: path.basename(f.path), hasAppExe: true }, app, others);
    if (again && CONFIDENCE_RANK[again.confidence] < CONFIDENCE_RANK[f.leftover.confidence]) {
      f.leftover.confidence = again.confidence;
      f.leftover.reason = again.reason;
    }
  }

  stopIfCancelled(signal);
  progress({ task: 'leftovers', phase: 'Measuring', done: apps.length, total: apps.length + 1 });
  await mapLimit(out, 4, async (f) => {
    if (f.kind === 'folder' || f.kind === 'file' || f.kind === 'shortcut') f.leftover.size = await dirSize(f.path, { maxEntries: 300_000, signal });
  });
  stopIfCancelled(signal);

  out.sort((a, b) => CONFIDENCE_RANK[a.leftover.confidence] - CONFIDENCE_RANK[b.leftover.confidence] || b.leftover.size - a.leftover.size);
  for (const f of out) found.set(f.leftover.id, f);
  progress({ task: 'leftovers', phase: 'Done', done: apps.length + 1, total: apps.length + 1 });
  return out.map((f) => f.leftover);
}

/* ---------- leftovers: removing ---------- */

const REG_HEADER = 'Windows Registry Editor Version 5.00\r\n\r\n';
const fullHive = (key: string) => key.replace(/^HKCU\\/i, 'HKEY_CURRENT_USER\\').replace(/^HKLM\\/i, 'HKEY_LOCAL_MACHINE\\');

/** A .reg file that puts one string value back. */
export function regValueFile(key: string, name: string, type: string, data: string): string {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  let value: string;
  if (type === 'REG_EXPAND_SZ') {
    const bytes = Buffer.from(`${data}\0`, 'utf16le');
    value = `hex(2):${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join(',')}`;
  } else value = `"${esc(data)}"`;
  return `${REG_HEADER}[${fullHive(key)}]\r\n"${esc(name)}"=${value}\r\n`;
}

const writeReg = (file: string, text: string) => fs.writeFile(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));
const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export async function removeLeftovers(ids: unknown, progress: Progress): Promise<RemovalResult> {
  const result: RemovalResult = { freed: 0, trashed: 0, removed: 0, failed: 0, skipped: [], historyId: null };
  const picked = (Array.isArray(ids) ? ids : []).map((id) => (typeof id === 'string' ? found.get(id) : undefined)).filter((f): f is Found => !!f);
  if (picked.length === 0) return result;
  progress({ task: 'leftovers', phase: 'Removing', done: 0, total: picked.length });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(backupRoot(), stamp);
  const regBackups: string[] = [];
  const done: Found[] = [];
  let backupN = 0;
  const nextBackup = async () => {
    await fs.mkdir(backupDir, { recursive: true });
    return path.join(backupDir, `${++backupN}.reg`);
  };

  // 1. the user's own files and shortcuts: to the Trash, through the same guard as everything else
  const toTrash = picked.filter((f) => (f.kind === 'folder' || f.kind === 'file' || f.kind === 'shortcut') && !f.leftover.needsAdmin);
  if (toTrash.length > 0) {
    const r: CleanResult = await trashPaths(toTrash.map((f) => f.path));
    result.trashed += r.trashed;
    result.skipped.push(...r.skipped);
    for (const f of toTrash) {
      if (existsSync(f.path)) result.failed++;
      else {
        result.removed++;
        done.push(f);
      }
    }
  }

  // 2. this user's registry: export, then delete
  const reg = sys32('reg.exe');
  for (const f of picked) {
    if (f.leftover.needsAdmin) continue;
    if (f.kind === 'registry') {
      const backup = await nextBackup();
      const exported = await run(reg, ['export', f.path, backup, '/y'], 30_000);
      if (!exported.ok) {
        result.failed++;
        continue;
      }
      const deleted = await run(reg, ['delete', f.path, '/f'], 30_000);
      if (deleted.ok) {
        regBackups.push(backup);
        result.removed++;
        done.push(f);
      } else result.failed++;
    } else if (f.kind === 'startup' && f.value) {
      const backup = await nextBackup();
      await writeReg(backup, regValueFile(f.value.key, f.value.name, f.value.type, f.value.data));
      const deleted = await run(reg, ['delete', f.value.key, '/v', f.value.name, '/f'], 30_000);
      if (deleted.ok) {
        regBackups.push(backup);
        result.removed++;
        done.push(f);
      } else result.failed++;
    }
  }

  // 3. everything that needs administrator rights, behind one prompt
  const admin = picked.filter((f) => f.leftover.needsAdmin);
  if (admin.length > 0 && isWin) {
    const ops: ElevatedOp[] = [];
    const owners: Found[] = [];
    for (const f of admin) {
      let op: ElevatedOp | null = null;
      if (f.kind === 'folder') op = { op: 'rmdir', path: f.path };
      else if (f.kind === 'shortcut' || f.kind === 'file') op = { op: 'rmfile', path: f.path };
      else if (f.kind === 'registry') op = { op: 'regdel', key: f.path, backup: await nextBackup() };
      else if (f.kind === 'startup' && f.value) op = { op: 'regdelval', key: f.value.key, value: f.value.name };
      else if (f.kind === 'task' && f.task) op = { op: 'taskdel', path: f.task.path, name: f.task.name };
      else if (f.kind === 'service' && f.service) op = { op: 'svcdel', name: f.service };
      if (op) {
        ops.push(op);
        owners.push(f);
      } else result.failed++;
    }
    const res = await runElevatedOps(ops);
    let refused = 0;
    let denied = 0;
    res.forEach((r, i) => {
      const op = ops[i];
      if (r.ok) {
        result.removed++;
        result.freed += r.bytes;
        done.push(owners[i]);
        if (op.op === 'regdel') regBackups.push(op.backup);
      } else {
        result.failed++;
        if (r.error.startsWith('Refused')) refused++;
        else if (r.error === 'Permission was not given') denied++;
      }
    });
    if (denied) result.skipped.push(`${plural(denied, 'item needs', 'items need')} administrator permission, which was not given`);
    if (refused) result.skipped.push(`${plural(refused, 'system item', 'system items')} left alone for safety`);
  } else if (admin.length > 0 && isMac) {
    const ops: MacAdminOp[] = admin.map((f) => (f.kind === 'receipt' && f.pkg ? { op: 'forget', pkg: f.pkg } : { op: 'remove', path: f.path }));
    const res = await runMacAdminOps(ops);
    res.forEach((r, i) => {
      if (r.ok) {
        result.removed++;
        result.freed += admin[i].leftover.size;
        done.push(admin[i]);
      } else result.failed++;
    });
    if (res.some((r) => r.error === 'Permission was not given')) result.skipped.push('Some items need your password, which was not given');
  }

  for (const f of done) found.delete(f.leftover.id);
  const names = [...new Set(done.map((f) => f.leftover.appName))];
  result.historyId = await addHistory({
    kind: 'leftovers',
    title: names.length === 1 ? (names[0] === 'No installed app' ? 'Folders of removed apps' : `Leftovers of ${names[0]}`) : `Leftovers of ${names.length} apps`,
    freed: result.freed,
    trashed: result.trashed,
    removed: result.removed,
    items: done.map((f) => f.leftover.detail),
    regBackups,
    note: regBackups.length > 0 ? 'Registry settings were saved first and can be put back' : undefined,
  });
  progress({ task: 'leftovers', phase: 'Done', done: picked.length, total: picked.length });
  return result;
}

/* ---------- undo ---------- */

export async function undoHistory(id: unknown): Promise<{ ok: boolean; message: string }> {
  const backups = await historyBackups(id);
  if (!backups || backups.length === 0) return { ok: false, message: 'There is nothing to put back for this entry' };
  if (!isWin) return { ok: false, message: 'Registry settings only exist on Windows' };
  const root = backupRoot();
  const reg = sys32('reg.exe');
  const elevated: ElevatedOp[] = [];
  let restored = 0;
  let missing = 0;
  for (const file of backups) {
    // only our own backups, wherever history.json claims they are
    if (!isInside(root, file) || !/\.reg$/i.test(file) || !existsSync(file)) {
      missing++;
      continue;
    }
    const res = await run(reg, ['import', file], 30_000);
    if (res.ok) restored++;
    else elevated.push({ op: 'regimport', file });
  }
  if (elevated.length > 0) restored += (await runElevatedOps(elevated)).filter((r) => r.ok).length;
  if (restored === 0) return { ok: false, message: missing ? 'The saved settings are no longer on this computer' : 'Windows did not allow the settings to be put back' };
  await markUndone(id as string);
  const partly = restored < backups.length ? ` (${restored} of ${backups.length})` : '';
  return { ok: true, message: `Registry settings were put back${partly}. Files are in the Recycle Bin, where you can restore them` };
}

export async function openTrash(): Promise<void> {
  if (isWin) await shell.openPath('shell:RecycleBinFolder');
  else if (isMac) await run('/usr/bin/open', [path.join(home(), '.Trash')], 8000);
  else await shell.openPath(path.join(home(), '.local', 'share', 'Trash', 'files'));
}

/* ---------- leftovers of apps that are already gone ---------- */

const MAC_BUNDLE_NAME = /^(com|org|io|net|co|dev|app|me|us|de|uk)\.[A-Za-z0-9-]+\.[A-Za-z0-9._-]+$/;

/** Folders no installed app claims and nothing has touched for months. Nothing here is ever ticked for the user. */
export async function scanOrphans(progress: Progress, signal?: AbortSignal): Promise<Leftover[]> {
  found = new Map();
  if (!isWin && !isMac) return [];
  progress({ task: 'leftovers', phase: 'Listing installed apps', done: 0, total: 0 });
  const [installed, never] = await Promise.all([listApps(), exclusionList()]);
  const refs: AppRef[] = installed.map((a) => ({ name: a.name, publisher: a.publisher, installDir: a.path, bundleId: macEntry(a.id)?.bundleId }));

  const bases: { dir: string; base: OrphanBase }[] = [];
  if (isWin) {
    const b = winBases();
    for (const dir of b.user.slice(0, 3)) bases.push({ dir, base: 'user' });
    const env = winEnv();
    bases.push({ dir: env.programData, base: 'shared' });
    for (const dir of env.programFiles) bases.push({ dir, base: 'programs' });
  } else {
    for (const d of ['Application Support', 'Saved Application State', 'Containers']) bases.push({ dir: path.join(home(), 'Library', d), base: 'user' });
  }

  const candidates: { name: string; full: string; base: OrphanBase }[] = [];
  for (const b of bases) {
    for (const name of await realDirs(b.dir)) {
      // macOS keeps many of its own folders here under plain names; only bundle-style names are judged
      if (isMac && !MAC_BUNDLE_NAME.test(name.replace(/\.savedState$/i, ''))) continue;
      const full = path.join(b.dir, name);
      if (isExcluded(full, never) || holdsExcluded(full, never)) continue;
      candidates.push({ name: isMac ? name.replace(/\.savedState$/i, '') : name, full, base: b.base });
    }
  }

  const out: Found[] = [];
  let done = 0;
  await mapLimit(candidates, 4, async (c) => {
    if (signal?.aborted) return;
    progress({ task: 'leftovers', phase: 'Looking for abandoned folders', done: ++done, total: candidates.length, current: displayPath(c.full) });
    // cheap check first: most folders belong to something installed
    if (!orphanVerdict({ name: c.name, path: c.full, base: c.base, newestMs: 1 }, refs, Number.MAX_SAFE_INTEGER)) return;
    let newest = 0;
    let size = 0;
    const stats = await walk(c.full, {
      signal,
      maxEntries: 60_000,
      onFile: (f) => {
        size += f.onDisk;
        newest = Math.max(newest, f.mtimeMs, f.birthtimeMs || 0);
      },
    });
    // a folder too big to check fully, or with nothing readable in it, is left alone
    if (stats.truncated || stats.aborted || size < 1024 * 1024) return;
    const verdict = orphanVerdict({ name: c.name, path: c.full, base: c.base, newestMs: newest }, refs);
    if (!verdict) return;
    const admin = needsAdmin(c.full);
    out.push({
      path: c.full,
      kind: 'folder',
      leftover: {
        id: `lf:${sha(`orphan|${c.full.toLowerCase()}`)}`,
        appId: 'orphan',
        appName: 'No installed app',
        kind: 'folder',
        label: path.basename(c.full),
        detail: displayPath(c.full),
        size,
        confidence: verdict.confidence,
        reason: verdict.reason,
        needsAdmin: admin,
        permanent: admin,
      },
    });
  });
  stopIfCancelled(signal);
  out.sort((a, b) => CONFIDENCE_RANK[a.leftover.confidence] - CONFIDENCE_RANK[b.leftover.confidence] || b.leftover.size - a.leftover.size);
  for (const f of out.slice(0, 300)) found.set(f.leftover.id, f);
  progress({ task: 'leftovers', phase: 'Done', done: candidates.length, total: candidates.length });
  return out.slice(0, 300).map((f) => f.leftover);
}
