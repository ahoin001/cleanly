// Name matching for "does this folder belong to that app?". Pure and deliberately strict:
// a wrong "yes" deletes another program's data, a wrong "no" only leaves a folder behind.

export const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const COMPANY_WORDS = new Set([
  'inc', 'llc', 'ltd', 'gmbh', 'corp', 'corporation', 'company', 'co', 'software', 'technologies', 'technology', 'labs', 'lab',
  'foundation', 'project', 'team', 'the', 'ab', 'sa', 'bv', 'pty', 'limited', 'systems', 'solutions', 'studios', 'studio',
  'games', 'entertainment', 'group', 'holdings', 'development', 'community', 'and', 'for', 'video', 'communications', 'media',
  'international', 'global', 'digital', 'interactive', 'apps', 'app',
]);

/** Words too ordinary to identify one app on their own. */
const WEAK = new Set([
  'update', 'updater', 'helper', 'launcher', 'player', 'viewer', 'reader', 'studio', 'desktop', 'client', 'tools', 'code',
  'notes', 'music', 'mail', 'photos', 'games', 'game', 'office', 'backup', 'sync', 'drive', 'cloud', 'terminal', 'calculator',
  'camera', 'node', 'java', 'python', 'data', 'cache', 'config', 'settings', 'common', 'shared', 'system', 'windows', 'microsoft',
  'apple', 'google', 'temp', 'logs', 'user', 'default', 'local', 'programs', 'packages', 'browser', 'editor', 'manager', 'service',
]);

const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** "Blender 4.2.3 (64-bit)" -> ["blender"]; "Adobe Acrobat Reader DC" -> ["adobe","acrobat","reader","dc"]. */
function nameWords(appName: string): string[] {
  const cleaned = appName
    .replace(/\((x64|x86|64[- ]?bit|32[- ]?bit|user|machine|remove only|beta|preview)[^)]*\)/gi, ' ')
    .replace(/\b(x64|x86|64[- ]?bit|32[- ]?bit)\b/gi, ' ')
    .replace(/\bv?\d+(\.\d+)+\b/g, ' ');
  const out = words(cleaned).map((w) => w.toLowerCase());
  // trailing bare numbers are versions ("Python 3", "Photoshop 2025")
  while (out.length > 1 && /^\d+$/.test(out[out.length - 1])) out.pop();
  return out;
}

/** The app's name squashed, without versions and architecture tags. */
export function coreName(appName: string): string {
  return nameWords(appName).join('');
}

/** Identifying words of a publisher: "Zoom Video Communications, Inc." -> ["zoom"]. */
export function publisherTokens(publisher: string | undefined): string[] {
  if (!publisher) return [];
  return words(publisher)
    .map((w) => w.toLowerCase())
    .filter((w) => w.length >= 3 && !COMPANY_WORDS.has(w) && !/^\d+$/.test(w));
}

/** Too short or too ordinary to trust without a second signal. */
export function isWeakName(core: string): boolean {
  return core.length < 4 || WEAK.has(core);
}

export type Match = 'exact' | 'close' | null;

/**
 * exact: the folder is named exactly like the app (ignoring case, spaces, versions).
 * close: the folder is the app's leading words ("Zoom" for "Zoom Workplace"), the app name plus a version
 *        ("Python312" for "Python 3.12"), or the app name without its publisher ("Acrobat Reader" for "Adobe Acrobat Reader").
 */
export function nameMatch(candidate: string, appName: string, publisher?: string): Match {
  const c = squash(candidate);
  if (c.length < 2) return null;
  const ws = nameWords(appName);
  const core = ws.join('');
  if (!core) return null;
  if (c === core || c === squash(appName)) return 'exact';

  const pub = new Set(publisherTokens(publisher));
  const noPub = ws.filter((w) => !pub.has(w));
  if (noPub.length > 0 && noPub.length < ws.length && c === noPub.join('')) return 'exact';

  if (c.length < 4) return null;
  // app name followed by a version: "blender42", "python312"
  if (c.startsWith(core) && /^\d+$/.test(c.slice(core.length))) return 'close';
  // leading words of the app name, with or without the publisher in front
  for (const list of [ws, noPub]) {
    for (let n = list.length - 1; n >= 1; n--) {
      if (c === list.slice(0, n).join('')) return 'close';
    }
  }
  return null;
}
