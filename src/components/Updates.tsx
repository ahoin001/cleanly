import { useEffect, useRef, useState } from 'react';
import type { UpdateState } from '../../shared/types';
import { api } from '../api';
import { timeAgo } from '../lib/format';
import { Icon } from './Icon';
import { Progress } from './ui';

const BUSY = new Set<UpdateState['status']>(['checking', 'downloading']);

/** Settings card: shows the running version and walks through check, download and restart. */
export function Updates() {
  const [state, setState] = useState<UpdateState | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let live = true;
    const read = () => api.updateState().then((s) => live && setState(s), () => undefined);
    void read();
    // the work happens in the background process; follow it while something is going on
    timer.current = window.setInterval(() => void read(), 1000);
    return () => {
      live = false;
      window.clearInterval(timer.current);
    };
  }, []);

  if (!state) return null;
  const act = (fn: () => Promise<UpdateState | void>) => void fn().then((s) => s && setState(s), () => undefined);
  const s = state.status;

  const line =
    s === 'checking' ? 'Checking GitHub for a newer version'
    : s === 'available' ? `Version ${state.version} is available. You have ${state.current}.`
    : s === 'downloading' ? `Downloading version ${state.version}${state.percent !== undefined ? ` · ${state.percent}%` : ''}`
    : s === 'ready' ? `Version ${state.version} is downloaded. Restart Cleanly to finish.`
    : s === 'none' ? `You have the latest version${state.checkedAt ? ` · checked ${timeAgo(state.checkedAt)}` : ''}`
    : s === 'error' || s === 'unsupported' ? state.message ?? 'The update check did not finish.'
    : 'Cleanly checks for new versions on its own, shortly after it starts.';

  return (
    <section className="card-w panel sy-wide">
      <div className="sy-set-head">
        <span className="chip-ico">
          <Icon name="down" />
        </span>
        <h2>Updates</h2>
        <span style={{ flex: 1 }} />
        <span className="sy-loc">Version {state.current}</span>
      </div>
      <div className="sy-opt">
        <div className="grow">
          <b>{s === 'available' || s === 'ready' ? 'A new version is here' : s === 'error' ? 'Could not check' : 'Cleanly updates'}</b>
          <small>{line}</small>
          {s === 'downloading' && <Progress value={(state.percent ?? 0) / 100} />}
          {s === 'available' && !state.canInstall && <small>This copy cannot replace itself, so the download page opens instead.</small>}
        </div>
        {s === 'ready' ? (
          <button type="button" className="btn primary" onClick={() => act(api.installUpdate)}>
            Restart and update
          </button>
        ) : s === 'available' ? (
          <button type="button" className="btn primary" onClick={() => act(api.downloadUpdate)}>
            <Icon name="down" />
            {state.canInstall ? 'Download update' : 'Open download page'}
          </button>
        ) : (
          <button type="button" className="btn" disabled={BUSY.has(s)} onClick={() => act(api.checkForUpdates)}>
            {BUSY.has(s) ? <span className="spinner" /> : <Icon name="scan" />}
            Check for updates
          </button>
        )}
      </div>
    </section>
  );
}
