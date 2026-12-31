// Data contracts shared by the Electron main process and the renderer.
// Sizes are bytes, times are epoch milliseconds.

export type IconName =
  | 'scan' | 'broom' | 'shield' | 'gauge' | 'apps' | 'bubbles' | 'file' | 'dupes' | 'history' | 'assist'
  | 'user' | 'game' | 'down' | 'chip' | 'more' | 'check' | 'arrow' | 'heart' | 'chat' | 'gear'
  | 'trash' | 'folder' | 'photo' | 'video' | 'music' | 'doc' | 'code' | 'cloud' | 'mail' | 'globe'
  | 'layers' | 'lock' | 'power' | 'search' | 'close' | 'plus' | 'reveal' | 'spark' | 'warning' | 'clock';

export interface SystemInfo {
  platform: 'win32' | 'darwin' | 'linux';
  arch: string;
  osVersion: string;
  appVersion: string;
  homeDir: string;
}

export interface DiskInfo {
  mount: string;        // "C:\\" or "/"
  label: string;        // "Disk C:" or "Macintosh HD"
  total: number;
  free: number;
  used: number;
  /** the drive the OS (and the home folder) lives on */
  system: boolean;
}

export interface ScanProgress {
  task: 'junk' | 'spaces' | 'large' | 'dupes' | 'clean' | 'apps' | 'uninstall' | 'leftovers';
  phase: string;        // human readable, e.g. "Browser caches"
  done: number;
  total: number;        // 0 when unknown
  current?: string;     // path being looked at
}

/** A group of junk the app knows how to clean, e.g. "Browser caches". */
export interface JunkCategory {
  id: string;
  name: string;
  description: string;
  icon: IconName;
  size: number;
  count: number;          // number of top-level entries that would be trashed
  locations: string[];    // display paths (with ~ for home)
  safe: boolean;          // true = selected by default
  /** the places inside this category, biggest first; each can be left out of a clean */
  items?: JunkItem[];
}

export interface JunkItem {
  id: string;
  /** display path */
  label: string;
  size: number;
}

export interface CleanResult {
  /** bytes that really left the disk */
  freed: number;
  /** bytes moved to the Trash / Recycle Bin: the space comes back when the bin is emptied */
  trashed: number;
  removed: number;
  failed: number;
  skipped: string[];      // short human-readable notes ("12 files in use")
}

export interface SpaceNode {
  name: string;
  path: string;
  size: number;
  kind: 'folder' | 'file' | 'other';
  icon: IconName;
  reclaimable: number;    // bytes inside that are junk / old downloads
  children?: SpaceNode[];
  /** plain-language advice for well-known folders */
  note?: string;
  advice?: 'safe' | 'review' | 'keep';
  /** the installed app this folder belongs to */
  app?: AppLink;
  /** on the root: the walk hit its entry limit or was cut short, so sizes are lower bounds */
  partial?: boolean;
}

/** What got bigger between two maps of the same place. */
export interface SpaceGrowth {
  /** when the older map was made */
  since: number;
  items: { path: string; name: string; size: number; delta: number; isNew: boolean }[];
}

export interface LargeFile {
  path: string;
  name: string;
  size: number;
  modified: number;
  accessed: number;
  kind: 'video' | 'archive' | 'disk-image' | 'installer' | 'audio' | 'photo' | 'document' | 'other';
  /** the installed app whose folder holds this file */
  app?: AppLink;
}

export interface LargeFileScan {
  files: LargeFile[];
  /** the walk hit its entry limit, so some files may be missing */
  partial: boolean;
}

export interface DuplicateGroup {
  hash: string;
  size: number;           // size of one copy
  files: { path: string; modified: number }[];
}

export interface StartupItem {
  id: string;
  name: string;
  command: string;
  location: string;       // "Registry (current user)", "Startup folder", "LaunchAgents"
  enabled: boolean;
  impact: 'high' | 'medium' | 'low';
  canToggle: boolean;
  /** toggling needs administrator rights (Windows shows a UAC prompt, macOS asks for the password) */
  needsAdmin: boolean;
}

export interface InstalledApp {
  id: string;
  name: string;
  version?: string;
  publisher?: string;
  size?: number;
  installed?: number;
  lastUsed?: number;
  path?: string;
  /** file to take the app's real icon from (exe, ico or .app); pass it to fileIcons() */
  iconPath?: string;
  canUninstall: boolean;
  /** a Microsoft Store app: removed by Windows itself, with no uninstaller window */
  store?: boolean;
}

/** An installed app that owns a file or folder. */
export interface AppLink {
  id: string;
  name: string;
}

export type UninstallMode = 'uninstall' | 'force' | 'reset';

/** What Cleanly recorded about an app before touching it. */
export interface UninstallPlan {
  id: string;
  name: string;
  installDir?: string;
  /** programs of this app that are open right now */
  running: { pid: number; name: string }[];
  /** false when the app's own uninstaller is missing: only a forced removal is possible */
  hasUninstaller: boolean;
}

