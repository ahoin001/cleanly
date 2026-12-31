import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppLink, Leftover, RemovalResult, ScanProgress, UninstallMode, UninstallOutcome, UninstallPlan } from '../../shared/types';
import { api } from '../api';
import { formatBytes, sum } from '../lib/format';
import { Icon } from './Icon';
import './uninstall.css';

export type FlowMode = UninstallMode | 'orphans';
type Step = 'prepare' | 'confirm' | 'working' | 'stuck' | 'review' | 'removing' | 'done' | 'error';

const COPY: Record<FlowMode, { title: (n: string) => string; lead: string; go: string }> = {
  uninstall: {
    title: (n) => `Uninstall ${n}`,
    lead: "Cleanly runs the app's own uninstaller, waits for it to finish, then shows you what it left behind.",
    go: 'Uninstall',
  },
  force: {
    title: (n) => `Remove ${n} by force`,
    lead: "Skips the app's own uninstaller. Cleanly finds the app's files and settings and lets you pick what to remove.",
    go: 'Find its files',
  },
  reset: {
    title: (n) => `Reset ${n}`,
    lead: 'Keeps the app installed and removes its settings and saved data, so it starts like new. You may need to sign in again.',
    go: 'Find its data',
  },
  orphans: {
    title: () => 'Folders of removed apps',
    lead: '',
    go: '',
  },
};

const GROUPS: { key: Leftover['confidence']; title: string; sub: string }[] = [
  { key: 'high', title: 'Belongs to the app', sub: 'Ticked for you' },
  { key: 'medium', title: 'Probably belongs to the app', sub: 'Check before ticking' },
  { key: 'low', title: 'Less certain', sub: 'Matched by name only' },
];

