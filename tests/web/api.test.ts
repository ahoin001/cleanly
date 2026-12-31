import { describe, expect, it } from 'vitest';
import { API_METHODS } from '../../shared/types';
import { createMockApi } from '../../src/mock';

// The demo API must implement the whole contract (TypeScript enforces that), so its keys are the full method list.
// A method missing from API_METHODS would never be wired to the main process.
describe('API_METHODS', () => {
  it('lists every method of the API', () => {
    const all = Object.keys(createMockApi()).filter((k) => k !== 'onProgress').sort();
    expect([...API_METHODS].sort()).toEqual(all);
  });
});
