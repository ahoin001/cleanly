import { app, Notification } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ScanProgress } from '../../shared/types';
import { getDisk } from './disk';
import { addHistory } from './history';
import { cleanJunk, scanJunk } from './junk';
import { getSettings } from './settings';

/** Background checks while Cleanly is running: a scheduled junk scan and a low-space warning. */

const DAY = 86_400_000;
const CHECK_EVERY = 20 * 60_000;
const file = () => path.join(app.getPath('userData'), 'schedule.json');
const quiet = (_p: ScanProgress) => undefined;

interface State {
  lastScan: number;
  lastLowSpace: number;
}

async function readState(): Promise<State> {
  try {
    const raw = JSON.parse(await fs.readFile(file(), 'utf8')) as Partial<State>;
    return { lastScan: Number(raw.lastScan) || 0, lastLowSpace: Number(raw.lastLowSpace) || 0 };
  } catch {
    return { lastScan: 0, lastLowSpace: 0 };
  }
}

const writeState = (s: State) => fs.writeFile(file(), JSON.stringify(s), 'utf8').catch(() => undefined);

const gb = (n: number) => `${(n / 1024 ** 3).toFixed(n >= 10 * 1024 ** 3 ? 0 : 1)} GB`;

function notify(title: string, body: string, onClick: () => void): void {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body });
  n.on('click', onClick);
  n.show();
}

export function dueForScan(schedule: 'off' | 'daily' | 'weekly', lastScan: number, now: number): boolean {
  if (schedule === 'off') return false;
  return now - lastScan >= (schedule === 'daily' ? DAY : 7 * DAY);
}

let busy = false;

async function tick(show: () => void, isScanning: () => boolean): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const settings = await getSettings();
    const state = await readState();
    const now = Date.now();

    if (settings.lowSpaceGb > 0 && now - state.lastLowSpace >= DAY) {
      const disk = await getDisk().catch(() => null);
      if (disk && disk.free < settings.lowSpaceGb * 1024 ** 3) {
        state.lastLowSpace = now;
        await writeState(state);
        notify('Your disk is getting full', `${gb(disk.free)} free on ${disk.label}. Open Cleanly to see what can go.`, show);
      }
    }

    // never on top of a scan the user is watching
    if (dueForScan(settings.schedule, state.lastScan, now) && !isScanning()) {
      state.lastScan = now;
      await writeState(state);
      const found = await scanJunk(quiet);
      const safe = found.filter((c) => c.safe && c.size > 0);
      const total = found.reduce((n, c) => n + c.size, 0);
      if (settings.autoCleanSafe && safe.length > 0) {
        const res = await cleanJunk(safe.map((c) => c.id), quiet);
        await addHistory({ kind: 'clean', title: 'Scheduled cleanup', freed: res.freed, trashed: res.trashed, removed: res.removed, items: safe.map((c) => c.name) });
        if (res.freed > 100 * 1024 ** 2) notify('Cleanly tidied up', `${gb(res.freed)} of caches and temporary files removed.`, show);
      } else if (total > 1024 ** 3) {
        notify('Time for a cleanup', `${gb(total)} can be cleaned. Open Cleanly to review it.`, show);
      }
    }
  } catch {
    // a failed background check is tried again on the next round
  } finally {
    busy = false;
  }
}

export function startScheduler(show: () => void, isScanning: () => boolean): void {
  setTimeout(() => void tick(show, isScanning), 90_000).unref();
  setInterval(() => void tick(show, isScanning), CHECK_EVERY).unref();
}
