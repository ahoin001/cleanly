import { execFile } from 'node:child_process';
import path from 'node:path';

export const systemRoot = () => process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
export const sys32 = (...p: string[]) => path.join(systemRoot(), 'System32', ...p);
export const powershellExe = () => sys32('WindowsPowerShell', 'v1.0', 'powershell.exe');

/** A PowerShell single-quoted literal: nothing inside it is expanded. */
export const psLiteral = (s: string) => `'${s.replace(/'/g, "''")}'`;

export interface PsResult {
  ok: boolean;
  code: number | null;
  stdout: string;
}

/** Runs a PowerShell script (Windows only). Output is UTF-8. Never throws. */
export function ps(script: string, timeout = 30_000): Promise<PsResult> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, code: null, stdout: '' });
      return;
    }
    const full = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${script}`;
    execFile(
      powershellExe(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', full],
      { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as unknown as { code: number }).code : null) : 0;
        resolve({ ok: !err, code, stdout: String(stdout ?? '') });
      },
    );
  });
}

/** Runs a script that ends in `| ConvertTo-Json` and returns its rows; [] on any failure. */
export async function psRows<T>(script: string, timeout = 30_000): Promise<T[]> {
  const res = await ps(script, timeout);
  if (!res.ok) return [];
  try {
    const parsed = JSON.parse(res.stdout.trim() || '[]') as unknown;
    return (Array.isArray(parsed) ? parsed : [parsed]).filter((r) => r && typeof r === 'object') as T[];
  } catch {
    return [];
  }
}

/** Plain command, no shell. Never throws. */
export function run(file: string, args: string[], timeout = 15_000): Promise<PsResult> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as unknown as { code: number }).code : null) : 0;
      resolve({ ok: !err, code, stdout: String(stdout ?? '') });
    });
  });
}
