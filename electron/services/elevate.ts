import { app } from 'electron';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildScript, refuseOp, type ElevatedOp, type WinEnv } from './logic/elevated';
import { ps, psLiteral, powershellExe, run, systemRoot } from './ps';

export interface OpResult {
  ok: boolean;
  bytes: number;
  /** why it was refused or failed; '' on success */
  error: string;
}

export const backupRoot = () => path.join(app.getPath('userData'), 'backups');

export function winEnv(): WinEnv {
  const env = process.env;
  const drive = (env.SystemDrive ?? 'C:').replace(/\\$/, '');
  return {
    systemRoot: systemRoot(),
    programFiles: [...new Set([env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432].filter((p): p is string => !!p))].concat(
      env.ProgramFiles ? [] : [`${drive}\\Program Files`],
    ),
    programData: env.ProgramData ?? `${drive}\\ProgramData`,
    publicDir: env.PUBLIC ?? `${drive}\\Users\\Public`,
    backupDir: backupRoot(),
  };
}

// A command line holds about 32,000 characters and the script is sent Base64-encoded as UTF-16.
const MAX_SCRIPT_CHARS = 9000;
const UAC_CANCELLED = 1223;

async function runBatch(ops: ElevatedOp[], env: WinEnv, timeout: number): Promise<OpResult[] | 'cancelled'> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cleanly-'));
  const resultFile = path.join(dir, 'result.json');
  try {
    const script = buildScript(ops, env, resultFile);
    // Sent on the command line, never as a file: a script file another program could edit
    // between our write and the elevated read would run with admin rights.
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const argLine = `-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ${encoded}`;
    const launcher = [
      "$ErrorActionPreference='Stop'",
      `try { $p = Start-Process -FilePath ${psLiteral(powershellExe())} -ArgumentList ${psLiteral(argLine)} -Verb RunAs -WindowStyle Hidden -PassThru } catch { exit ${UAC_CANCELLED} }`,
      '$null = $p.Handle',
      '$p.WaitForExit()',
      'exit 0',
    ].join('; ');
    const res = await ps(launcher, timeout);
    if (res.code === UAC_CANCELLED) return 'cancelled';
    const raw = await fs.readFile(resultFile, 'utf8').catch(() => '');
    let rows: { i?: unknown; ok?: unknown; bytes?: unknown; err?: unknown }[] = [];
    try {
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, '').trim() || '[]') as unknown;
      rows = Array.isArray(parsed) ? parsed : [parsed as object];
    } catch {
      rows = [];
    }
    return ops.map((_, i) => {
      const row = rows.find((r) => Number(r?.i) === i);
      if (!row) return { ok: false, bytes: 0, error: 'Windows did not report a result' };
      const bytes = Number(row.bytes);
      return { ok: row.ok === true, bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0, error: typeof row.err === 'string' ? row.err.slice(0, 200) : '' };
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Runs the operations with administrator rights behind one Windows prompt (more only when there are very many).
 * Every operation is validated first; a refused one never reaches the script. Results keep the input order.
 */
export async function runElevatedOps(ops: readonly ElevatedOp[], timeout = 45 * 60_000): Promise<OpResult[]> {
  const out: OpResult[] = ops.map(() => ({ ok: false, bytes: 0, error: 'Not run' }));
  if (process.platform !== 'win32' || ops.length === 0) return out;
  const env = winEnv();
  const allowed: number[] = [];
  ops.forEach((o, i) => {
    const why = refuseOp(o, env);
    if (why) out[i] = { ok: false, bytes: 0, error: `Refused: ${why}` };
    else allowed.push(i);
  });

  let batch: number[] = [];
  const batches: number[][] = [];
  for (const i of allowed) {
    const next = [...batch, i];
    if (batch.length > 0 && buildScript(next.map((n) => ops[n]), env, 'x'.repeat(80)).length > MAX_SCRIPT_CHARS) {
      batches.push(batch);
      batch = [i];
    } else batch = next;
  }
  if (batch.length) batches.push(batch);

  for (const idx of batches) {
    for (const i of idx) {
      const o = ops[i];
      if (o.op === 'regdel') await fs.mkdir(path.dirname(o.backup), { recursive: true }).catch(() => undefined);
    }
    const res = await runBatch(idx.map((i) => ops[i]), env, timeout);
    if (res === 'cancelled') {
      for (const i of idx) out[i] = { ok: false, bytes: 0, error: 'Permission was not given' };
      // one "No" answers for the rest too; do not ask again
      for (const rest of batches.slice(batches.indexOf(idx) + 1)) for (const i of rest) out[i] = { ok: false, bytes: 0, error: 'Permission was not given' };
      break;
    }
    idx.forEach((i, n) => (out[i] = res[n]));
  }
  return out;
}

/* ---------- macOS ---------- */

const MAC_ROOTS = ['/Library/Application Support', '/Library/LaunchAgents', '/Library/LaunchDaemons', '/Library/PrivilegedHelperTools', '/Library/Preferences', '/Library/Caches', '/Library/Logs'];
const MAC_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,200}$/;

export type MacAdminOp = { op: 'remove'; path: string } | { op: 'forget'; pkg: string };

export function refuseMacOp(o: MacAdminOp): string | null {
  if (o.op === 'forget') return /^[A-Za-z0-9][A-Za-z0-9._-]{2,200}$/.test(o.pkg) && !o.pkg.startsWith('com.apple.') ? null : 'not a plain package id';
  const dir = path.posix.dirname(o.path);
  const name = path.posix.basename(o.path);
  if (!MAC_ROOTS.includes(dir)) return 'outside the shared Library folders';
  if (!MAC_NAME.test(name) || name.startsWith('com.apple.') || name === 'Apple') return 'not a plain name';
  return null;
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const appleScriptString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** Removes shared-Library leftovers behind one macOS password prompt. Permanent. */
export async function runMacAdminOps(ops: readonly MacAdminOp[]): Promise<OpResult[]> {
  const out: OpResult[] = ops.map(() => ({ ok: false, bytes: 0, error: 'Not run' }));
  if (process.platform !== 'darwin' || ops.length === 0) return out;
  const cmds: string[] = [];
  ops.forEach((o, i) => {
    const why = refuseMacOp(o);
    if (why) {
      out[i] = { ok: false, bytes: 0, error: `Refused: ${why}` };
      return;
    }
    if (o.op === 'forget') cmds.push(`(/usr/sbin/pkgutil --forget ${shQuote(o.pkg)} >/dev/null 2>&1 && echo ok:${i}) || echo no:${i}`);
    else {
      const unload = o.path.startsWith('/Library/LaunchDaemons/') ? `/bin/launchctl bootout system ${shQuote(o.path)} >/dev/null 2>&1; ` : '';
      // -h style safety: refuse a symlink, then remove
      cmds.push(`(${unload}[ ! -L ${shQuote(o.path)} ] && /bin/rm -rf -- ${shQuote(o.path)} && echo ok:${i}) || echo no:${i}`);
    }
  });
  if (cmds.length === 0) return out;
  const res = await run('/usr/bin/osascript', ['-e', `do shell script ${appleScriptString(cmds.join('; '))} with administrator privileges`], 180_000);
  if (!res.ok) {
    for (let i = 0; i < out.length; i++) if (out[i].error === 'Not run') out[i].error = 'Permission was not given';
    return out;
  }
  for (const m of res.stdout.matchAll(/(ok|no):(\d+)/g)) {
    const i = Number(m[2]);
    if (out[i]) out[i] = m[1] === 'ok' ? { ok: true, bytes: 0, error: '' } : { ok: false, bytes: 0, error: 'macOS did not allow it' };
  }
  return out;
}