const message = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export function UninstallFlow({ apps, mode: firstMode, onClose }: { apps: AppLink[]; mode: FlowMode; onClose: (changed: boolean) => void }) {
  const [mode, setMode] = useState(firstMode);
  const [step, setStep] = useState<Step>('prepare');
  const [plans, setPlans] = useState<UninstallPlan[]>([]);
  const [phase, setPhase] = useState('Getting ready');
  const [outcomes, setOutcomes] = useState<Record<string, UninstallOutcome>>({});
  const [found, setFound] = useState<Leftover[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [showLow, setShowLow] = useState(firstMode === 'orphans');
  const [result, setResult] = useState<RemovalResult | null>(null);
  const [error, setError] = useState('');
  const [closing, setClosing] = useState(false);
  const changed = useRef(false);
  const alive = useRef(true);
  const box = useRef<HTMLDivElement>(null);

  const name = apps.length === 1 ? apps[0].name : `${apps.length} apps`;
  const busy = step === 'prepare' || step === 'working' || step === 'removing';

  useEffect(() => {
    alive.current = true;
    const off = api.onProgress((p: ScanProgress) => {
      if (p.task === 'uninstall' || p.task === 'leftovers') setPhase(p.phase);
    });
    return () => {
      alive.current = false;
      off();
    };
  }, []);

  const fail = useCallback((e: unknown, fallback: string) => {
    if (!alive.current) return;
    setError(message(e, fallback));
    setStep('error');
  }, []);

  const loadPlans = useCallback(async () => {
    const list: UninstallPlan[] = [];
    for (const app of apps) list.push(await api.uninstallPlan(app.id));
    return list;
  }, [apps]);

  useEffect(() => {
    if (firstMode !== 'orphans') return;
    setStep('working');
    setPhase('Looking for abandoned folders');
    api.scanOrphans().then(
      (list) => {
        if (!alive.current) return;
        setFound(list);
        setStep('review');
      },
      (e) => {
        if (message(e, '') === 'Scan cancelled') {
          if (alive.current) onClose(false);
        } else fail(e, 'Could not look for abandoned folders');
      },
    );
    // runs once, when the dialog opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (firstMode === 'orphans') return;
    let live = true;
    loadPlans().then(
      (list) => {
        if (!live) return;
        setPlans(list);
        setStep('confirm');
      },
      (e) => live && fail(e, 'Could not read the app'),
    );
    return () => {
      live = false;
    };
  }, [loadPlans, fail, firstMode]);

  useEffect(() => {
    box.current?.focus();
  }, [step]);

  const scan = useCallback(
    async (ids: string[], m: UninstallMode) => {
      setMode(m);
      setStep('working');
      setPhase('Looking for what was left behind');
      try {
        const list = ids.length > 0 ? await api.scanLeftovers(ids, m) : [];
        if (!alive.current) return;
        setFound(list);
        setPicked(new Set(list.filter((l) => l.confidence === 'high').map((l) => l.id)));
        setStep('review');
      } catch (e) {
        if (message(e, '') === 'Scan cancelled') {
          if (alive.current) onClose(changed.current);
        } else fail(e, 'Could not look for leftovers');
      }
    },
    [fail, onClose],
  );

  const start = async () => {
    if (mode === 'orphans') return;
    if (mode !== 'uninstall') return scan(apps.map((a) => a.id), mode);
    setStep('working');
    const res: Record<string, UninstallOutcome> = {};
    try {
      for (const plan of plans) {
        setPhase(`Waiting for ${plan.name}'s uninstaller`);
        res[plan.id] = await api.runUninstaller(plan.id);
        if (res[plan.id].status === 'removed') changed.current = true;
        if (!alive.current) return;
        setOutcomes({ ...res });
      }
    } catch (e) {
      return fail(e, 'The uninstaller could not be started');
    }
    const removed = plans.filter((p) => res[p.id]?.status === 'removed').map((p) => p.id);
    // Leftovers are only looked for where the app is really gone: its own folder is on that list.
    if (removed.length === plans.length) return scan(removed, 'uninstall');
    setStep('stuck');
  };

  const closeRunning = async () => {
    setClosing(true);
    try {
      for (const plan of plans) if (plan.running.length > 0) await api.closeApp(plan.id);
      const list = await loadPlans();
      if (alive.current) setPlans(list);
    } catch (e) {
      fail(e, 'Could not close the app');
    } finally {
      if (alive.current) setClosing(false);
    }
  };

  const remove = async () => {
    setStep('removing');
    setPhase('Removing');
    try {
      const res = await api.removeLeftovers([...picked]);
      changed.current = changed.current || res.removed > 0;
      if (!alive.current) return;
      setResult(res);
      setStep('done');
    } catch (e) {
      fail(e, 'Could not remove the selected items');
    }
  };

  const close = () => {
    void api.cancelScan('leftovers');
    onClose(changed.current);
  };

  const running = plans.filter((p) => p.running.length > 0);
  const missing = plans.filter((p) => !p.hasUninstaller);
  const visible = useMemo(() => found.filter((l) => showLow || l.confidence !== 'low'), [found, showLow]);
  const lowCount = found.filter((l) => l.confidence === 'low').length;
  const pickedItems = found.filter((l) => picked.has(l.id));
  const pickedSize = sum(pickedItems.map((l) => l.size));
  const needsAdmin = pickedItems.some((l) => l.needsAdmin);
  const permanent = pickedItems.filter((l) => l.permanent).length;
  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const stuckRemoved = plans.filter((p) => outcomes[p.id]?.status === 'removed');
  const stuckLeft = plans.filter((p) => outcomes[p.id] && outcomes[p.id].status !== 'removed');

  return (
    <div className="un-scrim" role="presentation">
      <div
        className="un-box"
        role="dialog"
        aria-modal="true"
        aria-label={COPY[mode].title(name)}
        tabIndex={-1}
        ref={box}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !busy) close();
        }}
      >
        <header className="un-head">
          <h2>{COPY[mode].title(name)}</h2>
          {step !== 'removing' && (
            <button type="button" className="btn small ghost un-x" onClick={close} aria-label="Close">
              <Icon name="close" />
            </button>
          )}
        </header>

        {step === 'prepare' && (
          <div className="un-wait">
            <span className="spinner" />
            Recording what belongs to {name}
          </div>
        )}

        {step === 'confirm' && (
          <>
            <div className="un-body">
              <p className="un-lead">{COPY[mode].lead}</p>
              {mode === 'uninstall' && missing.length > 0 && (
                <div className="un-note warn">
                  <Icon name="warning" />
                  <div>
                    <b>{missing.length === plans.length && plans.length === 1 ? 'This app has no working uninstaller.' : `${missing.map((p) => p.name).join(', ')}: no working uninstaller.`}</b>
                    <span>Its uninstaller is missing from the disk. Cleanly can remove the app's files directly instead.</span>
                  </div>
                </div>
              )}
              {running.length > 0 && (
                <div className="un-note">
                  <Icon name="power" />
                  <div>
                    <b>{running.map((p) => p.name).join(', ')} {running.length === 1 ? 'is' : 'are'} open.</b>
                    <span>Close {running.length === 1 ? 'it' : 'them'} first so no files are in use. Unsaved work in the app will be lost.</span>
                  </div>
                  <button type="button" className="btn small" disabled={closing} onClick={() => void closeRunning()}>
                    {closing ? <span className="spinner" /> : null}
                    Close {running.length === 1 ? 'it' : 'them'}
                  </button>
                </div>
              )}
              {plans.length > 1 && (
                <ul className="un-apps">
                  {plans.map((p) => (
                    <li key={p.id}>{p.name}</li>
                  ))}
                </ul>
              )}
            </div>
            <footer className="un-foot">
              <button type="button" className="btn ghost" onClick={close}>
                Cancel
              </button>
              {mode === 'uninstall' && missing.length === plans.length ? (
                <button type="button" className="btn primary" onClick={() => { void scan(apps.map((a) => a.id), 'force'); }}>
                  Remove by force
                </button>
              ) : (
                <button type="button" className="btn primary" onClick={() => void start()}>
                  {COPY[mode].go}
                </button>
              )}
            </footer>
          </>
        )}

        {(step === 'working' || step === 'removing') && (
          <div className="un-wait">
            <span className="spinner" />
            <div>
              <b>{phase}</b>
              {step === 'working' && mode === 'uninstall' && found.length === 0 && Object.keys(outcomes).length < plans.length && (
                <span>Follow the uninstaller's own window. Cleanly continues when it closes.</span>
              )}
            </div>
          </div>
        )}

        {step === 'stuck' && (
          <>
            <div className="un-body">
              {stuckLeft.map((p) => (
                <div key={p.id} className="un-note warn">
                  <Icon name="warning" />
                  <div>
                    <b>{p.name} was not uninstalled</b>
                    <span>{outcomes[p.id].message}</span>
                  </div>
                </div>
              ))}
              {stuckRemoved.length > 0 && <p className="un-lead">{stuckRemoved.map((p) => p.name).join(', ')} {stuckRemoved.length === 1 ? 'was' : 'were'} uninstalled.</p>}
            </div>
            <footer className="un-foot">
              <button type="button" className="btn ghost" onClick={close}>
                Close
              </button>
              {stuckLeft.some((p) => outcomes[p.id].status === 'missing') && (
                <button type="button" className="btn" onClick={() => { void scan(plans.filter((p) => outcomes[p.id]?.status === 'removed' || outcomes[p.id]?.status === 'missing').map((p) => p.id), 'force'); }}>
                  Remove by force
                </button>
              )}
              {stuckRemoved.length > 0 && (
                <button type="button" className="btn primary" onClick={() => void scan(stuckRemoved.map((p) => p.id), 'uninstall')}>
                  Look for leftovers
                </button>
              )}
            </footer>
          </>
        )}

        {step === 'review' && (
          <>
            <div className="un-body un-scroll">
              {found.length === 0 ? (
                <div className="un-clean">
                  <span className="un-ok"><Icon name="check" /></span>
                  <b>{mode === 'reset' ? 'No saved data found' : mode === 'orphans' ? 'Nothing abandoned found' : 'Nothing was left behind'}</b>
                  <span>
                    {mode === 'reset'
                      ? `Cleanly found no settings or data for ${name}.`
                      : mode === 'orphans'
                        ? 'Every folder Cleanly checked belongs to an installed app or was used recently.'
                        : `${name} cleaned up after itself.`}
                  </span>
                </div>
              ) : (
                <>
                  <p className="un-lead">
                    {mode === 'orphans'
                      ? 'No installed app claims these folders, and nothing in them has changed for six months or more. This is a guess from names and dates, so nothing is ticked: check each one first.'
                      : `${mode === 'reset' ? `This is what ${name} has saved.` : mode === 'force' ? `This is what belongs to ${name}.` : `${name} left these behind.`} Only ticked items are removed.`}
                  </p>
                  {GROUPS.map((g) => {
                    const rows = visible.filter((l) => l.confidence === g.key);
                    if (rows.length === 0) return null;
                    return (
                      <section key={g.key} className="un-group">
                        <h3>
                          {mode === 'orphans' ? (g.key === 'medium' ? 'In Program Files' : 'In app data') : g.title} <small>{mode === 'orphans' ? 'Not ticked' : g.sub}</small>
                        </h3>
                        {rows.map((l) => (
                          <label key={l.id} className="un-row">
                            <input type="checkbox" className="check" checked={picked.has(l.id)} onChange={() => toggle(l.id)} />
                            <span className="un-main">
                              <span className="un-label">
                                {l.label}
                                {plans.length > 1 && <em>{l.appName}</em>}
                              </span>
                              <span className="un-detail" title={l.detail}>{l.detail}</span>
                              <span className="un-why">{l.reason}</span>
                            </span>
                            <span className="un-side">
                              {l.size > 0 && <span className="size">{formatBytes(l.size)}</span>}
                              {l.needsAdmin && <span className="tag medium">Admin</span>}
                              {l.permanent && <span className="tag high">Permanent</span>}
                            </span>
                          </label>
                        ))}
                      </section>
                    );
                  })}
                  {lowCount > 0 && !showLow && (
                    <button type="button" className="btn small ghost un-more" onClick={() => setShowLow(true)}>
                      Show {lowCount} less certain {lowCount === 1 ? 'match' : 'matches'}
                    </button>
                  )}
                </>
              )}
            </div>
            <footer className="un-foot">
              {found.length > 0 && (
                <span className="un-sum">
                  {picked.size} selected{pickedSize > 0 ? ` · ${formatBytes(pickedSize)}` : ''}
                  {needsAdmin ? ' · asks for administrator permission' : ''}
                  {permanent > 0 ? ` · ${permanent} cannot be undone` : ''}
                </span>
              )}
              <button type="button" className="btn ghost" onClick={close}>
                {found.length === 0 ? 'Done' : 'Keep everything'}
              </button>
              {found.length > 0 && (
                <button type="button" className="btn primary" disabled={picked.size === 0} onClick={() => void remove()}>
                  Remove selected
                </button>
              )}
            </footer>
          </>
        )}

        {step === 'done' && result && (
          <>
            <div className="un-body">
              <div className="un-clean">
                <span className={result.removed > 0 ? 'un-ok' : 'un-ok bad'}><Icon name={result.removed > 0 ? 'check' : 'warning'} /></span>
                <b>
                  {result.removed > 0 ? `${result.removed} ${result.removed === 1 ? 'item' : 'items'} removed` : 'Nothing was removed'}
                </b>
                <span>
                  {[
                    result.freed > 0 && `${formatBytes(result.freed)} freed`,
                    result.trashed > 0 && `${formatBytes(result.trashed)} moved to the Trash`,
                    result.failed > 0 && `${result.failed} could not be removed`,
                  ]
                    .filter(Boolean)
                    .join(' · ') || (result.removed > 0 ? 'Settings and shortcuts only, no space to free.' : '')}
                </span>
                {result.skipped.map((s) => (
                  <span key={s} className="un-skip">{s}</span>
                ))}
                {result.historyId && <span className="un-skip">Saved in History, where registry settings can be put back.</span>}
              </div>
            </div>
            <footer className="un-foot">
              {result.trashed > 0 && (
                <button type="button" className="btn ghost" onClick={() => void api.openTrash()}>
                  Open the Trash
                </button>
              )}
              <button type="button" className="btn primary" onClick={close}>
                Done
              </button>
            </footer>
          </>
        )}

        {step === 'error' && (
          <>
            <div className="un-body">
              <div className="un-note warn">
                <Icon name="warning" />
                <div>
                  <b>That did not work</b>
                  <span>{error}</span>
                </div>
              </div>
            </div>
            <footer className="un-foot">
              <button type="button" className="btn primary" onClick={close}>
                Close
              </button>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
