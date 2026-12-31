import { describe, expect, it } from 'vitest';
import { scoreLeftover, type AppIdentity, type AppRef, type Candidate } from '../electron/services/logic/leftovers';
import { coreName, nameMatch, publisherTokens } from '../electron/services/logic/names';

const app = (over: Partial<AppIdentity>): AppIdentity => ({ id: 'x', name: 'Discord', exeNames: [], ...over });
const folder = (path: string, over: Partial<Candidate> = {}): Candidate => ({ kind: 'folder', path, name: path.replace(/^.*[\\/]/, ''), ...over });
const conf = (c: Candidate, a: AppIdentity, others: AppRef[] = []) => scoreLeftover(c, a, others)?.confidence ?? null;

describe('names', () => {
  it('drops versions and architecture from app names', () => {
    expect(coreName('Blender 4.2.3 (64-bit)')).toBe('blender');
    expect(coreName('Python 3.12')).toBe('python');
    expect(coreName('7-Zip 24.08 (x64)')).toBe('7zip');
  });
  it('keeps only identifying publisher words', () => {
    expect(publisherTokens('Zoom Video Communications, Inc.')).toEqual(['zoom']);
    expect(publisherTokens('Microsoft Corporation')).toEqual(['microsoft']);
    expect(publisherTokens(undefined)).toEqual([]);
  });
  it('matches exact, leading words and name-plus-version, nothing looser', () => {
    expect(nameMatch('discord', 'Discord')).toBe('exact');
    expect(nameMatch('Acrobat Reader', 'Adobe Acrobat Reader', 'Adobe')).toBe('exact');
    expect(nameMatch('Zoom', 'Zoom Workplace')).toBe('close');
    expect(nameMatch('Blender42', 'Blender 4.2.3')).toBe('close');
    expect(nameMatch('Discordia', 'Discord')).toBeNull();
    expect(nameMatch('Disc', 'Discord')).toBeNull();
    expect(nameMatch('My Discord Backups', 'Discord')).toBeNull();
  });
});

