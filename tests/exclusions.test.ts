import { describe, expect, it } from 'vitest';
import { holdsExcluded, isExcluded } from '../electron/services/exclusions';

describe('isExcluded', () => {
  const list = ['C:\\Users\\Alex\\Photos', '/Users/alex/Work/'];

  it('matches the excluded path itself and anything inside it', () => {
    expect(isExcluded('C:\\Users\\Alex\\Photos', list, true)).toBe(true);
    expect(isExcluded('C:\\Users\\Alex\\Photos\\2024\\a.jpg', list, true)).toBe(true);
    expect(isExcluded('/Users/alex/Work/report.docx', list, true)).toBe(true);
  });

  it('does not match a sibling that only shares a prefix', () => {
    expect(isExcluded('C:\\Users\\Alex\\Photos2', list, true)).toBe(false);
    expect(isExcluded('C:\\Users\\Alex\\Photos2\\a.jpg', list, true)).toBe(false);
  });

  it('ignores case on Windows and macOS only', () => {
    expect(isExcluded('c:\\users\\alex\\PHOTOS\\a.jpg', list, true)).toBe(true);
    expect(isExcluded('/users/alex/work/a', list, false)).toBe(false);
  });

  it('treats an empty entry as nothing, not as everything', () => {
    expect(isExcluded('/anything', [''], true)).toBe(false);
    expect(isExcluded('/anything', [], true)).toBe(false);
  });
});

describe('holdsExcluded', () => {
  it('is true for a folder that contains an excluded path', () => {
    expect(holdsExcluded('C:\\Users\\Alex', ['C:\\Users\\Alex\\Photos'], true)).toBe(true);
    expect(holdsExcluded('C:\\Users\\Alex\\Photos', ['C:\\Users\\Alex\\Photos'], true)).toBe(true);
  });
  it('is false for an unrelated folder or a prefix sibling', () => {
    expect(holdsExcluded('C:\\Users\\Al', ['C:\\Users\\Alex\\Photos'], true)).toBe(false);
    expect(holdsExcluded('C:\\Users\\Alex\\Music', ['C:\\Users\\Alex\\Photos'], true)).toBe(false);
  });
});
