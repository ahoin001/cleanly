import { describe, expect, it } from 'vitest';
import { buildScript, refuseOp, type ElevatedOp, type WinEnv } from '../electron/services/logic/elevated';
import { plausibleInstallDir } from '../electron/services/logic/installDir';

const env: WinEnv = {
  systemRoot: 'C:\\Windows',
  programFiles: ['C:\\Program Files', 'C:\\Program Files (x86)'],
  programData: 'C:\\ProgramData',
  publicDir: 'C:\\Users\\Public',
  backupDir: 'C:\\Users\\A\\AppData\\Roaming\\Cleanly\\backups',
};
const ok = (o: ElevatedOp) => refuseOp(o, env) === null;

describe('refuseOp', () => {
  it('allows an app folder in Program Files or ProgramData and nothing else', () => {
    expect(ok({ op: 'rmdir', path: 'C:\\Program Files\\Foo' })).toBe(true);
    expect(ok({ op: 'rmdir', path: 'C:\\Program Files (x86)\\Vendor\\Foo' })).toBe(true);
    expect(ok({ op: 'rmdir', path: 'C:\\ProgramData\\Foo' })).toBe(true);
    for (const p of [
      'C:\\Program Files', 'C:\\Program Files\\', 'C:\\', 'C:\\Windows\\Temp\\x', 'C:\\Users\\A\\Documents', 'D:\\Games\\Foo',
      'C:\\Program Files\\Common Files\\Foo', 'C:\\Program Files\\WindowsApps\\x', 'C:\\Program Files\\Windows Defender',
      'C:\\ProgramData\\Microsoft\\Windows', 'C:\\ProgramData\\Package Cache\\{x}', 'C:\\Program Files\\Foo\\..\\Common Files',
      'C:\\Program Files\\Foo.', 'C:\\Program Files\\Foo \\x', '\\\\server\\share\\Foo', 'Program Files\\Foo',
      'C:\\Program Files\\Foo" & calc', 'C:\\Program Files\\%TEMP%', 'C:\\Program Files\\Fo*', "C:\\Program Files\\a`b", 'C:\\Program Files\\$x',
    ]) {
      expect(ok({ op: 'rmdir', path: p }), p).toBe(false);
    }
  });

  it('allows single files only when they are shared shortcuts', () => {
    expect(ok({ op: 'rmfile', path: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Foo\\Foo.lnk' })).toBe(true);
    expect(ok({ op: 'rmfile', path: 'C:\\Users\\Public\\Desktop\\Foo.lnk' })).toBe(true);
    expect(ok({ op: 'rmfile', path: 'C:\\Windows\\System32\\drivers\\etc\\hosts' })).toBe(false);
    expect(ok({ op: 'rmfile', path: 'C:\\Windows\\System32\\x.lnk' })).toBe(false);
  });

  it('allows vendor keys and uninstall entries under HKLM\\SOFTWARE, with a backup in our folder', () => {
    const backup = `${env.backupDir}\\1\\a.reg`;
    expect(ok({ op: 'regdel', key: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Foo', backup })).toBe(true);
    expect(ok({ op: 'regdel', key: 'HKLM\\SOFTWARE\\WOW6432Node\\Vendor\\Foo', backup })).toBe(true);
    expect(ok({ op: 'regdel', key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{GUID-1}', backup })).toBe(true);
    for (const key of [
      'HKLM\\SOFTWARE', 'HKLM\\SOFTWARE\\Microsoft', 'HKLM\\SOFTWARE\\Microsoft\\Windows', 'HKLM\\SOFTWARE\\Classes\\.txt',
      'HKLM\\SOFTWARE\\WOW6432Node', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Foo', 'HKCR\\Foo', 'HKLM\\SOFTWARE\\Policies\\Foo',
      'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM\\SOFTWARE\\Foo" /f & calc',
    ]) {
      expect(ok({ op: 'regdel', key, backup }), key).toBe(false);
    }
    expect(ok({ op: 'regdel', key: 'HKLM\\SOFTWARE\\Foo', backup: 'C:\\Windows\\System32\\x.reg' })).toBe(false);
  });

  it('limits values to startup entries, imports to our own backups, and refuses Windows tasks', () => {
    expect(ok({ op: 'regdelval', key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', value: 'Foo' })).toBe(true);
    expect(ok({ op: 'regdelval', key: 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon', value: 'Shell' })).toBe(false);
    expect(ok({ op: 'regimport', file: `${env.backupDir}\\1\\a.reg` })).toBe(true);
    expect(ok({ op: 'regimport', file: 'C:\\Users\\A\\Downloads\\evil.reg' })).toBe(false);
    expect(ok({ op: 'regimport', file: `${env.backupDir}\\..\\..\\evil.reg` })).toBe(false);
    expect(ok({ op: 'taskdel', path: '\\', name: 'FooUpdater' })).toBe(true);
    expect(ok({ op: 'taskdel', path: '\\Microsoft\\Windows\\Defrag\\', name: 'ScheduledDefrag' })).toBe(false);
    expect(ok({ op: 'svcdel', name: 'FooSvc' })).toBe(true);
    expect(ok({ op: 'svcdel', name: 'Foo" & calc' })).toBe(false);
  });
});

describe('buildScript', () => {
  it('quotes every value as a literal, so a quote in a name cannot end the string', () => {
    const script = buildScript([{ op: 'svcdel', name: "it's" }], env, 'C:\\out.json');
    expect(script).toContain("$n='it''s'");
  });
  it('records one result per operation and writes them to the result file', () => {
    const script = buildScript([{ op: 'deliveryCache' }, { op: 'componentCleanup' }], env, 'C:\\Temp\\r.json');
    expect(script.match(/\$r\+=@\{i=0;ok=\$true/g)).toHaveLength(1);
    expect(script.match(/\$r\+=@\{i=1;ok=\$true/g)).toHaveLength(1);
    expect(script).toContain("Set-Content -LiteralPath 'C:\\Temp\\r.json'");
  });
});

describe('plausibleInstallDir', () => {
  const win = { platform: 'win32' as const, home: 'C:\\Users\\A', systemRoot: 'C:\\Windows', programDirs: ['C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData'] };
  it('accepts real app folders', () => {
    for (const d of ['C:\\Program Files\\Foo', 'C:\\Program Files (x86)\\Vendor\\Foo\\', 'C:\\Users\\A\\AppData\\Local\\Programs\\Foo', 'D:\\Games\\Foo', 'C:\\Users\\A\\AppData\\Local\\Discord']) {
      expect(plausibleInstallDir(d, win), d).toBe(true);
    }
  });
  it('rejects roots, shared folders and anything that holds the home folder', () => {
    for (const d of [
      undefined, '', 'C:\\', 'D:\\', 'C:\\Program Files', 'C:\\Program Files\\Common Files', 'C:\\Windows', 'C:\\Windows\\System32',
      'C:\\Users', 'C:\\Users\\A', 'C:\\Users\\A\\Documents', 'C:\\Users\\A\\AppData\\Local', 'C:\\Users\\A\\AppData\\Local\\Programs',
      'C:\\ProgramData', 'relative\\dir', '\\\\server\\share\\x', 'C:\\Program Files\\Foo\\..\\..',
    ]) {
      expect(plausibleInstallDir(d, win), String(d)).toBe(false);
    }
  });
  it('works for macOS bundles', () => {
    const mac = { platform: 'darwin' as const, home: '/Users/a' };
    expect(plausibleInstallDir('/Applications/Foo.app', mac)).toBe(true);
    expect(plausibleInstallDir('/Applications', mac)).toBe(false);
    expect(plausibleInstallDir('/System/Applications/Mail.app', mac)).toBe(false);
    expect(plausibleInstallDir('/Users/a', mac)).toBe(false);
  });
});
