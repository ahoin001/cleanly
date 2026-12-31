// Stand-in for the `electron` module so main-process services can be imported under Vitest.
import os from 'node:os';
import path from 'node:path';

export const trashed: string[] = [];

export const app = {
  getPath: (name: string) => path.join(os.tmpdir(), 'cleanly-test', name),
  getVersion: () => '0.0.0-test',
};
export const shell = {
  trashItem: async (p: string) => {
    trashed.push(p);
  },
  readShortcutLink: () => ({ target: '', args: '' }),
  openPath: async () => '',
  showItemInFolder: () => undefined,
};
export const safeStorage = { isEncryptionAvailable: () => false };
export const nativeImage = {};
export const dialog = {};
export const Notification = class {};