export interface UninstallOutcome {
  /** removed: gone. not-removed: the uninstaller was closed or cancelled. missing: there is no uninstaller to run. */
  status: 'removed' | 'not-removed' | 'missing' | 'failed';
  message: string;
}

export type LeftoverKind = 'folder' | 'file' | 'registry' | 'startup' | 'shortcut' | 'task' | 'service' | 'receipt';
export type Confidence = 'high' | 'medium' | 'low';

/** Something an app left behind. The interface sends back ids only. */
export interface Leftover {
  id: string;
  appId: string;
  appName: string;
  kind: LeftoverKind;
  /** short name */
  label: string;
  /** where it is (path, registry key or task name) */
  detail: string;
  size: number;
  /** high = ticked for you, medium = shown, low = hidden until asked for */
  confidence: Confidence;
  reason: string;
  /** removing it shows the system's permission prompt */
  needsAdmin: boolean;
  /** cannot be put back from the Trash or from a backup */
  permanent: boolean;
}

export interface RemovalResult extends CleanResult {
  /** the History entry for this removal, when anything was removed */
  historyId: string | null;
}

export interface UpdateState {
  /** none = up to date. unsupported = a development run. */
  status: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error' | 'unsupported';
  /** the version running now */
  current: string;
  /** the newer version, once one is found */
  version?: string;
  percent?: number;
  message?: string;
  checkedAt?: number;
  /** false where the app cannot replace itself (portable exe, macOS): the download page opens instead */
  canInstall: boolean;
}

/** Space only Windows itself, or an administrator, can give back. */
export interface SystemTask {
  id: string;
  name: string;
  description: string;
  /** null when it cannot be measured without administrator rights */
  size: number | null;
  /** admin = Cleanly does it behind the Windows permission prompt; settings = done in Windows' own Storage settings */
  action: 'admin' | 'settings';
}

export interface HistoryEntry {
  id: string;
  at: number;
  kind: 'clean' | 'trash' | 'uninstall' | 'leftovers' | 'system';
  title: string;
  freed: number;
  trashed: number;
  removed: number;
  /** what was removed, for display; capped */
  items: string[];
  /** how many more items there were than `items` shows */
  more: number;
  note?: string;
  /** files from this entry went to the Trash / Recycle Bin */
  inTrash: boolean;
  /** registry settings can be put back */
  canUndo: boolean;
  undone: boolean;
}

export interface ProtectionStatus {
  provider: string;              // "Microsoft Defender", "XProtect + Gatekeeper"
  enabled: boolean;
  realtime: boolean | null;
  firewall: boolean | null;
  definitionsUpdated: number | null;
  lastScan: number | null;
  score: number;                 // 0..100
  notes: string[];
}

export type AiProvider = 'claude' | 'chatgpt';
export type Background = 'mist' | 'grid' | 'dots' | 'grain';
/** 'system' follows the OS light/dark setting live */
export type Theme = 'light' | 'dark' | 'system';

export interface Settings {
  aiProvider: AiProvider;
  hasClaudeKey: boolean;
  hasOpenAiKey: boolean;
  background: Background;
  theme: Theme;
  largeFileMinMb: number;
  confirmBeforeClean: boolean;
  /** folders and files Cleanly never offers and never removes */
  exclusions: string[];
  /** Duplicates: smallest file worth comparing, in MB */
  dupeMinMb: number;
  /** Duplicates: extra folders to compare, besides Desktop, Documents, Downloads, Pictures, Videos and Music */
  dupeFolders: string[];
  /** Duplicates: also compare files on the other fixed drives */
  dupeAllDrives: boolean;
  /** Duplicates: when a copy lives in this folder, that is the one kept ('' = keep the newest) */
  dupePrefer: string;
  /** background scan while Cleanly sits in the tray */
  schedule: Schedule;
  /** with a scheduled scan: also clean the categories marked Safe */
  autoCleanSafe: boolean;
  /** notify when the system drive has less than this many GB free (0 = never) */
  lowSpaceGb: number;
}

export type Schedule = 'off' | 'daily' | 'weekly';

/** What the assistant may see: names, paths and sizes only, never file contents. */
export interface AiContext {
  junk?: { name: string; size: number; locations: string[] }[];
  largeFiles?: { path: string; size: number; modified: number }[];
  spaces?: { name: string; size: number }[];
  apps?: { name: string; size?: number; lastUsed?: number }[];
  disk?: { total: number; free: number };
}

export interface AiAdvice {
  answer: string;
  suggestions: { path: string; verdict: 'safe' | 'review' | 'keep'; reason: string }[];
  provider: AiProvider;
}

export interface TipsProfile {
  name: string;
  tagline: string;
  currency: string;
  presets: number[];
  min: number;
  max: number;
  supporterCount: number;
}

export interface TipRequest {
  amount: number;
  monthly: boolean;
  name?: string;
  message?: string;
}

export interface FeedbackPayload {
  kind: 'idea' | 'bug' | 'love';
  message: string;
  rating: number | null;        // 1..5
  email?: string;
  includeSystemInfo: boolean;
}

export interface FeedbackResult {
  ok: boolean;
  via: 'endpoint' | 'email' | 'saved';
  message: string;
}

