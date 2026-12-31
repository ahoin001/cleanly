import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { HistoryEntry } from '../../shared/types';

/** What is kept on disk: the public entry plus what undo needs. */
interface Stored extends HistoryEntry {
  /** .reg files exported before keys were deleted; importing them puts the keys back */
  regBackups: string[];
}

const MAX_ENTRIES = 300;
const MAX_ITEMS = 60;
const file = () => path.join(app.getPath('userData'), 'history.json');

let cache: Stored[] | null = null;
let chain: Promise<unknown> = Promise.resolve();

async function load(): Promise<Stored[]> {
  if (cache) return cache;
  try {
    const raw = JSON.parse(await fs.readFile(file(), 'utf8')) as unknown;
    cache = Array.isArray(raw) ? (raw.filter((e) => e && typeof e === 'object' && typeof (e as Stored).id === 'string') as Stored[]) : [];
  } catch {
    cache = [];
  }
  return cache;
}

function save(list: Stored[]): Promise<void> {
  const write = async () => {
    await fs.mkdir(path.dirname(file()), { recursive: true });
    const tmp = `${file()}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(list), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, file());
  };
  const next = chain.then(write, write);
  chain = next.catch(() => undefined);
  return next;
}

const toPublic = ({ regBackups: _r, ...e }: Stored): HistoryEntry => e;

export interface NewEntry {
  kind: HistoryEntry['kind'];
  title: string;
  freed: number;
  trashed: number;
  removed: number;
  items: string[];
  note?: string;
  regBackups?: string[];
}

/** Records something Cleanly removed. Nothing is recorded when nothing was removed. Never throws. */
export async function addHistory(e: NewEntry): Promise<string | null> {
  if (e.removed <= 0 && e.freed <= 0 && e.trashed <= 0) return null;
  try {
    const list = await load();
    const regBackups = e.regBackups ?? [];
    const entry: Stored = {
      id: randomUUID(),
      at: Date.now(),
      kind: e.kind,
      title: e.title.slice(0, 200),
      freed: e.freed,
      trashed: e.trashed,
      removed: e.removed,
      items: e.items.slice(0, MAX_ITEMS).map((s) => s.slice(0, 400)),
      more: Math.max(0, e.items.length - MAX_ITEMS),
      note: e.note,
      inTrash: e.trashed > 0,
      canUndo: regBackups.length > 0,
      undone: false,
      regBackups,
    };
    list.unshift(entry);
    list.length = Math.min(list.length, MAX_ENTRIES);
    await save(list);
    return entry.id;
  } catch {
    return null;
  }
}

export async function listHistory(): Promise<HistoryEntry[]> {
  return (await load()).map(toPublic);
}

export async function historyBackups(id: unknown): Promise<string[] | null> {
  if (typeof id !== 'string') return null;
  const e = (await load()).find((x) => x.id === id);
  return e && !e.undone ? e.regBackups : null;
}

export async function markUndone(id: string): Promise<void> {
  const list = await load();
  const e = list.find((x) => x.id === id);
  if (!e) return;
  e.undone = true;
  e.canUndo = false;
  await save(list);
}
