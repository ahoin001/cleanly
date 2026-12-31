import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
  // the real module only exists inside Electron
  resolve: { alias: { electron: path.resolve(import.meta.dirname, 'tests/electron-stub.ts') } },
});
