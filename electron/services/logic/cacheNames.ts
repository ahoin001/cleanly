/** One shared idea of what a cache folder is called, used by the Space Map hints and the cache finder. */

const CACHE_DIR_NAMES = new Set([
  'cache', 'caches', 'code cache', 'gpucache', 'dawncache', 'dawngraphitecache', 'dawnwebgpucache', 'grshadercache',
  'shadercache', 'graphitedawncache', 'cache_data', 'cache2', 'cacheddata', 'cachedextensionvsixs', 'crashdumps',
  'component_crx_cache', 'extensions_crx_cache',
]);
/** Only caches when directly inside a "Service Worker" folder. */
const SERVICE_WORKER_CACHES = new Set(['cachestorage', 'scriptcache']);

/** Is a folder with this name (inside `parentName`) something its app rebuilds on its own? */
export function isCacheDirName(name: string, parentName?: string): boolean {
  const n = name.toLowerCase();
  if (CACHE_DIR_NAMES.has(n)) return true;
  return SERVICE_WORKER_CACHES.has(n) && parentName?.toLowerCase() === 'service worker';
}

/** Path segments that mark regenerable data inside AppData / Library (approximate on purpose: used for hints only). */
export const CACHE_SEGMENT =
  /(^|[\\/])(cache|caches|code cache|gpucache|cache_data|cache2|cachestorage|scriptcache|shadercache|grshadercache|temp|tmp|crashdumps|logs|npm-cache|deriveddata)([\\/]|$)/i;

/** Top-level AppData folders the cache finder never enters: the system's own, or covered by a named category. */
export const CACHE_FINDER_SKIP = new Set(['microsoft', 'packages', 'temp', 'programs', 'd3dscache', 'crashdumps', 'apple', 'apple computer']);
