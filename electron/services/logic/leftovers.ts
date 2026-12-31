// Decides whether something found on disk or in the registry belongs to an app that is being removed.
// Pure: no file access, so the same rules are tested for Windows and macOS on any machine.
import { coreName, isWeakName, nameMatch, publisherTokens, squash } from './names';

export type Confidence = 'high' | 'medium' | 'low';
export type LeftoverKind = 'folder' | 'file' | 'registry' | 'startup' | 'shortcut' | 'task' | 'service' | 'receipt';

export interface AppRef {
  name: string;
  publisher?: string;
  installDir?: string;
  bundleId?: string;
}

export interface AppIdentity extends AppRef {
  id: string;
  /** file names of the app's programs, lower case ("discord.exe") */
  exeNames: string[];
}

export interface Candidate {
  kind: LeftoverKind;
  /** full path, registry key or task name */
  path: string;
  /** last segment, as shown in a file manager */
  name: string;
  /** name of the folder or key this sits in, when that is a vendor folder ("Adobe" for Adobe\Acrobat) */
  parentName?: string;
  /** what a shortcut, startup entry, task or service runs */
  target?: string;
  /** the scanner found one of the app's own programs inside this folder */
  hasAppExe?: boolean;
  /** this is the app's own uninstall entry or install folder, recorded before removal */
  recorded?: boolean;
}

export interface Verdict {
  confidence: Confidence;
  reason: string;
}

const NEVER = new Set([
  'microsoft', 'windows', 'packages', 'temp', 'tmp', 'programs', 'commonfiles', 'windowsapps', 'packagecache', 'apple',
  'google', 'mozilla', 'intel', 'amd', 'nvidia', 'nvidiacorporation', 'classes', 'policies', 'wow6432node', 'clients',
  'registeredapplications', 'applicationsupport', 'caches', 'preferences', 'containers', 'groupcontainers', 'logs',
]);

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const inside = (dir: string | undefined, p: string | undefined) => {
  if (!dir || !p) return false;
  const d = norm(dir);
  const t = norm(p);
  return d.length > 3 && (t === d || t.startsWith(`${d}/`));
};
const baseName = (p: string) => p.replace(/^.*[\\/]/, '').toLowerCase();
const DOWN: Record<Confidence, Confidence | null> = { high: 'medium', medium: 'low', low: null };
const UP: Record<Confidence, Confidence> = { low: 'medium', medium: 'medium', high: 'high' };

/** First quoted or unquoted program path inside a command line. */
function programOf(target: string): string {
  const t = target.trim();
  const quoted = /^"([^"]+)"/.exec(t);
  if (quoted) return quoted[1];
  const exe = /^(.+?\.(?:exe|com|bat|cmd|app))(?:\s|$)/i.exec(t);
  return exe ? exe[1] : t.split(/\s+/)[0] ?? '';
}

const MAC_SUFFIX = /\.(plist|savedstate|binarycookies|sfl\d*|lockfile|bom)$/i;

function bundleVerdict(c: Candidate, app: AppIdentity, others: readonly AppRef[]): Verdict | null | undefined {
  const id = app.bundleId?.toLowerCase();
  if (!id || id.split('.').length < 2) return undefined;
  const name = c.name.replace(MAC_SUFFIX, '').toLowerCase();
  if (name.startsWith('com.apple.')) return null;
  const rival = (n: string) =>
    others.some((o) => {
      const oid = o.bundleId?.toLowerCase();
      return !!oid && oid !== id && (n === oid || n.startsWith(`${oid}.`) || n.endsWith(`.${oid}`)) && oid.length >= id.length;
    });
  if (name === id) return { confidence: 'high', reason: "Carries the app's own identifier" };
  if (name.startsWith(`${id}.`)) return rival(name) ? null : { confidence: 'high', reason: "Starts with the app's own identifier" };
  if (name.endsWith(`.${id}`)) return rival(name) ? null : { confidence: 'medium', reason: "Ends with the app's identifier; may be shared with related apps" };
  return undefined;
}

