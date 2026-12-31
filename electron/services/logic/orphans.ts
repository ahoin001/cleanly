// "Does anything installed still own this folder?" Pure and cautious: every doubt means the folder is not offered.

import type { AppRef, Confidence } from './leftovers';
import { coreName, nameMatch, publisherTokens, squash } from './names';

export type OrphanBase = 'programs' | 'shared' | 'user';

export interface OrphanCandidate {
  name: string;
  path: string;
  base: OrphanBase;
  /** newest change anywhere inside, epoch ms */
  newestMs: number;
}

const DAY = 86_400_000;
export const ORPHAN_QUIET_DAYS = 180;

/** Folders that belong to the system, to drivers or to several apps at once. */
const PROTECTED = new Set(
  [
    'microsoft', 'windows', 'common files', 'packages', 'package cache', 'temp', 'programs', 'intel', 'amd', 'nvidia', 'nvidia corporation',
    'realtek', 'dotnet', 'crashdumps', 'd3dscache', 'connecteddevicesplatform', 'comms', 'publishers', 'virtualstore', 'history',
    'application data', 'placeholdertilelogofolder', 'ssh', 'usoshared', 'usoprivate', 'desktop', 'documents', 'start menu', 'templates',
    'windowsapps', 'modifiablewindowsapps', 'windows nt', 'windows defender', 'windows mail', 'windows media player', 'windows photo viewer',
    'windows portable devices', 'windows security', 'windows sidebar', 'windowspowershell', 'internet explorer', 'reference assemblies',
    'msbuild', 'uninstall information', 'installshield installation information', 'microsoft onedrive', 'windows kits', 'apple',
    'apple computer', 'google', 'mozilla', 'adobe', 'java', 'oracle', 'dell', 'hp', 'lenovo', 'asus', 'acer', 'msi', 'samsung', 'logitech',
    'docker', 'git', 'nodejs', 'python', 'npm', 'npm-cache', 'pip', 'yarn', 'pnpm', 'nuget', 'gnupg', 'openssh', 'identities', 'peerdistrepub',
    'softwaredistribution', 'regid', 'wsl', 'lxss', 'fonts', 'icons', 'cache', 'caches', 'logs', 'data', 'config',
  ].map(squash),
);

/** Returns why this folder looks abandoned, or null when something installed may still use it. */
export function orphanVerdict(c: OrphanCandidate, installed: readonly AppRef[], now = Date.now()): { confidence: Confidence; reason: string } | null {
  const n = squash(c.name);
  if (n.length < 3 || c.name.startsWith('.') || c.name.startsWith('$') || c.name.startsWith('{')) return null;
  if (PROTECTED.has(n) || /^(microsoft|windows|regid\.|com\.apple\.|com\.microsoft\.)/i.test(c.name)) return null;
  if (!(c.newestMs > 0) || now - c.newestMs < ORPHAN_QUIET_DAYS * DAY) return null;

  const cPath = c.path.replace(/\\/g, '/').toLowerCase();
  for (const app of installed) {
    if (nameMatch(c.name, app.name, app.publisher)) return null;
    if (publisherTokens(app.publisher).some((t) => t === n || (t.length >= 4 && n.includes(t)))) return null;
    const core = coreName(app.name);
    if (core.length >= 4 && (n.includes(core) || (n.length >= 4 && core.includes(n)))) return null;
    if (app.bundleId) {
      const id = app.bundleId.toLowerCase();
      const lowerName = c.name.toLowerCase();
      if (lowerName === id || lowerName.startsWith(`${id}.`) || id.startsWith(`${lowerName}.`)) return null;
      const vendor = id.split('.')[1];
      if (vendor && vendor.length >= 4 && n.includes(squash(vendor))) return null;
    }
    if (app.installDir) {
      const dir = app.installDir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      if (dir === cPath || dir.startsWith(`${cPath}/`) || cPath.startsWith(`${dir}/`)) return null;
    }
  }
  const months = Math.floor((now - c.newestMs) / (30 * DAY));
  const quiet = `nothing inside has changed for ${months} months`;
  return c.base === 'programs'
    ? { confidence: 'medium', reason: `No installed app uses this folder, and ${quiet}` }
    : { confidence: 'low', reason: `No installed app has this name, and ${quiet}` };
}
