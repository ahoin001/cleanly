import type { ScanProgress } from '../../shared/types';
import { api } from '../api';

/** Stops the running scan of that kind. The scan then rejects with "Scan cancelled". */
export function CancelScan({ task, label = 'Cancel' }: { task: ScanProgress['task']; label?: string }) {
  return (
    <button type="button" className="btn small ghost" onClick={() => void api.cancelScan(task).catch(() => undefined)}>
      {label}
    </button>
  );
}
