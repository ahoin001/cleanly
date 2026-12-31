import { describe, expect, it } from 'vitest';
import { orphanVerdict, type OrphanCandidate } from '../electron/services/logic/orphans';

const now = Date.UTC(2026, 11, 1);
const old = now - 400 * 86_400_000;
const installed = [
  { name: 'Zoom Workplace', publisher: 'Zoom Video Communications, Inc.', installDir: 'C:\\Program Files\\Zoom' },
  { name: 'Blender 4.2', publisher: 'Blender Foundation', installDir: 'C:\\Program Files\\Blender Foundation\\Blender 4.2' },
  { name: 'Visual Studio Code', publisher: 'Microsoft Corporation' },
  { name: 'Figma', bundleId: 'com.figma.Desktop' },
];
const c = (name: string, over: Partial<OrphanCandidate> = {}): OrphanCandidate => ({ name, path: `C:\\Users\\Sam\\AppData\\Roaming\\${name}`, base: 'user', newestMs: old, ...over });

describe('orphanVerdict', () => {
  it('offers a quiet folder nobody claims', () => {
    expect(orphanVerdict(c('OldPhotoTool'), installed, now)?.confidence).toBe('low');
    expect(orphanVerdict(c('OldPhotoTool', { base: 'programs', path: 'C:\\Program Files\\OldPhotoTool' }), installed, now)?.confidence).toBe('medium');
  });
  it('leaves folders of installed apps alone, by name, publisher or vendor', () => {
    expect(orphanVerdict(c('Zoom'), installed, now)).toBeNull();
    expect(orphanVerdict(c('ZoomVideo'), installed, now)).toBeNull();
    expect(orphanVerdict(c('Blender Foundation'), installed, now)).toBeNull();
    expect(orphanVerdict(c('Code'), installed, now)).toBeNull();
    expect(orphanVerdict(c('com.figma.Desktop'), installed, now)).toBeNull();
    expect(orphanVerdict(c('figma-agent'), installed, now)).toBeNull();
  });
  it('leaves a folder that holds an installed app alone', () => {
    expect(orphanVerdict(c('Tools', { path: 'C:\\Program Files\\Blender Foundation', base: 'programs' }), installed, now)).toBeNull();
  });
  it('leaves anything recently used alone', () => {
    expect(orphanVerdict(c('OldPhotoTool', { newestMs: now - 30 * 86_400_000 }), installed, now)).toBeNull();
    expect(orphanVerdict(c('OldPhotoTool', { newestMs: 0 }), installed, now)).toBeNull();
  });
  it('never offers system, driver or shared folders', () => {
    for (const name of ['Microsoft', 'Common Files', 'NVIDIA Corporation', 'Packages', 'Windows Defender', 'MicrosoftEdge', '.cache', '{ABC-123}', 'Temp', 'com.apple.Safari']) {
      expect(orphanVerdict(c(name), installed, now), name).toBeNull();
    }
  });
});
