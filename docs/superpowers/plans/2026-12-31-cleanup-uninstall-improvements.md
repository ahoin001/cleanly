# Cleanup and Uninstall Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Cleanly report accurately, remove apps completely (uninstaller, then reviewed leftovers), show where space goes at any depth, and clean more, with history and undo.

**Architecture:** Each feature stays one module under `electron/services/` with its contract in `shared/types.ts`. Decisions that can be wrong (what belongs to an app, what is an orphan, what a command line means, what a folder is) live in pure functions under `electron/services/logic/` that take the platform as an argument, so they are unit tested for Windows and macOS from any machine. The renderer keeps sending ids, never paths, for anything destructive; the one exception stays `trashPaths`, which re-checks every path.

**Tech Stack:** Electron 45, React 19, TypeScript, Vitest (new, dev only).

**Spec:** https://claude.ai/artifact/7gDQ65vXEcG8216SxkWQ9d ("Cleanly: improvements to cleanup and uninstalls").

## Global Constraints

- No new runtime dependencies. The app still ships without `node_modules`.
- The user's own files go to the Trash. Caches are deleted. Anything removed with admin rights is permanent and is labelled "Permanent" before the user confirms.
- Registry keys are exported to `userData/backups/` before deletion.
- Only high-confidence leftovers are pre-ticked. Low-confidence ones are hidden until asked for.
- Excluded paths are never offered and never removed, on every screen.
- Nothing here was run on Windows or macOS. Every OS command sits behind a small function so it can be checked on a real machine.

## Review Focus

- A leftover folder shared by a vendor whose other apps are still installed (for example `Adobe`, `JetBrains`) must not be offered: test in `leftovers.test.ts`.
- An app whose name is a common word or under four letters (`Go`, `Git`, `R`) must never match by name alone: test in `leftovers.test.ts`.
- An uninstall string with an unquoted path with spaces, an `msiexec /I{GUID}` string and a `rundll32` string: tests in `command.test.ts`.
- A path that reaches a protected folder through `..`, a trailing dot or a different case must stay blocked: tests in `trash.test.ts`.
- An excluded folder's children must be excluded too, but a sibling with the same prefix (`Photos` vs `Photos2`) must not: test in `exclusions.test.ts`.

---

## Stage 1: Trust

Files: `electron/services/walk.ts`, `cloud.ts` (new), `largeFiles.ts`, `spaces.ts`, `trash.ts`, `junk.ts`, `exclusions.ts` (new), `cancel.ts` (new), `settings.ts`, `src/state.tsx`, screens, `tests/*.test.ts`, `vitest.config.ts`.

- [ ] Vitest with an `electron` stub (`tests/electron-stub.ts`); `npm test`.
- [ ] `WalkFile.onDisk`: 0 when the file has no local blocks (online-only cloud file), otherwise `size`. Space Map sums `onDisk`. Large Files drops files with `onDisk === 0`, then confirms the rest with the Windows attribute check moved from `duplicates.ts` to `cloud.ts` (`localOnly(paths): Promise<Set<string>>`). `trashPaths` skips online-only files and says so.
- [ ] `CleanResult.trashed`: bytes moved to the Trash. `freed` counts only bytes that left the disk.
- [ ] After a clean the store rescans junk instead of zeroing the categories.
- [ ] `scanLargeFiles` returns `{ files, partial }`; `SpaceNode.partial`; both screens say when a scan was cut short.
- [ ] `exclusions.ts`: `isExcluded(path, list, platform)`; `Settings.exclusions: string[]`; `pickFolder()` API; Settings UI; "Never touch" actions.
- [ ] `cancel.ts`: `beginTask(task): AbortSignal`, `cancelTask(task)`; `cancelScan(task)` API; Cancel buttons.
- [ ] Tests: `trash.test.ts`, `exclusions.test.ts`.

## Stage 2: Full uninstall (no admin)

Files: `electron/services/logic/command.ts`, `logic/names.ts`, `logic/leftovers.ts`, `electron/services/uninstall.ts`, `leftoverScan.ts`, `history.ts`, `apps.ts`, `src/components/UninstallFlow.tsx`, `src/screens/Apps.tsx`.

- [ ] `parseUninstallCommand(raw, exists): { file, args, kind: 'msi' | 'exe' | 'other', productCode? } | null`.
- [ ] `AppIdentity { id, name, publisher?, installDir?, bundleId?, exeNames, registryKey? }`, captured by `uninstallPlan(id)` before anything runs, with `running: string[]`.
- [ ] `runUninstaller(id)`: checks the file exists, spawns it, waits for it and for helper processes, then reports `removed | cancelled | failed`.
- [ ] `scoreLeftover(candidate, identity, others, platform): { confidence: 'high' | 'medium' | 'low'; reason } | null`.
- [ ] `scanLeftovers(id, mode: 'uninstall' | 'reset' | 'force')`, `removeLeftovers(ids)`; registry export before delete; history entry with undo data.
- [ ] `closeApp(id)`.
- [ ] Wizard: record, close, uninstall, scan, review, result.

## Stage 3: Visibility

- [ ] `scanFolder(path)` for drill-down at any depth; keep up to 200 children per folder.
- [ ] `logic/folderKnowledge.ts`: `describeFolder(path, home, platform): { label, verdict } | null`; shown in Space Map.
- [ ] Space Map row actions: Move to Trash, Never touch, Add to removal list.
- [ ] Windows app sizes measured from the install folder when the registry has none; last used from UserAssist (`logic/userAssist.ts`).
- [ ] Junk categories carry `items`; `cleanJunk(ids, skipItems)`; expandable rows.
- [ ] One shared cache-name rule set (`logic/cacheNames.ts`); a "Other app caches" category found by pattern.
- [ ] Duplicates: extra folders, every drive option, minimum size, "prefer keeping copies in".

## Stage 4: Admin helper

- [ ] `elevate.ts`: runs an allow-listed set of operations with one prompt and returns per-operation results.
- [ ] Windows Update downloads, Delivery Optimization cache, component cleanup through DISM.
- [ ] System leftovers: Program Files, ProgramData, HKLM keys, services, scheduled tasks.
- [ ] Forced uninstall, batch uninstall, Microsoft Store apps, reset app, orphan finder.
- [ ] Developer, graphics and game cache categories.

## Stage 5: Ongoing value

- [ ] History screen with undo.
- [ ] Space snapshots and "what grew".
- [ ] Removal list shared by every screen.
- [ ] Scheduled scans and low-space alerts.
- [ ] Startup: scheduled tasks, impact labelled as an estimate.
- [ ] Assistant sees apps and leftovers.

## Not in this plan

- Reading the NTFS file table directly, and the install monitor. Both need native code.


## Status (end of implementation)

All five stages are implemented on `claude/project-thread-e7kxx8`. Checked: `npm run typecheck`, `npm test` (pure logic and the API contract) and `npm run build`, plus every new screen in the browser demo (`npm run demo`).

Not checked: nothing here has run on Windows or macOS. Every OS command (PowerShell, reg.exe, schtasks, taskkill, osascript, pkgutil) is untested on a real machine and needs a pass there before release, starting with the elevated removals in `electron/services/logic/elevated.ts`.

Known limits: scheduled scans and the low-space warning only run while Cleanly is open. The removal list lives in Space Map only. The abandoned-folder finder on macOS only judges folders named like bundle ids.
