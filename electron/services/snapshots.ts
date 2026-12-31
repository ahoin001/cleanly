import { app } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SpaceGrowth, SpaceNode } from '../../shared/types';
import { baseline, growth, withSnapshot, type Snapshot } from './logic/growth';

const file = () => path.join(app.getPath('userData'), 'snapshots.json');
type Store = Record<string, Snapshot[]>;
let cache: Store | null = null;
const keyOf = (root: unknown) => (typeof root === 'string' && root ? root.toLowerCase() : '~');

async function load(): Promise<Store> {
  if (cache) return cache;
  try {
    const raw = JSON.parse(await fs.readFile(file(), 'utf8')) as unknown;
    cache = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Store) : {};
  } catch {
    cache = {};
  }
  return cache;
}

/** Remembers the sizes of a finished map (two levels, folders of 50 MB and up). Never throws. */
export async function saveSnapshot(root: unknown, tree: SpaceNode): Promise<void> {
  // a map that stopped early would look like everything shrank
  if (tree.partial) return;
  try {
    const items: Snapshot['items'] = [];
    const add = (n: SpaceNode) => {
      if (n.kind !== 'folder' || n.icon === 'more' || n.name === 'Loose files' || n.size < 50 * 1024 * 1024) return;
      items.push({ path: n.path, name: n.name, size: n.size });
    };
    for (const c of tree.children ?? []) {
      add(c);
      for (const g of c.children ?? []) add(g);
    }
    const store = await load();
    store[keyOf(root)] = withSnapshot(store[keyOf(root)] ?? [], { at: Date.now(), items: items.slice(0, 1500) });
    const tmp = `${file()}.${process.pid}.tmp`;
    await fs.mkdir(path.dirname(file()), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(store), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, file());
  } catch {
    // history of sizes is a nicety; a scan must not fail over it
  }
}

/** What grew between the latest map of this place and an earlier one. Null until there are two maps a day apart. */
export async function spaceGrowth(root: unknown): Promise<SpaceGrowth | null> {
  const list = (await load())[keyOf(root)] ?? [];
  const latest = list[list.length - 1];
  if (!latest) return null;
  const older = baseline(list.slice(0, -1), latest);
  if (!older) return null;
  return { since: older.at, items: growth(older, latest) };
}
