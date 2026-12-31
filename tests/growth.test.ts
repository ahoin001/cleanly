import { describe, expect, it } from 'vitest';
import { baseline, growth, withSnapshot, type Snapshot } from '../electron/services/logic/growth';

const GB = 1024 ** 3;
const DAY = 86_400_000;
const snap = (at: number, sizes: Record<string, number>): Snapshot => ({ at, items: Object.entries(sizes).map(([path, size]) => ({ path, name: path.split('\\').pop()!, size })) });

describe('growth', () => {
  it('lists what grew, biggest first, and marks new folders', () => {
    const a = snap(0, { 'C:\\Users\\S\\Videos': 10 * GB, 'C:\\Users\\S\\AppData': 20 * GB, 'C:\\Users\\S\\Docs': 5 * GB });
    const b = snap(DAY, { 'c:\\users\\s\\videos': 14 * GB, 'C:\\Users\\S\\AppData': 21 * GB, 'C:\\Users\\S\\Docs': 4 * GB, 'C:\\Users\\S\\Games': 30 * GB });
    const g = growth(a, b);
    expect(g.map((x) => x.name)).toEqual(['Games', 'videos', 'AppData']);
    expect(g[0].isNew).toBe(true);
    expect(g[1].delta).toBe(4 * GB);
  });
  it('ignores small changes and shrinking', () => {
    expect(growth(snap(0, { a: GB }), snap(DAY, { a: GB + 1024 }))).toEqual([]);
  });
});

describe('baseline', () => {
  const latest = snap(10 * DAY, {});
  it('needs a snapshot at least a day old', () => {
    expect(baseline([snap(10 * DAY - 3600_000, {})], latest)).toBeNull();
  });
  it('prefers about a week back', () => {
    const hist = [snap(1 * DAY, {}), snap(3 * DAY, {}), snap(8 * DAY, {}), snap(9 * DAY, {})];
    expect(baseline(hist, latest)?.at).toBe(3 * DAY);
  });
  it('falls back to the oldest when nothing is a week old', () => {
    expect(baseline([snap(7 * DAY, {}), snap(8 * DAY, {})], latest)?.at).toBe(7 * DAY);
  });
});

describe('withSnapshot', () => {
  it('keeps one per day and caps the list', () => {
    let hist: Snapshot[] = [];
    for (let d = 0; d < 40; d++) hist = withSnapshot(hist, snap(d * DAY, {}));
    hist = withSnapshot(hist, snap(39 * DAY + 5000, { x: 1 }));
    expect(hist).toHaveLength(30);
    expect(hist[hist.length - 1].items).toHaveLength(1);
  });
});
