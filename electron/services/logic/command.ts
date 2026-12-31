// Turns the free-form uninstall string from the Windows registry into a program and its arguments.
// Pure: the caller says which files exist, so this runs (and is tested) on any system.

export interface UninstallCommand {
  /** program to start; for MSI products this is just "msiexec.exe" and the caller supplies the full path */
  file: string;
  /** the rest of the line, passed through untouched */
  args: string;
  kind: 'msi' | 'exe' | 'other';
  /** {GUID} of an MSI product */
  productCode?: string;
}

const GUID = /\{[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}\}/;
const RUNNABLE = /\.(exe|com|bat|cmd)$/i;

function splitLeading(raw: string, exists: (p: string) => boolean): { file: string; args: string } | null {
  const s = raw.trim();
  if (!s) return null;
  if (s.startsWith('"')) {
    const end = s.indexOf('"', 1);
    if (end < 0) return null;
    return { file: s.slice(1, end).trim(), args: s.slice(end + 1).trim() };
  }
  // Unquoted: "C:\Program Files\Foo\uninst.exe /S" must not split at the first space.
  // Try every ".exe" boundary and take the first that is a real file.
  const ends: number[] = [];
  const re = /\.(exe|com|bat|cmd)(?=\s|$)/gi;
  for (let m = re.exec(s); m; m = re.exec(s)) ends.push(m.index + m[0].length);
  for (const end of ends) {
    const file = s.slice(0, end);
    if (exists(file)) return { file, args: s.slice(end).trim() };
  }
  if (ends.length > 0) return { file: s.slice(0, ends[0]), args: s.slice(ends[0]).trim() };
  const sp = s.search(/\s/);
  return sp < 0 ? { file: s, args: '' } : { file: s.slice(0, sp), args: s.slice(sp + 1).trim() };
}

export function parseUninstallCommand(raw: unknown, exists: (p: string) => boolean): UninstallCommand | null {
  if (typeof raw !== 'string' || raw.length > 4096 || raw.includes('\0')) return null;
  const parts = splitLeading(raw, exists);
  if (!parts || !parts.file) return null;
  const base = parts.file.replace(/^.*[\\/]/, '').toLowerCase();

  if (base === 'msiexec.exe' || base === 'msiexec') {
    const productCode = GUID.exec(parts.args)?.[0];
    if (!productCode) return null;
    // "/I{GUID}" opens the repair wizard; "/X{GUID}" is the uninstall. Any other switches are kept.
    const args = parts.args.replace(/\/I\s*(?=\{)/i, '/X');
    return { file: 'msiexec.exe', args, kind: 'msi', productCode };
  }
  if (!RUNNABLE.test(parts.file)) return null;
  const helper = /^(rundll32|cmd|powershell|pwsh|wscript|cscript|regsvr32)(\.exe)?$/.test(base);
  return { file: parts.file, args: parts.args, kind: helper ? 'other' : 'exe' };
}
