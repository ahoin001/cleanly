import { spawn } from 'node:child_process';
import path from 'node:path';

const CLOUD = 0x1000 | 0x40000 | 0x400000; // OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS

/** Windows file attributes for each path (-1 when unreadable), or null when they could not be read at all. */
function winAttributes(paths: string[]): Promise<number[] | null> {
  const script = [
    '[Console]::InputEncoding = [Text.Encoding]::UTF8',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    '$paths = [Console]::In.ReadToEnd() -split "`n"',
    'foreach ($p in $paths) { if ($p) { try { [int][IO.File]::GetAttributes($p.TrimEnd("`r")) } catch { -1 } } }',
  ].join('; ');
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const attrs = out.split(/\r?\n/).filter((l) => l.trim() !== '').map(Number);
      resolve(ok && attrs.length === paths.length ? attrs : null);
    };
    const exe = path.join(process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, 60000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      out += d;
    });
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
    child.stdin.on('error', () => undefined);
    child.stdin.end(paths.join('\n'), 'utf8');
  });
}

/**
 * Cloud placeholders (OneDrive, Dropbox, iCloud for Windows) look like normal files, but reading one
 * downloads it and deleting one deletes it from the cloud. Windows marks them with recall/offline attributes.
 * Returns the entries known to be fully local, or null when Windows would not say.
 * Other systems are handled by the block count in walk.ts, so everything passes here.
 */
export async function localOnly<T extends { path: string }>(entries: T[]): Promise<T[] | null> {
  if (process.platform !== 'win32' || entries.length === 0) return entries;
  const attrs = await winAttributes(entries.map((e) => e.path));
  if (!attrs) return null;
  return entries.filter((_, i) => attrs[i] >= 0 && (attrs[i] & CLOUD) === 0);
}
