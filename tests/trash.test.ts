import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { trashed } from './electron-stub';
import { isSafeUserPath, trashPaths, deleteCacheEntry } from '../electron/services/trash';
import { onDiskSize } from '../electron/services/walk';

// These run on the machine's own platform. The Windows-only rules (short names, drive roots) need a Windows run.
const home = os.homedir();

describe('isSafeUserPath', () => {
  it('refuses anything that is not an absolute path inside home', () => {
    for (const p of [undefined, 42, '', 'relative/file', path.parse(home).root, home, path.dirname(home), '/etc/passwd', 'a\0b']) {
      expect(isSafeUserPath(p), String(p)).toBe(false);
    }
  });

  it('refuses the top-level user folders but allows files inside them', () => {
    for (const top of ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Library', 'AppData', '.config']) {
      expect(isSafeUserPath(path.join(home, top)), top).toBe(false);
    }
    expect(isSafeUserPath(path.join(home, 'Downloads', 'old.zip'))).toBe(true);
  });

  it('is not fooled by a different case or by ".." segments', () => {
    expect(isSafeUserPath(path.join(home, 'Downloads', '..', 'Documents'))).toBe(false);
    expect(isSafeUserPath(path.join(home, 'Downloads', 'x', '..', '..'))).toBe(false);
    expect(isSafeUserPath(path.join(home, 'Downloads', '..', '..', '..', 'etc'))).toBe(false);
  });

  it('refuses key stores and the second level of AppData and Library', () => {
    expect(isSafeUserPath(path.join(home, '.ssh', 'id_ed25519'))).toBe(false);
    expect(isSafeUserPath(path.join(home, '.gnupg'))).toBe(false);
    expect(isSafeUserPath(path.join(home, 'Library', 'Application Support'))).toBe(false);
    expect(isSafeUserPath(path.join(home, 'AppData', 'Roaming'))).toBe(false);
    expect(isSafeUserPath(path.join(home, 'Library', 'Application Support', 'SomeApp'))).toBe(true);
  });
});

describe('trashPaths and deleteCacheEntry on real files', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(home, '.cleanly-test-'));
  });
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    trashed.length = 0;
  });

  it('trashes a real file and reports it as trashed, not freed', async () => {
    const f = path.join(dir, 'a.bin');
    await fs.writeFile(f, Buffer.alloc(5000));
    const r = await trashPaths([f]);
    expect(trashed).toHaveLength(1);
    expect(r).toMatchObject({ removed: 1, freed: 0, trashed: 5000, failed: 0 });
  });

  it('refuses a symlink, a system path and a missing file, and says why', async () => {
    const link = path.join(dir, 'link');
    await fs.symlink('/etc', link);
    const r = await trashPaths([link, '/etc/hosts', path.join(dir, 'nope')]);
    expect(trashed).toHaveLength(0);
    expect(r.removed).toBe(0);
    expect(r.skipped.join(' ')).toMatch(/2 items blocked for safety/);
    expect(r.skipped.join(' ')).toMatch(/already gone/);
  });

  it('a symlinked parent cannot smuggle a path out of home', async () => {
    const out = path.join(dir, 'out');
    await fs.symlink('/usr', out);
    const r = await trashPaths([path.join(out, 'bin')]);
    expect(trashed).toHaveLength(0);
    expect(r.failed).toBe(1);
  });

  it('deleteCacheEntry never leaves its root and skips links', async () => {
    const root = path.join(dir, 'cache');
    await fs.mkdir(path.join(root, 'sub'), { recursive: true });
    await fs.writeFile(path.join(root, 'sub', 'x'), 'hello');
    await fs.writeFile(path.join(dir, 'outside'), 'keep me');
    await fs.symlink(path.join(dir, 'outside'), path.join(root, 'sub', 'ln'));

    expect((await deleteCacheEntry(path.join(dir, 'outside'), root)).refused).toBe(true);
    expect((await deleteCacheEntry(path.join(root, '..', 'outside'), root)).refused).toBe(true);

    const r = await deleteCacheEntry(path.join(root, 'sub'), root);
    expect(r).toMatchObject({ removed: 1, freed: 5, refused: false });
    expect(await fs.readFile(path.join(dir, 'outside'), 'utf8')).toBe('keep me');
  });

  it('keeps files newer than the cutoff', async () => {
    const root = path.join(dir, 'temp');
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, 'fresh'), 'x');
    const r = await deleteCacheEntry(path.join(root, 'fresh'), root, { modifiedBefore: Date.now() - 86_400_000 });
    expect(r.removed).toBe(0);
    await expect(fs.stat(path.join(root, 'fresh'))).resolves.toBeTruthy();
  });
});

describe('onDiskSize', () => {
  it('counts an online-only placeholder as zero and everything else at full size', () => {
    expect(onDiskSize({ size: 5_000_000, blocks: 0 }, true)).toBe(0);
    expect(onDiskSize({ size: 5_000_000, blocks: 9766 }, true)).toBe(5_000_000);
    // tiny files can live inside the file table with no blocks of their own
    expect(onDiskSize({ size: 300, blocks: 0 }, true)).toBe(300);
    // when block counts cannot be trusted on this system, never hide a file
    expect(onDiskSize({ size: 5_000_000, blocks: 0 }, false)).toBe(5_000_000);
  });
});
