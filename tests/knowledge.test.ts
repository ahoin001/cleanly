import { describe, expect, it } from 'vitest';
import { isCacheDirName } from '../electron/services/logic/cacheNames';
import { describePath } from '../electron/services/logic/folderKnowledge';
import { decodeUserAssistName, lastRunFromHex, rot13 } from '../electron/services/logic/userAssist';

const win = { platform: 'win32' as const, home: 'C:\\Users\\Sam' };
const mac = { platform: 'darwin' as const, home: '/Users/sam' };

describe('describePath', () => {
  it('knows system folders that must stay', () => {
    expect(describePath('C:\\Windows\\WinSxS', win)?.advice).toBe('keep');
    expect(describePath('C:\\Windows\\Installer', win)?.advice).toBe('keep');
    expect(describePath('C:\\pagefile.sys', win)?.advice).toBe('keep');
    expect(describePath('C:\\ProgramData\\Package Cache', win)?.advice).toBe('keep');
  });
  it('knows what is safe or worth a look', () => {
    expect(describePath('C:\\Windows.old', win)?.advice).toBe('safe');
    expect(describePath('C:\\hiberfil.sys', win)?.advice).toBe('review');
    expect(describePath('C:\\Users\\Sam\\AppData\\Local\\Temp', win)?.advice).toBe('safe');
    expect(describePath('/Users/sam/Library/Developer/Xcode/DerivedData', mac)?.advice).toBe('safe');
    expect(describePath('/Users/sam/Library/Application Support/MobileSync', mac)?.advice).toBe('review');
  });
  it('warns about cloud folders and keys', () => {
    expect(describePath('C:\\Users\\Sam\\OneDrive - Contoso', win)?.advice).toBe('keep');
    expect(describePath('/Users/sam/.ssh', mac)?.advice).toBe('keep');
  });
  it('recognises project folders by name anywhere', () => {
    expect(describePath('D:\\code\\site\\node_modules', win)?.advice).toBe('review');
    expect(describePath('C:\\Users\\Sam\\AppData\\Local\\Docker\\wsl\\data\\ext4.vhdx', win)?.advice).toBe('review');
  });
  it('says nothing about ordinary folders', () => {
    expect(describePath('C:\\Users\\Sam\\Documents\\Taxes', win)).toBeNull();
    expect(describePath('/Users/sam/Movies', mac)).toBeNull();
  });
  it('does not apply home rules outside the home folder', () => {
    expect(describePath('D:\\Downloads', win)).toBeNull();
  });
});

describe('isCacheDirName', () => {
  it('matches cache folders whatever the case', () => {
    expect(isCacheDirName('Cache')).toBe(true);
    expect(isCacheDirName('GPUCache')).toBe(true);
    expect(isCacheDirName('Code Cache')).toBe(true);
  });
  it('only trusts CacheStorage inside Service Worker', () => {
    expect(isCacheDirName('CacheStorage', 'Service Worker')).toBe(true);
    expect(isCacheDirName('CacheStorage', 'Default')).toBe(false);
  });
  it('does not match data that merely mentions a cache', () => {
    expect(isCacheDirName('Cached Projects')).toBe(false);
    expect(isCacheDirName('Local Storage')).toBe(false);
    expect(isCacheDirName('User Data')).toBe(false);
  });
});

describe('UserAssist', () => {
  it('decodes ROT13 names', () => {
    expect(rot13('P:\\Cebtenz Svyrf\\Ncc\\ncc.rkr')).toBe('C:\\Program Files\\App\\app.exe');
    expect(decodeUserAssistName('P:\\Cebtenz Svyrf\\Ncc\\ncc.rkr')).toBe('C:\\Program Files\\App\\app.exe');
  });
  it('maps known-folder GUIDs and ignores the rest', () => {
    expect(decodeUserAssistName(rot13('{6D809377-6AF0-444B-8957-A3773F02200E}\\App\\app.exe'))).toBe('%ProgramW6432%\\App\\app.exe');
    expect(decodeUserAssistName(rot13('{00000000-0000-0000-0000-000000000000}\\App\\app.exe'))).toBeNull();
    expect(decodeUserAssistName(rot13('Microsoft.Windows.Explorer'))).toBeNull();
  });
  it('reads the last start time', () => {
    const when = Date.UTC(2026, 5, 1, 12, 0, 0);
    const buf = Buffer.alloc(72);
    buf.writeUInt32LE(7, 4);
    buf.writeBigUInt64LE(BigInt(when + 11_644_473_600_000) * 10_000n, 60);
    expect(lastRunFromHex(buf.toString('hex'), when + 1000)).toBe(when);
  });
  it('rejects empty, short and impossible values', () => {
    expect(lastRunFromHex(Buffer.alloc(72).toString('hex'))).toBeNull();
    expect(lastRunFromHex('00ff')).toBeNull();
    const buf = Buffer.alloc(72);
    buf.writeBigUInt64LE(BigInt(Date.UTC(2099, 0, 1) + 11_644_473_600_000) * 10_000n, 60);
    expect(lastRunFromHex(buf.toString('hex'), Date.UTC(2026, 0, 1))).toBeNull();
  });
});
