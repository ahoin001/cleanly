/** Plain-language notes on well-known folders and files, so a size on the Space Map comes with advice. */

export type Advice = 'safe' | 'review' | 'keep';
export interface FolderNote {
  note: string;
  advice: Advice;
}

interface Ctx {
  platform: 'win32' | 'darwin' | 'linux';
  home: string;
}

type Rule = [RegExp, Advice, string];

// Matched against the path relative to the home folder, with forward slashes, lower case.
const HOME_RULES: Rule[] = [
  [/^appdata\/local\/temp$/, 'safe', 'Temporary files. Cleanup removes the ones no app is using.'],
  [/^appdata\/local\/crashdumps$/, 'safe', 'Memory dumps from crashed apps. Cleanup can remove them.'],
  [/^appdata\/local\/packages$/, 'keep', 'Data of Microsoft Store apps. Remove an app from Applications instead of deleting its folder here.'],
  [/^appdata\/local\/microsoft$/, 'keep', 'Windows and Microsoft app data. Do not delete by hand.'],
  [/^appdata\/local\/docker$/, 'review', 'Docker images and containers. Shrink it from Docker Desktop (Clean up), not by deleting files.'],
  [/^appdata\/local\/(npm-cache|pip|yarn|pnpm|pnpm-store|nuget)$/, 'safe', 'A package download cache. Cleanup lists it under Developer caches.'],
  [/^appdata\/(local|locallow|roaming)$/, 'keep', 'Settings and data of your apps. Look inside for big folders of apps you no longer use.'],
  [/^appdata$/, 'keep', 'Settings and data of your apps. Look inside rather than deleting it.'],
  [/^library\/caches$/, 'safe', 'App caches. Cleanup removes them and apps rebuild what they need.'],
  [/^library\/logs$/, 'safe', 'Diagnostic logs. Cleanup can remove them.'],
  [/^library\/developer\/xcode\/deriveddata$/, 'safe', 'Xcode build output. Xcode rebuilds it on the next build.'],
  [/^library\/developer\/coresimulator$/, 'review', 'iOS simulators and their data. Remove unused simulators from Xcode.'],
  [/^library\/application support\/mobilesync$/, 'review', 'iPhone and iPad backups. Delete old ones from Finder (Manage Backups).'],
  [/^library\/containers\/com\.docker\.docker$/, 'review', 'Docker images and containers. Shrink it from Docker Desktop.'],
  [/^library\/mobile documents$/, 'keep', 'iCloud Drive. Deleting here deletes from iCloud too.'],
  [/^library\/(application support|containers|group containers|preferences)$/, 'keep', 'Settings and data of your apps. Look inside for apps you no longer use.'],
  [/^library$/, 'keep', 'Settings and data of your apps. Look inside rather than deleting it.'],
  [/^\.(npm|gradle|m2|nuget|cargo|rustup|cache|pnpm-store|bun)$/, 'review', 'Downloaded packages and tools for development. Safe to clear, but the next build downloads them again.'],
  [/^go\/pkg$/, 'review', 'Downloaded Go modules. Safe to clear; the next build downloads them again.'],
  [/^\.(docker|vscode|android)$/, 'review', 'Developer tool data. Check inside before removing anything.'],
  [/^\.(ssh|gnupg|aws|kube)$/, 'keep', 'Keys and sign-in details. Never delete these to save space.'],
  [/^\.trash$/, 'safe', 'Your Trash. Empty it to get this space back.'],
  [/^(onedrive( - .+)?|dropbox|google drive|icloud drive)$/, 'keep', 'A cloud folder. Deleting here deletes from the cloud too. Use "Free up space" in its menu instead.'],
  [/^downloads$/, 'review', 'Your downloads. Old installers and archives here are often safe to remove.'],
];

