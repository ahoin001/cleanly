import { getSettings } from './settings';

const norm = (p: string, insensitive: boolean) => {
  const s = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return insensitive ? s.toLowerCase() : s;
};

/** True when `p` is one of the excluded paths or lies inside one. "Photos2" is not inside "Photos". */
export function isExcluded(p: string, list: readonly string[], insensitive = process.platform !== 'linux'): boolean {
  if (list.length === 0) return false;
  const target = norm(p, insensitive);
  return list.some((raw) => {
    const ex = norm(raw, insensitive);
    return ex !== '' && (target === ex || target.startsWith(`${ex}/`));
  });
}

/** True when an excluded path is `dir` itself or lies somewhere inside it, so `dir` must not be removed whole. */
export function holdsExcluded(dir: string, list: readonly string[], insensitive = process.platform !== 'linux'): boolean {
  if (list.length === 0) return false;
  const d = norm(dir, insensitive);
  return list.some((raw) => {
    const ex = norm(raw, insensitive);
    return ex !== '' && (ex === d || ex.startsWith(`${d}/`));
  });
}

/** The user's "never touch" list. An unreadable settings file means no exclusions, never a crash. */
export async function exclusionList(): Promise<string[]> {
  try {
    return (await getSettings()).exclusions;
  } catch {
    return [];
  }
}
