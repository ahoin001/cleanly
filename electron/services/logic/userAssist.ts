/**
 * Windows keeps a per-user record of programs started from Explorer (HKCU ...\Explorer\UserAssist).
 * Value names are ROT13; the 72-byte data holds a run count (offset 4) and the last start as a FILETIME (offset 60).
 */

export function rot13(s: string): string {
  return s.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

const FILETIME_EPOCH_MS = 11_644_473_600_000;

/** Last start in epoch ms from a UserAssist value's hex data ("00000000 0c000000 ..." without spaces), or null. */
export function lastRunFromHex(hex: string, now = Date.now()): number | null {
  const clean = hex.replace(/[^0-9a-f]/gi, '');
  if (clean.length < 136) return null;
  const buf = Buffer.from(clean, 'hex');
  if (buf.length < 68) return null;
  const ft = buf.readBigUInt64LE(60);
  if (ft === 0n) return null;
  const ms = Number(ft / 10_000n) - FILETIME_EPOCH_MS;
  // dates before 2000 or in the future are garbage
  return ms > 946_684_800_000 && ms <= now + 86_400_000 ? ms : null;
}

// Known-folder GUIDs UserAssist uses in place of real folders.
const KNOWN: Record<string, string> = {
  '{6d809377-6af0-444b-8957-a3773f02200e}': '%ProgramW6432%',
  '{7c5a40ef-a0fb-4bfc-874a-c0f2e0b9fa8e}': '%ProgramFiles(x86)%',
  '{1ac14e77-02e7-4e5d-b744-2eb1ae5198b7}': '%SystemRoot%\\System32',
  '{d65231b0-b2f1-4857-a4ce-a8e7c6ea7d27}': '%SystemRoot%\\SysWOW64',
  '{f38bf404-1d43-42f2-9305-67de0b28fc23}': '%SystemRoot%',
  '{f1b32785-6fba-4fcf-9d55-7b8e7f157091}': '%LOCALAPPDATA%',
  '{3eb685db-65f9-4cf6-a03a-e3ef65729f3d}': '%APPDATA%',
  '{62ab5d82-fdc1-4dc3-a9dd-070d1d495d97}': '%ProgramData%',
  '{5e6c858f-0e22-4760-9afe-ea3317b67173}': '%USERPROFILE%',
};

/** Decodes a value name to a path (with %VARS% left for the caller to expand), or null when it is not a program path. */
export function decodeUserAssistName(encoded: string): string | null {
  let name = rot13(encoded);
  const guid = /^\{[0-9a-f-]{36}\}/i.exec(name);
  if (guid) {
    const base = KNOWN[guid[0].toLowerCase()];
    if (!base) return null;
    name = base + name.slice(guid[0].length);
  }
  return /^(%[^%]+%|[a-zA-Z]:)\\.+\.exe$/i.test(name) ? name : null;
}