/**
 * high   -> ticked for the user
 * medium -> shown, not ticked
 * low    -> hidden until asked for
 * null   -> never offered
 */
export function scoreLeftover(c: Candidate, app: AppIdentity, others: readonly AppRef[]): Verdict | null {
  const cName = squash(c.name.replace(MAC_SUFFIX, ''));

  if (c.recorded) return { confidence: 'high', reason: c.kind === 'registry' ? "The app's own uninstall entry" : "The app's own install folder" };
  if (c.kind !== 'registry' && inside(app.installDir, c.path)) return { confidence: 'high', reason: "Inside the app's install folder" };

  // Things that run or point somewhere are judged only by where they point.
  if (c.kind === 'shortcut' || c.kind === 'startup' || c.kind === 'task' || c.kind === 'service') {
    if (!c.target) return null;
    const program = programOf(c.target);
    if (inside(app.installDir, program)) return { confidence: 'high', reason: "Points into the app's install folder" };
    if (app.exeNames.includes(baseName(program)) && nameMatch(c.name.replace(/\.lnk$/i, ''), app.name, app.publisher) === 'exact') {
      return { confidence: 'medium', reason: "Named after the app and runs one of its programs" };
    }
    return null;
  }

  const byBundle = bundleVerdict(c, app, others);
  if (byBundle !== undefined) return byBundle;

  if (NEVER.has(cName)) return null;

  const pub = publisherTokens(app.publisher);
  const vendor = app.bundleId?.split('.')[1]?.toLowerCase();
  const bundleLast = app.bundleId ? squash(app.bundleId.split('.').pop() ?? '') : '';
  const match = nameMatch(c.name.replace(MAC_SUFFIX, ''), app.name, app.publisher);

  if (!match) {
    // A folder named after the publisher holds every app they make.
    const isVendorFolder = pub.includes(cName) || (!!vendor && vendor.length >= 4 && vendor === cName);
    if (!isVendorFolder || c.parentName) return null;
    const shared = others.some((o) => publisherTokens(o.publisher).includes(cName) || squash(o.name).startsWith(cName) || o.bundleId?.split('.')[1]?.toLowerCase() === cName);
    return shared ? null : { confidence: 'low', reason: 'Named after the publisher; nothing else from them is installed' };
  }

  const parent = c.parentName ? squash(c.parentName) : '';
  const confirmed =
    !!c.hasAppExe ||
    (parent !== '' && (pub.includes(parent) || parent === vendor)) ||
    pub.some((t) => cName.includes(t)) ||
    (bundleLast !== '' && bundleLast === cName);

  const core = coreName(app.name);
  if (isWeakName(cName) || isWeakName(core)) {
    return match === 'exact' && confirmed ? { confidence: 'low', reason: 'Same name as the app, but the name is a common one' } : null;
  }

  let verdict: Verdict | null =
    match === 'exact'
      ? confirmed
        ? { confidence: 'medium', reason: 'Named after the app, and the publisher or its files confirm it' }
        : { confidence: 'low', reason: 'Named after the app; nothing else confirms it' }
      : confirmed
        ? { confidence: 'low', reason: "Similar to the app's name" }
        : null;
  if (!verdict) return null;
  if (c.hasAppExe && match === 'exact') verdict = { confidence: UP[verdict.confidence], reason: "Named after the app and holds its program files" };

  // Another installed app with a matching name may own this instead.
  for (const o of others) {
    const om = nameMatch(c.name, o.name, o.publisher);
    if (!om) continue;
    if (om === 'exact') return null;
    const lower = DOWN[verdict.confidence];
    if (!lower) return null;
    verdict = { confidence: lower, reason: `${verdict.reason}; "${o.name}" has a similar name` };
    break;
  }
  return verdict;
}

/** Order for showing: surest first, then biggest. */
export const CONFIDENCE_RANK: Record<Confidence, number> = { high: 0, medium: 1, low: 2 };