/** The API the preload script exposes as window.cleanly. Every method is an IPC round trip. */
export interface CleanlyApi {
  system(): Promise<SystemInfo>;
  disk(): Promise<DiskInfo>;
  /** every fixed local drive (C:, D: …), system drive first */
  disks(): Promise<DiskInfo[]>;
  /** real icons for files, folders or apps as PNG data URLs, keyed by the requested path; unknown paths are left out */
  fileIcons(paths: string[]): Promise<Record<string, string>>;
  scanJunk(): Promise<JunkCategory[]>;
  /** skipItems = ids of JunkItems to leave alone inside the chosen categories */
  cleanJunk(ids: string[], skipItems?: string[]): Promise<CleanResult>;
  /** root = undefined for the home folder, or the mount of a drive from disks() */
  scanSpaces(root?: string): Promise<SpaceNode>;
  /** measures one folder at any depth; its direct children come back without their own children */
  scanFolder(path: string): Promise<SpaceNode>;
  /** scans the home folder plus every other fixed drive */
  /** what grew since an earlier map of the same place; null until there are two maps at least a day apart */
  spaceGrowth(root?: string): Promise<SpaceGrowth | null>;
  scanLargeFiles(minBytes: number): Promise<LargeFileScan>;
  scanDuplicates(): Promise<DuplicateGroup[]>;
  trashPaths(paths: string[]): Promise<CleanResult>;
  revealPath(path: string): Promise<void>;
  startupItems(): Promise<StartupItem[]>;
  setStartupItem(id: string, enabled: boolean): Promise<StartupItem[]>;
  installedApps(): Promise<InstalledApp[]>;
  /** records what belongs to the app; call before anything is removed */
  uninstallPlan(id: string): Promise<UninstallPlan>;
  closeApp(id: string): Promise<{ ok: boolean; message: string }>;
  /** runs the app's own uninstaller and waits until it has finished */
  runUninstaller(id: string): Promise<UninstallOutcome>;
  scanLeftovers(ids: string[], mode: UninstallMode): Promise<Leftover[]>;
  removeLeftovers(ids: string[]): Promise<RemovalResult>;
  /** folders no installed app claims; remove them with removeLeftovers */
  scanOrphans(): Promise<Leftover[]>;
  systemTasks(): Promise<SystemTask[]>;
  runSystemTasks(ids: string[]): Promise<RemovalResult>;
  openStorageSettings(): Promise<void>;
  history(): Promise<HistoryEntry[]>;
  /** puts back the registry settings a History entry removed */
  undoHistory(id: string): Promise<{ ok: boolean; message: string }>;
  openTrash(): Promise<void>;
  updateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  /** downloads the update, or opens the download page where the app cannot update itself */
  downloadUpdate(): Promise<UpdateState>;
  /** restarts into the downloaded version */
  installUpdate(): Promise<void>;
  protection(): Promise<ProtectionStatus>;
  getSettings(): Promise<Settings>;
  setSettings(patch: Partial<Omit<Settings, 'hasClaudeKey' | 'hasOpenAiKey'>>): Promise<Settings>;
  setApiKey(provider: AiProvider, key: string | null): Promise<Settings>;
  askAi(question: string, context: AiContext): Promise<AiAdvice>;
  tipsProfile(): Promise<TipsProfile>;
  startTip(req: TipRequest): Promise<{ url: string }>;
  sendFeedback(payload: FeedbackPayload): Promise<FeedbackResult>;
  openExternal(url: string): Promise<void>;
  /** stops the running scans of that kind; they reject with "Scan cancelled" */
  cancelScan(task: ScanProgress['task']): Promise<void>;
  /** native folder picker; null when the user backs out */
  pickFolder(): Promise<string | null>;
  onProgress(cb: (p: ScanProgress) => void): () => void;
}

/** Names of the request/response methods, used to wire IPC in preload and main. */
export const API_METHODS = [
  'system', 'disk', 'disks', 'fileIcons', 'scanJunk', 'cleanJunk', 'scanSpaces', 'scanFolder', 'spaceGrowth', 'scanLargeFiles', 'scanDuplicates', 'trashPaths',
  'revealPath', 'startupItems', 'setStartupItem', 'installedApps', 'uninstallPlan', 'closeApp', 'runUninstaller', 'scanLeftovers', 'removeLeftovers', 'scanOrphans', 'systemTasks', 'runSystemTasks', 'openStorageSettings', 'history', 'undoHistory', 'openTrash', 'updateState', 'checkForUpdates', 'downloadUpdate', 'installUpdate', 'protection', 'getSettings',
  'setSettings', 'setApiKey', 'askAi', 'tipsProfile', 'startTip', 'sendFeedback', 'openExternal',
  'cancelScan', 'pickFolder',
] as const satisfies readonly Exclude<keyof CleanlyApi, 'onProgress'>[];

export type ApiMethod = (typeof API_METHODS)[number];
export const PROGRESS_CHANNEL = 'cleanly:progress';
export const channelFor = (m: ApiMethod) => `cleanly:${m}`;
