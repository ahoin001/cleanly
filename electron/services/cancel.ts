import type { ScanProgress } from '../../shared/types';

type Task = ScanProgress['task'];

const running = new Map<Task, Set<AbortController>>();

export const CANCELLED = 'Scan cancelled';

/** Runs a scan with a signal the user can trip through cancelTask. Several scans of one kind may run at once. */
export async function withTask<T>(task: Task, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  let set = running.get(task);
  if (!set) running.set(task, (set = new Set()));
  set.add(ctrl);
  try {
    const out = await fn(ctrl.signal);
    // a walk that was aborted returns what it had; never hand that over as a full result
    if (ctrl.signal.aborted) throw new Error(CANCELLED);
    return out;
  } finally {
    set.delete(ctrl);
  }
}

export function cancelTask(task: unknown): void {
  if (typeof task !== 'string') return;
  for (const c of running.get(task as Task) ?? []) c.abort();
}

export function stopIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(CANCELLED);
}

/** Is a scan of this kind going on right now? */
export const isRunning = (task: Task): boolean => (running.get(task)?.size ?? 0) > 0;
