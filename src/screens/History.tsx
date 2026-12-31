import { useCallback, useEffect, useState } from 'react';
import type { HistoryEntry, IconName } from '../../shared/types';
import { api } from '../api';
import { Icon } from '../components/Icon';
import { Empty, ScreenHead } from '../components/ui';
import { formatBytes, shortPath, splitBytes, sum, timeAgo } from '../lib/format';
import { useStore } from '../state';
import './files.css';

const KIND: Record<HistoryEntry['kind'], { icon: IconName; label: string }> = {
  clean: { icon: 'broom', label: 'Cleanup' },
  trash: { icon: 'trash', label: 'Moved to Trash' },
  uninstall: { icon: 'apps', label: 'Uninstall' },
  leftovers: { icon: 'layers', label: 'Leftovers' },
  system: { icon: 'gear', label: 'Windows' },
};

export default function History() {
  const { toast, system } = useStore();
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const [undoing, setUndoing] = useState<string | null>(null);
  const home = system?.homeDir;

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setEntries(await api.history());
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const undo = async (e: HistoryEntry) => {
    setUndoing(e.id);
    try {
      const res = await api.undoHistory(e.id);
      toast(res.message, res.ok ? 'ok' : 'err');
      if (res.ok) await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not put that back', 'err');
    } finally {
      setUndoing(null);
    }
  };

  const freed = splitBytes(sum((entries ?? []).map((e) => e.freed)));

  return (
    <div className="screen">
      <ScreenHead title="History" sub="Everything Cleanly has removed on this computer, newest first. Files that went to the Trash can be restored from there.">
        {entries && entries.length > 0 && (
          <div className="fx-stat">
            <span>Freed so far</span>
            <div className="fx-big">
              {freed.value}
              <small>{freed.unit}</small>
            </div>
          </div>
        )}
        <button type="button" className="btn small" onClick={() => void api.openTrash()}>
          <Icon name="trash" />
          Open the Trash
        </button>
      </ScreenHead>

      {!entries && !failed && (
        <section className="card-w rise">
          <div className="fx-wait">
            <span className="spinner" />
          </div>
        </section>
      )}
      {failed && (
        <section className="card-w rise">
          <Empty icon="warning" title="Could not read the history" text="Give it another try.">
            <button type="button" className="btn primary" onClick={() => void load()}>
              Try again
            </button>
          </Empty>
        </section>
      )}
      {entries && entries.length === 0 && (
        <section className="card-w rise">
          <Empty icon="history" title="Nothing removed yet" text="Cleanups, uninstalls and files you move to the Trash will be listed here." />
        </section>
      )}

      {entries && entries.length > 0 && (
        <section className="card-w fx-panel rise" style={{ animationDelay: '0.06s' }}>
          <div className="list fx-list">
            {entries.map((e) => {
              const isOpen = opened === e.id;
              const canOpen = e.items.length > 0 || !!e.note;
              const amount = [e.freed > 0 && `${formatBytes(e.freed)} freed`, e.trashed > 0 && `${formatBytes(e.trashed)} to Trash`].filter(Boolean).join(' · ');
              return (
                <div key={e.id} className="fx-cat">
                  <div
                    className={`row${canOpen ? ' drill' : ''}`}
                    role={canOpen ? 'button' : undefined}
                    tabIndex={canOpen ? 0 : undefined}
                    aria-expanded={canOpen ? isOpen : undefined}
                    onClick={() => canOpen && setOpened(isOpen ? null : e.id)}
                    onKeyDown={(ev) => {
                      if (canOpen && ev.target === ev.currentTarget && (ev.key === 'Enter' || ev.key === ' ')) {
                        ev.preventDefault();
                        setOpened(isOpen ? null : e.id);
                      }
                    }}
                  >
                    <span className="chip-ico mute">
                      <Icon name={KIND[e.kind]?.icon ?? 'history'} />
                    </span>
                    <div className="grow">
                      <div className="title">{e.title}</div>
                      <div className="sub">
                        {KIND[e.kind]?.label ?? 'Removed'} · {timeAgo(e.at)} · {e.removed.toLocaleString()} {e.removed === 1 ? 'item' : 'items'}
                      </div>
                    </div>
                    <div className="tags">
                      {e.undone && <span className="tag safe">Put back</span>}
                      {e.inTrash && !e.undone && <span className="tag">In the Trash</span>}
                    </div>
                    <span className="size">{amount || '—'}</span>
                    {e.canUndo && !e.undone && (
                      <button
                        type="button"
                        className="btn small"
                        disabled={undoing !== null}
                        title="Puts the saved registry settings back"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void undo(e);
                        }}
                      >
                        {undoing === e.id ? <span className="spinner" /> : <Icon name="history" />}
                        Put settings back
                      </button>
                    )}
                  </div>
                  {isOpen && (
                    <div className="fx-items">
                      {e.note && <div className="fx-item muted">{e.note}</div>}
                      {e.items.map((p, i) => (
                        <div key={`${p}${i}`} className="fx-item muted">
                          <span className="mono" title={p}>{shortPath(p, home)}</span>
                        </div>
                      ))}
                      {e.more > 0 && <div className="fx-item muted">and {e.more.toLocaleString()} more</div>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