describe('scoreLeftover on Windows', () => {
  const discord = app({ name: 'Discord', publisher: 'Discord Inc.', installDir: 'C:\\Users\\A\\AppData\\Local\\Discord', exeNames: ['discord.exe', 'update.exe'] });

  it('is high inside the recorded install folder, whatever the name', () => {
    expect(conf(folder('C:\\Users\\A\\AppData\\Local\\Discord\\app-1.0.9'), discord)).toBe('high');
    expect(conf(folder('c:/users/a/appdata/local/discord'), discord)).toBe('high');
  });

  it('is medium for an exact name the publisher confirms, low when nothing confirms it', () => {
    expect(conf(folder('C:\\Users\\A\\AppData\\Roaming\\discord'), discord)).toBe('medium');
    const audacity = app({ name: 'Audacity 3.6.4', publisher: 'Muse Group' });
    expect(conf(folder('C:\\Users\\A\\AppData\\Roaming\\audacity'), audacity)).toBe('low');
    // three letters is too short to trust on its own
    const vlc = app({ name: 'VLC media player', publisher: 'VideoLAN' });
    expect(conf(folder('C:\\Users\\A\\AppData\\Roaming\\vlc'), vlc)).toBeNull();
  });

  it('never offers a vendor folder while another app from that vendor is installed', () => {
    const acrobat = app({ name: 'Adobe Acrobat Reader', publisher: 'Adobe' });
    const vendorDir = folder('C:\\Users\\A\\AppData\\Roaming\\Adobe');
    expect(conf(vendorDir, acrobat, [{ name: 'Adobe Photoshop 2025', publisher: 'Adobe' }])).toBeNull();
    expect(conf(vendorDir, acrobat, [{ name: 'Slack', publisher: 'Slack Technologies' }])).toBe('low');
    const ide = app({ name: 'PyCharm', publisher: 'JetBrains s.r.o.' });
    expect(conf(folder('C:\\Users\\A\\AppData\\Local\\JetBrains'), ide, [{ name: 'IntelliJ IDEA', publisher: 'JetBrains s.r.o.' }])).toBeNull();
  });

  it('offers the app folder inside a vendor folder even when the vendor is shared', () => {
    const acrobat = app({ name: 'Adobe Acrobat Reader', publisher: 'Adobe' });
    const c = folder('C:\\Users\\A\\AppData\\Roaming\\Adobe\\Acrobat Reader', { parentName: 'Adobe' });
    expect(conf(c, acrobat, [{ name: 'Adobe Photoshop 2025', publisher: 'Adobe' }])).toBe('medium');
  });

  it('never matches short or ordinary names on the name alone', () => {
    for (const [name, dir] of [['Go', 'go'], ['Git', 'Git'], ['R', 'R'], ['Node.js', 'node'], ['Notes', 'Notes']] as const) {
      expect(conf(folder(`C:\\Users\\A\\AppData\\Roaming\\${dir}`), app({ name, publisher: 'Someone Else' })), name).toBeNull();
    }
  });

  it('backs off when another installed app could own the folder', () => {
    const zoom = app({ name: 'Zoom', publisher: 'Zoom Video Communications' });
    const dir = folder('C:\\Users\\A\\AppData\\Roaming\\Zoom');
    expect(conf(dir, zoom)).toBe('medium');
    expect(conf(dir, zoom, [{ name: 'Zoom Rooms', publisher: 'Zoom Video Communications' }])).toBe('low');
    expect(conf(dir, zoom, [{ name: 'Zoom', publisher: 'Other' }])).toBeNull();
  });

  it('never offers system folders', () => {
    const ms = app({ name: 'Microsoft Teams', publisher: 'Microsoft Corporation' });
    for (const n of ['Microsoft', 'Packages', 'Temp', 'Programs', 'Windows']) {
      expect(conf(folder(`C:\\Users\\A\\AppData\\Local\\${n}`), ms), n).toBeNull();
    }
  });

  it('judges shortcuts, startup entries, tasks and services by what they run', () => {
    const lnk: Candidate = { kind: 'shortcut', path: 'C:\\Users\\A\\Desktop\\Discord.lnk', name: 'Discord.lnk', target: 'C:\\Users\\A\\AppData\\Local\\Discord\\Update.exe --processStart Discord.exe' };
    expect(conf(lnk, discord)).toBe('high');
    expect(conf({ ...lnk, target: '"C:\\Program Files\\Other\\Discord.exe"' }, discord)).toBe('medium');
    expect(conf({ ...lnk, name: 'Chat.lnk', target: '"C:\\Program Files\\Other\\Discord.exe"' }, discord)).toBeNull();
    expect(conf({ ...lnk, target: undefined }, discord)).toBeNull();
    expect(conf({ kind: 'service', path: 'DiscordSvc', name: 'DiscordSvc', target: '"C:\\Program Files\\Elsewhere\\svc.exe"' }, discord)).toBeNull();
  });

  it('treats the recorded uninstall key as high, and registry keys by name like folders', () => {
    expect(conf({ kind: 'registry', path: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Discord', name: 'Discord', recorded: true }, discord)).toBe('high');
    expect(conf({ kind: 'registry', path: 'HKCU\\Software\\Discord', name: 'Discord' }, discord)).toBe('medium');
    expect(conf({ kind: 'registry', path: 'HKCU\\Software\\Classes', name: 'Classes' }, discord)).toBeNull();
  });

  it('a folder holding the app\'s own program counts as confirmed', () => {
    const vlc = app({ name: 'VLC media player', publisher: 'VideoLAN', exeNames: ['vlc.exe'] });
    expect(conf(folder('D:\\Portable\\VLC media player', { hasAppExe: true }), vlc)).toBe('medium');
  });
});

describe('scoreLeftover on macOS', () => {
  const slack = app({ name: 'Slack', bundleId: 'com.tinyspeck.slackmacgap', installDir: '/Applications/Slack.app' });

  it('is high for the bundle id and its helpers', () => {
    expect(conf({ kind: 'file', path: '/Users/a/Library/Preferences/com.tinyspeck.slackmacgap.plist', name: 'com.tinyspeck.slackmacgap.plist' }, slack)).toBe('high');
    expect(conf(folder('/Users/a/Library/Saved Application State/com.tinyspeck.slackmacgap.savedState'), slack)).toBe('high');
    expect(conf(folder('/Users/a/Library/Caches/com.tinyspeck.slackmacgap.ShipIt'), slack)).toBe('high');
  });

  it('is medium for group containers and never touches Apple or a longer rival id', () => {
    expect(conf(folder('/Users/a/Library/Group Containers/BQR82RBBHL.com.tinyspeck.slackmacgap'), slack)).toBe('medium');
    expect(conf(folder('/Users/a/Library/Caches/com.apple.Safari'), app({ name: 'Safari', bundleId: 'com.apple.Safari' }))).toBeNull();
    const base = app({ name: 'Foo', bundleId: 'com.acme.foo' });
    expect(conf(folder('/Users/a/Library/Caches/com.acme.foo.pro'), base, [{ name: 'Foo Pro', bundleId: 'com.acme.foo.pro' }])).toBeNull();
  });

  it('uses the name for Application Support, confirmed by the bundle id', () => {
    expect(conf(folder('/Users/a/Library/Application Support/Slack'), slack)).toBe('low');
    const discord = app({ name: 'Discord', bundleId: 'com.hnc.Discord' });
    expect(conf(folder('/Users/a/Library/Application Support/discord'), discord)).toBe('medium');
  });
});
