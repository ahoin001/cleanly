import { describe, expect, it } from 'vitest';
import { parseUninstallCommand } from '../electron/services/logic/command';

const none = () => false;

describe('parseUninstallCommand', () => {
  it('reads a quoted program and keeps its switches', () => {
    expect(parseUninstallCommand('"C:\\Program Files\\Foo\\unins000.exe" /SILENT', none)).toEqual({
      file: 'C:\\Program Files\\Foo\\unins000.exe', args: '/SILENT', kind: 'exe',
    });
  });

  it('finds the program in an unquoted path with spaces by checking which file exists', () => {
    const real = 'C:\\Program Files\\Foo Bar\\uninst.exe';
    expect(parseUninstallCommand(`${real} /S _?=C:\\Program Files\\Foo Bar`, (p) => p === real)).toEqual({
      file: real, args: '/S _?=C:\\Program Files\\Foo Bar', kind: 'exe',
    });
  });

  it('falls back to the first .exe when nothing exists, so a missing uninstaller is reported as missing', () => {
    expect(parseUninstallCommand('C:\\Gone\\uninst.exe /S', none)?.file).toBe('C:\\Gone\\uninst.exe');
  });

  it('turns MsiExec /I into /X and keeps the product code', () => {
    const cmd = parseUninstallCommand('MsiExec.exe /I{AC76BA86-7AD7-1033-7B44-AC0F074E4100}', none);
    expect(cmd).toEqual({ file: 'msiexec.exe', args: '/X{AC76BA86-7AD7-1033-7B44-AC0F074E4100}', kind: 'msi', productCode: '{AC76BA86-7AD7-1033-7B44-AC0F074E4100}' });
    expect(parseUninstallCommand('"C:\\Windows\\System32\\msiexec.exe" /X {AC76BA86-7AD7-1033-7B44-AC0F074E4100} /qb', none)?.kind).toBe('msi');
  });

  it('refuses msiexec without a product code', () => {
    expect(parseUninstallCommand('msiexec.exe /?', none)).toBeNull();
  });

  it('marks helper programs such as rundll32 so they are not mistaken for the app', () => {
    expect(parseUninstallCommand('rundll32.exe dfshim.dll,ShArpMaintain Foo.application', none)).toMatchObject({ kind: 'other', file: 'rundll32.exe' });
    expect(parseUninstallCommand('"C:\\Windows\\System32\\cmd.exe" /c del x', none)?.kind).toBe('other');
  });

  it('refuses junk', () => {
    for (const bad of [null, 42, '', '   ', '"unterminated', 'C:\\Foo\\readme.txt', 'a\0b.exe']) {
      expect(parseUninstallCommand(bad, none), String(bad)).toBeNull();
    }
  });
});
