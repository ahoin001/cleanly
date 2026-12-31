import { shell } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { RemovalResult, ScanProgress, SystemTask } from '../../shared/types';
import { runElevatedOps, winEnv } from './elevate';
import { addHistory } from './history';
import type { ElevatedOp } from './logic/elevated';
import { psRows, psLiteral } from './ps';
import { dirSize } from './walk';

type Progress = (p: ScanProgress) => void;
const isWin = process.platform === 'win32';

interface Def {
  id: string;
  name: string;
  description: string;
  op?: ElevatedOp;
  size: () => Promise<number | null>;
}

function defs(): Def[] {
  const env = winEnv();
  const drive = path.parse(env.systemRoot).root;
  const rootFile = async (name: string): Promise<number | null> => {
    // these files cannot be opened, but the folder listing knows their size
    const rows = await psRows<{ Length?: unknown }>(
      `@(Get-ChildItem -LiteralPath ${psLiteral(drive)} -Force -File -Filter ${psLiteral(name)} -ErrorAction SilentlyContinue | Select-Object Length) | ConvertTo-Json -Compress`,
      10_000,
    );
    const n = Number(rows[0]?.Length);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const exists = async (p: string) => fs.lstat(p).then((s) => s.isDirectory() && !s.isSymbolicLink(), () => false);
  return [
    {
      id: 'update-downloads',
      name: 'Windows Update downloads',
      description: 'Update installers Windows has already used. Windows downloads again anything it still needs.',
      op: { op: 'clearUpdateDownloads' },
      size: () => dirSize(path.join(env.systemRoot, 'SoftwareDistribution', 'Download'), { maxEntries: 300_000 }).catch(() => 0),
    },
    {
      id: 'delivery-cache',
      name: 'Delivery Optimization cache',
      description: 'Copies of updates kept to share with other PCs. Windows manages this cache itself; clearing it is safe.',
      op: { op: 'deliveryCache' },
      size: async () => null,
    },
    {
      id: 'component-store',
      name: 'Old Windows components',
      description: 'Asks Windows to remove replaced versions of its own components. It can take several minutes, and updates already installed can no longer be rolled back.',
      op: { op: 'componentCleanup' },
      size: async () => null,
    },
    {
      id: 'windows-old',
      name: 'Previous Windows installation',
      description: 'The Windows.old folder left by an upgrade. Windows removes it safely from its own Storage settings.',
      size: async () => ((await exists(path.join(drive, 'Windows.old'))) ? await dirSize(path.join(drive, 'Windows.old'), { maxEntries: 400_000 }).catch(() => 0) : 0),
    },
    {
      id: 'hibernation',
      name: 'Hibernation file',
      description: 'hiberfil.sys holds memory for hibernation and fast startup. Turning hibernation off in Windows removes it.',
      size: () => rootFile('hiberfil.sys'),
    },
  ];
}

/** Space only Windows itself, or an administrator, can give back. */
export async function systemTasks(): Promise<SystemTask[]> {
  if (!isWin) return [];
  const out: SystemTask[] = [];
  for (const d of defs()) {
    const size = await d.size().catch(() => null);
    // a measured zero means there is nothing to do; unknown sizes are still offered
    if (size === 0) continue;
    out.push({ id: d.id, name: d.name, description: d.description, size, action: d.op ? 'admin' : 'settings' });
  }
  return out;
}

export async function runSystemTasks(ids: unknown, progress: Progress): Promise<RemovalResult> {
  const result: RemovalResult = { freed: 0, trashed: 0, removed: 0, failed: 0, skipped: [], historyId: null };
  if (!isWin) return result;
  const wanted = new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []);
  const picked = defs().filter((d) => wanted.has(d.id) && d.op);
  if (picked.length === 0) return result;
  progress({ task: 'clean', phase: 'Waiting for Windows', done: 0, total: picked.length });
  const res = await runElevatedOps(picked.map((d) => d.op!));
  const done: string[] = [];
  res.forEach((r, i) => {
    if (r.ok) {
      result.removed++;
      result.freed += r.bytes;
      done.push(picked[i].name);
    } else {
      result.failed++;
      result.skipped.push(r.error === 'Permission was not given' ? 'Administrator permission was not given' : `${picked[i].name} did not finish`);
    }
  });
  result.skipped = [...new Set(result.skipped)];
  result.historyId = await addHistory({ kind: 'system', title: 'Windows cleanup', freed: result.freed, trashed: 0, removed: result.removed, items: done });
  progress({ task: 'clean', phase: 'Done', done: picked.length, total: picked.length });
  return result;
}

export async function openStorageSettings(): Promise<void> {
  if (isWin) await shell.openExternal('ms-settings:storagesense');
  else if (process.platform === 'darwin') await shell.openExternal('x-apple.systempreferences:com.apple.settings.Storage');
}