// Matched against the full path with forward slashes, lower case, drive letter removed ("/windows/temp").
const SYSTEM_RULES: Rule[] = [
  [/^\/windows\.old$/, 'safe', 'Your previous Windows version. Remove it with Windows Storage settings (Cleanup recommendations).'],
  [/^\/windows\/softwaredistribution$/, 'review', 'Windows Update downloads. Cleanup can clear the installers it has already used.'],
  [/^\/windows\/winsxs$/, 'keep', 'The Windows component store. Never delete by hand; Cleanup can ask Windows to shrink it.'],
  [/^\/windows\/installer$/, 'keep', 'Needed to repair and uninstall apps. Do not delete.'],
  [/^\/windows\/temp$/, 'safe', 'System temporary files. Cleanup removes the ones not in use.'],
  [/^\/windows$/, 'keep', 'Windows itself. Do not delete anything here by hand.'],
  [/^\/hiberfil\.sys$/, 'review', 'Used for hibernation and fast startup. Turning hibernation off in Windows removes it.'],
  [/^\/(pagefile|swapfile)\.sys$/, 'keep', 'Virtual memory Windows uses when RAM runs out. Leave it.'],
  [/^\/programdata\/package cache$/, 'keep', 'Installers kept so apps can be repaired or uninstalled. Deleting them breaks uninstalling.'],
  [/^\/programdata\/docker$/, 'review', 'Docker images and containers. Shrink it from Docker Desktop.'],
  [/^\/programdata$/, 'keep', 'Data shared by installed apps. Look inside for apps you no longer use.'],
  [/^\/program files( \(x86\))?$/, 'keep', 'Installed apps. Uninstall an app from Applications instead of deleting its folder.'],
  [/^\/program files\/windowsapps$/, 'keep', 'Microsoft Store apps. Remove them from Applications.'],
  [/^\/(\$recycle\.bin|\.trashes)$/, 'safe', 'Deleted files waiting in the bin. Empty it to get this space back.'],
  [/^\/system volume information$/, 'keep', 'Restore points and drive bookkeeping. Manage restore points in Windows System Protection.'],
  [/^\/users$/, 'keep', 'Everyone\u2019s personal folders on this computer.'],
  [/^\/applications$/, 'keep', 'Installed apps. Uninstall from Applications instead of deleting here.'],
  [/^\/(system|usr|bin|sbin|private|library)$/, 'keep', 'Part of the operating system. Do not delete.'],
];

// Matched against the name alone, anywhere.
const NAME_RULES: Rule[] = [
  [/^node_modules$/, 'review', 'Packages a JavaScript project downloaded. Safe to delete for projects you are not working on; "npm install" brings them back.'],
  [/^(\.venv|venv|__pycache__|\.tox)$/, 'review', 'Python environment or cache. Safe to delete for projects you are not working on.'],
  [/^(\.gradle|\.next|\.nuxt|\.turbo|\.parcel-cache)$/, 'review', 'Build cache of a project. It is rebuilt on the next build.'],
  [/^steamapps$/, 'review', 'Installed Steam games. Uninstall games from Steam to free this space.'],
  [/^shadercache$/, 'safe', 'Compiled graphics shaders. Games rebuild them, with a short stutter the first time.'],
  [/\.(vhdx|vmdk|vdi|qcow2)$/, 'review', 'A virtual machine disk (WSL, Docker or a VM). Shrink or remove it from the tool that owns it.'],
  [/\.(iso|dmg)$/, 'review', 'A disk image, usually an installer you can download again.'],
];

const slash = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');

export function describePath(p: string, ctx: Ctx): FolderNote | null {
  const full = slash(p);
  const home = slash(ctx.home);
  const lower = full.toLowerCase();
  const hit = (rules: Rule[], subject: string): FolderNote | null => {
    for (const [re, advice, note] of rules) if (re.test(subject)) return { note, advice };
    return null;
  };
  if (home && lower.startsWith(`${home.toLowerCase()}/`)) {
    const rel = lower.slice(home.length + 1);
    const found = hit(HOME_RULES, rel);
    if (found) return found;
  } else {
    const noDrive = lower.replace(/^[a-z]:/, '') || '/';
    const found = hit(SYSTEM_RULES, noDrive);
    if (found) return found;
  }
  const name = lower.slice(lower.lastIndexOf('/') + 1);
  return hit(NAME_RULES, name);
}
