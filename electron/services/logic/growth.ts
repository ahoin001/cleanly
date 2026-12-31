/** Compares two measurements of the same place and says what grew. Pure. */

export interface SnapItem {
  path: string;
  name: string;
  size: number;
}
export interface Snapshot {
  at: number;
  items: SnapItem[];
}
export interface GrowthItem extends SnapItem {
  /** bytes gained since the older snapshot */
  delta: number;
  /** did not exist (or was too small to record) before */
  isNew: boolean;
}

const MIN_DELTA = 100 * 1024 * 1024;

/** Items that gained at least 100 MB, biggest gain first. */
export function growth(older: Snapshot, newer: Snapshot, limit = 8): GrowthItem[] {
  const key = (p: string) => p.replace(/\\/g, '/').toLowerCase();
  const before = new Map(older.items.map((i) => [key(i.path), i.size]));
  const out: GrowthItem[] = [];
  for (const item of newer.items) {
    const was = before.get(key(item.path));
    const delta = item.size - (was ?? 0);
    if (delta >= MIN_DELTA) out.push({ ...item, delta, isNew: was === undefined });
  }
  return out.sort((a, b) => b.delta - a.delta).slice(0, limit);
}

const DAY = 86_400_000;

/** The snapshot to compare against: the newest one at least a day older than `latest`, else null. */
export function baseline(history: readonly Snapshot[], latest: Snapshot): Snapshot | null {
  const older = history.filter((s) => latest.at - s.at >= DAY).sort((a, b) => b.at - a.at);
  // prefer roughly a week back when there is one: day-to-day noise says little
  return older.find((s) => latest.at - s.at >= 6 * DAY) ?? older[older.length - 1] ?? null;
}

/** Keeps at most one snapshot per day and `max` in total, newest last. */
export function withSnapshot(history: readonly Snapshot[], next: Snapshot, max = 30): Snapshot[] {
  const day = (t: number) => Math.floor(t / DAY);
  return [...history.filter((s) => day(s.at) !== day(next.at)), next].sort((a, b) => a.at - b.at).slice(-max);
}
