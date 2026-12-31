// Is this path believable as one app's own folder? Installers write all sorts of things into
// InstallLocation ("C:\", "C:\Program Files", the user's Documents), and whatever passes here
// is later offered for removal as "the app's install folder".

export interface DirContext {
  platform: 'win32' | 'darwin' | 'linux';
  home: string;
  /** Windows directory */
  systemRoot?: string;
  /** Program Files, Program Files (x86), ProgramData */
  programDirs?: string[];
}

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const within = (dir: string, p: string) => p === dir || p.startsWith(`${dir}/`);

const HOME_SHARED = [
  '', 'desktop', 'documents', 'downloads', 'pictures', 'videos', 'movies', 'music', 'appdata', 'appdata/local', 'appdata/roaming',
  'appdata/locallow', 'appdata/local/programs', 'appdata/local/temp', 'appdata/local/microsoft', 'appdata/local/packages',
  'library', 'library/application support', 'applications', 'onedrive', 'dropbox', '.config', '.local', '.local/share',
];
const PROGRAM_SHARED = ['', 'common files', 'microsoft', 'windowsapps', 'windows nt', 'internet explorer', 'package cache', 'microsoft/windows'];

export function plausibleInstallDir(dir: string | undefined, ctx: DirContext): boolean {
  if (!dir || dir.length > 1024 || dir.includes('\0')) return false;
  const win = ctx.platform === 'win32';
  if (win ? !/^[a-zA-Z]:[\\/]/.test(dir) : !dir.startsWith('/')) return false;
  if (/(^|[\\/])\.\.([\\/]|$)/.test(dir)) return false;
  const d = norm(dir);
  const parts = d.split('/').filter(Boolean);
  // "C:" + one folder at least; on macOS "/Applications/Foo.app"
  if (parts.length < 2) return false;

  const home = norm(ctx.home);
  if (within(d, home)) return false; // home itself or a folder that contains it
  for (const rel of HOME_SHARED) if (d === (rel ? `${home}/${rel}` : home)) return false;

  if (ctx.systemRoot && within(norm(ctx.systemRoot), d)) return false;
  for (const raw of ctx.programDirs ?? []) {
    const base = norm(raw);
    for (const rel of PROGRAM_SHARED) if (d === (rel ? `${base}/${rel}` : base)) return false;
  }
  if (!win) {
    for (const sys of ['/system', '/library', '/usr', '/bin', '/sbin', '/etc', '/var', '/private', '/applications', '/users', '/volumes']) {
      if (d === sys) return false;
    }
    if (within('/system', d)) return false;
  }
  return true;
}
