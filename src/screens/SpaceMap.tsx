import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { AppLink, DiskInfo, SpaceGrowth, SpaceNode } from '../../shared/types';
import { api } from '../api';
import { Bubbles, type BubbleDatum } from '../components/Bubbles';
import { CancelScan } from '../components/CancelScan';
import { Icon } from '../components/Icon';
import { UninstallFlow } from '../components/UninstallFlow';
import { Empty, Progress, ScreenHead, Segmented } from '../components/ui';
import { formatBytes, shortPath, splitBytes, timeAgo } from '../lib/format';
import { useFileIcons } from '../lib/useFileIcons';
import { driveName, useStore } from '../state';
import './files.css';

const MAX_BUBBLES = 12;
const HINT_MIN = 50 * 1024 * 1024;
const REST_ID = '__rest';

const bySize = (a: SpaceNode, b: SpaceNode) => b.size - a.size;
// "Loose files" and "N more items" reuse their parent's path, so the path alone is not unique
const nodeId = (n: SpaceNode) => `${n.path}|${n.name}`;

// '' is the home folder in the store; the switch needs a non-empty value
const HOME_SRC = '~';
interface Source {
  key: string;
  label: string;
  disk?: DiskInfo;
}
// the picked source survives leaving the screen
let lastSource = HOME_SRC;
// things collected for removal while looking around; survives leaving the screen too
interface Listed {
  id: string;
  path: string;
  name: string;
  size: number;
}
let savedList: Listed[] = [];

export default function SpaceMap() {
  const { spaceMaps, spacesBusy, spacesFailed, scanSpaces, scanning, progress, system, disks, toast, go, neverTouch, refreshDisk } = useStore();
  const [picked, setPicked] = useState(lastSource);
  const [trail, setTrail] = useState<SpaceNode[]>([]);
  const [focus, setFocus] = useState<string | null>(null);
  // folders measured on demand, below what the first map covers
  const loaded = useRef(new Map<string, SpaceNode>());
  const [opening, setOpening] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [askTrash, setAskTrash] = useState(false);
  const [working, setWorking] = useState(false);
  const [gone, setGone] = useState<Record<string, number>>({});
  const [uninstalling, setUninstalling] = useState<AppLink | null>(null);
  const [grew, setGrew] = useState<SpaceGrowth | null>(null);
  const [listed, setListedState] = useState<Listed[]>(savedList);
  const [askList, setAskList] = useState(false);
  const setListed = (next: Listed[]) => {
    savedList = next;
    setListedState(next);
  };

  const sources = useMemo<Source[]>(
    () => [{ key: HOME_SRC, label: 'Home' }, ...(disks ?? []).map((d) => ({ key: d.mount, label: driveName(d), disk: d }))],
    [disks],
  );
  // a drive that went away falls back to home
  const source = sources.find((s) => s.key === picked) ?? sources[0];
  const root = source.disk?.mount;
  const storeKey = root ?? '';

  const tree = spaceMaps[storeKey] ?? null;
  const busy = spacesBusy.includes(storeKey);
  const failed = spacesFailed.includes(storeKey);
  const home = system?.homeDir;
  // walks share one progress channel; only trust it while this is the only walk running
  const prog = busy && spacesBusy.length === 1 && progress?.task === 'spaces' ? progress : null;

  useEffect(() => {
    setTrail([]);
    setFocus(null);
    setGone({});
    setActing(null);
    loaded.current.clear();
  }, [tree]);

  // what got bigger since an earlier map of the same place
  useEffect(() => {
    let live = true;
    setGrew(null);
    if (!tree) return;
    api.spaceGrowth(root).then(
      (g) => live && setGrew(g && g.items.length > 0 ? g : null),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [tree, root]);

  const current = trail.length ? trail[trail.length - 1] : tree;
  const kids = useMemo(() => [...(current?.children ?? [])].filter((c) => c.size > 0 && !(nodeId(c) in gone)).sort(bySize), [current, gone]);
  const goneHere = (current?.children ?? []).reduce((n, c) => n + (gone[nodeId(c)] ?? 0), 0);

  const fileIcons = useFileIcons(kids.slice(0, 80).map((c) => (c.kind === 'file' ? c.path : null)));
  // only rebuild the bubbles when an icon actually arrives, not on every render
  const bubbleIcons = kids.slice(0, MAX_BUBBLES).map((c) => (c.kind === 'file' ? fileIcons[c.path] : undefined));
  const iconSig = bubbleIcons.map((s) => (s ? 1 : 0)).join('');

  const bubbles = useMemo<BubbleDatum[]>(() => {
    const top: BubbleDatum[] = kids.slice(0, MAX_BUBBLES).map((c, i) => ({
      id: nodeId(c),
      name: c.name,
      size: c.size,
      icon: c.icon,
      img: bubbleIcons[i],
      badge: c.reclaimable >= HINT_MIN ? `−${formatBytes(c.reclaimable)}` : undefined,
    }));
    const rest = kids.slice(MAX_BUBBLES);
    if (rest.length) top.push({ id: REST_ID, name: `${rest.length} more`, size: rest.reduce((s, c) => s + c.size, 0), icon: 'more' });
    return top;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kids, iconSig]);

  const canDrill = (n: SpaceNode) => !!n.children?.length || (n.kind === 'folder' && n.icon !== 'more');
  const canAct = (n: SpaceNode) => n.kind !== 'other' && n.icon !== 'more' && n.name !== 'Loose files';

  const open = (node: SpaceNode) => {
    setActing(null);
    setAskTrash(false);
    if (node.children?.length) {
      setTrail((t) => [...t, node]);
      setFocus(null);
      return;
    }
    if (!canDrill(node)) {
      setFocus(nodeId(node));
      return;
    }
    const ready = loaded.current.get(node.path);
    if (ready) {
      setTrail((t) => [...t, ready]);
      setFocus(null);
      return;
    }
    if (opening) return;
    const from = tree;
    setOpening(nodeId(node));
    api
      .scanFolder(node.path)
      .then((full) => {
        // keep what the map already knew about this folder (name, icon, advice)
        const merged = { ...node, ...full, name: node.name, icon: node.icon };
        loaded.current.set(node.path, merged);
        if (from !== tree) return;
        setTrail((t) => [...t, merged]);
        setFocus(null);
      })
      .catch((e: unknown) => {
        if (!(e instanceof Error && e.message === 'Scan cancelled')) toast(e instanceof Error ? e.message : 'Could not open that folder', 'err');
      })
      .finally(() => setOpening(null));
  };

  const trash = async (node: SpaceNode) => {
    setWorking(true);
    try {
      const res = await api.trashPaths([node.path]);
      if (res.removed > 0) {
        setGone((g) => ({ ...g, [nodeId(node)]: node.size }));
        setActing(null);
        toast(`${node.name} moved to the Trash · ${formatBytes(res.trashed)}`);
        void refreshDisk();
      } else {
        toast(res.skipped[0] ?? `${node.name} is protected and was left alone`, 'err');
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not move that to the Trash', 'err');
    } finally {
      setWorking(false);
      setAskTrash(false);
    }
  };

  const addToList = (node: SpaceNode) => {
    const id = nodeId(node);
    // a folder already on the list covers everything inside it
    if (!listed.some((l) => l.id === id || node.path.startsWith(l.path + '\\') || node.path.startsWith(l.path + '/'))) {
      setListed([...listed.filter((l) => !l.path.startsWith(node.path + '\\') && !l.path.startsWith(node.path + '/')), { id, path: node.path, name: node.name, size: node.size }]);
    }
    setActing(null);
  };

  const trashList = async () => {
    setWorking(true);
    try {
      const res = await api.trashPaths(listed.map((l) => l.path));
      const note = res.failed > 0 ? ` · ${res.skipped[0] ?? `${res.failed} left alone`}` : '';
      toast(`${res.removed} ${res.removed === 1 ? 'item' : 'items'} moved to the Trash · ${formatBytes(res.trashed)}${note}`, res.removed > 0 ? 'ok' : 'err');
      if (res.failed === 0) setGone((g) => ({ ...g, ...Object.fromEntries(listed.map((l) => [l.id, l.size])) }));
      setListed([]);
      void refreshDisk();
      if (res.failed > 0) void rescan();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not move those to the Trash', 'err');
    } finally {
      setWorking(false);
      setAskList(false);
    }
  };

  const protect = async (node: SpaceNode) => {
    await neverTouch(node.path);
    setActing(null);
  };

  const onBubble = (id: string) => {
    if (id === REST_ID) {
      const next = kids[MAX_BUBBLES];
      setFocus(next ? nodeId(next) : null);
      return;
    }
    const node = kids.find((c) => nodeId(c) === id);
    if (node) open(node);
  };

  const rescan = () => scanSpaces(root);

  const pick = (key: string) => {
    const next = sources.find((s) => s.key === key);
    if (!next || next.key === source.key) return;
    lastSource = key;
    setPicked(key);
    setTrail([]);
    setFocus(null);
    const k = next.disk?.mount ?? '';
    if (!spaceMaps[k] && !spacesBusy.includes(k)) void scanSpaces(next.disk?.mount);
  };

  const reveal = (path: string) => {
    api.revealPath(path).catch((e: unknown) => toast(e instanceof Error ? e.message : 'Could not open that folder', 'err'));
  };

  useEffect(() => {
    if (!focus) return;
    document.getElementById(`fx-node-${focus}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [focus]);

  const loading = busy || (!root && scanning);
  const total = splitBytes(Math.max(0, (current?.size ?? 0) - goneHere));
  const rootLabel = source.disk ? source.label : tree?.name || 'Home';
  const where = source.disk ? `drive ${source.label}` : 'your home folder';

  return (
    <div className="screen">
      <ScreenHead title="Space Map" sub="See what fills your disk. Bigger bubble, more space. Tap one to look inside, or give it a push.">
        {current && (
          <div className="fx-stat">
            <span>{trail.length ? 'This folder' : `Mapped · ${source.label}`}</span>
            <div className="fx-big">
              {total.value}
              <small>{total.unit}</small>
            </div>
          </div>
        )}
        <button type="button" className="btn small" onClick={() => void rescan()} disabled={busy}>
          {busy ? <span className="spinner" /> : <Icon name="scan" />}
          {busy ? 'Mapping' : 'Rescan'}
        </button>
      </ScreenHead>

      {sources.length > 1 && (
        <div className="fx-source rise" style={{ animationDelay: '0.03s' }}>
          <Segmented<string> label="What to map" value={source.key} onChange={pick} options={sources.map((s) => ({ value: s.key, label: s.label }))} />
          <SourceNote source={source} home={home} />
        </div>
      )}

      {!tree && (
        <section className="card-w rise">
          {loading ? (
            <div className="fx-wait">
              <span className="orb">
                <Icon name="bubbles" />
              </span>
              <h3>{source.disk ? `Measuring ${source.label}` : 'Measuring your folders'}</h3>
              <p>{prog?.phase ?? (source.disk ? `Walking through every folder on ${where}. A full drive can take a few minutes.` : 'Walking through your home folder. Big drives take a minute.')}</p>
              <Progress value={prog && prog.total > 0 ? prog.done / prog.total : undefined} />
              {prog?.current && <div className="cur">{shortPath(prog.current, home)}</div>}
              <CancelScan task="spaces" />
            </div>
          ) : failed ? (
            <Empty icon="warning" title={`Couldn't map ${source.disk ? source.label : 'your folders'}`} text="Something got in the way. Give it another try.">
              <button type="button" className="btn primary" onClick={() => void rescan()}>
                Try again
              </button>
            </Empty>
          ) : (
            <Empty icon="bubbles" title="No map yet" text={`Measure ${where} to see where the space goes.`}>
              <button type="button" className="btn primary" onClick={() => void rescan()}>
                <Icon name="scan" /> {source.disk ? `Map ${source.label}` : 'Map my disk'}
              </button>
            </Empty>
          )}
        </section>
      )}

      {tree && current && (
        <div className="fx-map">
          <section className="card-w fx-stage rise" style={{ animationDelay: '0.06s' }} aria-label="Space map">
            <div className="fx-stage-head">
              <nav className="fx-crumbs" aria-label="Folder path">
                {[tree, ...trail].map((n, i, all) => (
                  <span key={i} style={{ display: 'contents' }}>
                    {i > 0 && <span className="sep">/</span>}
                    <button
                      type="button"
                      aria-current={i === all.length - 1}
                      onClick={() => {
                        setTrail(trail.slice(0, i));
                        setFocus(null);
                      }}
                    >
                      {i === 0 ? rootLabel : n.name}
                    </button>
                  </span>
                ))}
              </nav>
              <span className="grow" />
              {trail.length > 0 && (
                <button type="button" className="btn small ghost" onClick={() => setTrail(trail.slice(0, -1))}>
                  <Icon name="arrow" style={{ transform: 'rotate(180deg)' }} /> Up
                </button>
              )}
            </div>
            {bubbles.length ? (
              <Bubbles items={bubbles} onSelect={onBubble} selectedId={focus ?? undefined} />
            ) : (
              <Empty icon="folder" title="Nothing big in here" text="This folder is empty or only holds tiny files." />
            )}
            <div className="fx-stage-foot">
              <i />
              <span>{tree.partial ? 'This map stopped early, so real sizes are at least this big' : 'Badge: something here can be cleaned'}</span>
              <span className="grow" />
              {busy && (
                <>
                  <span className="spinner" style={{ width: 14, height: 14 }} />
                  <span>Updating</span>
                </>
              )}
            </div>
          </section>

          <aside className="card-w fx-side rise" style={{ animationDelay: '0.12s' }} aria-label="Folder contents">
            <div className="fx-side-head">
              <div className="grow">
                <h2>{current === tree ? rootLabel : current.name}</h2>
                <p title={current.path}>{shortPath(current.path, home)}</p>
              </div>
              <button type="button" className="icon-btn" title="Show in folder" aria-label="Show in folder" onClick={() => reveal(current.path)}>
                <Icon name="reveal" />
              </button>
            </div>
            {grew && current === tree && (
              <div className="fx-grew">
                <div className="fx-grew-head">
                  <Icon name="clock" />
                  Grew since {timeAgo(grew.since)}
                </div>
                {grew.items.slice(0, 4).map((g) => (
                  <button key={g.path} type="button" className="fx-grew-row" title={g.path} onClick={() => open({ name: g.name, path: g.path, size: g.size, kind: 'folder', icon: 'folder', reclaimable: 0 })}>
                    <span className="grow">{shortPath(g.path, home)}</span>
                    <b>
                      +{formatBytes(g.delta)}
                      {g.isNew ? ' · new' : ''}
                    </b>
                  </button>
                ))}
              </div>
            )}
            {current.app && current !== tree && (
              <div className="fx-hint">
                <Icon name="apps" />
                <span className="grow">
                  This folder belongs to <b>{current.app.name}</b>.
                </span>
                <button type="button" className="btn small" onClick={() => setUninstalling(current.app ?? null)}>
                  Uninstall
                </button>
              </div>
            )}
            {current.note && current !== tree && (
              <div className={`fx-hint fx-advice ${current.advice ?? ''}`}>
                <Icon name={current.advice === 'keep' ? 'lock' : current.advice === 'safe' ? 'check' : 'spark'} />
                <span className="grow">{current.note}</span>
              </div>
            )}
            {current.reclaimable >= HINT_MIN && (
              <div className="fx-hint">
                <Icon name="spark" />
                <span className="grow">
                  About <b>{formatBytes(current.reclaimable)}</b> here looks reclaimable: caches and old downloads.
                </span>
                <button type="button" className="btn small" onClick={() => go('cleanup')}>
                  Review
                </button>
              </div>
            )}
            {kids.length === 0 ? (
              <Empty icon="folder" title="Empty folder" />
            ) : (
              <div className="list fx-list">
                {kids.slice(0, 200).map((c) => {
                  const id = nodeId(c);
                  const drill = canDrill(c);
                  const share = current.size > 0 ? Math.max(1, Math.round((c.size / current.size) * 100)) : 0;
                  const img = fileIcons[c.path];
                  const isActing = acting === id;
                  return (
                    <Fragment key={id}>
                      <div
                        id={`fx-node-${id}`}
                        className={`row${drill ? ' drill' : ''}${focus === id || isActing ? ' sel' : ''}`}
                        onClick={() => open(c)}
                        role={drill ? 'button' : undefined}
                        tabIndex={drill ? 0 : undefined}
                        onKeyDown={(e) => {
                          if (drill && e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                            e.preventDefault();
                            open(c);
                          }
                        }}
                      >
                        {opening === id ? (
                          <span className="chip-ico">
                            <span className="spinner" />
                          </span>
                        ) : img ? (
                          <span className="chip-ico real">
                            <img src={img} alt="" draggable={false} />
                          </span>
                        ) : (
                          <span className={`chip-ico${c.reclaimable >= HINT_MIN ? ' warm' : ''}`}>
                            <Icon name={c.icon} />
                          </span>
                        )}
                        <div className="grow">
                          <div className="title">{c.name}</div>
                          {c.app ? (
                            <div className="sub">Part of {c.app.name}</div>
                          ) : c.reclaimable >= HINT_MIN ? (
                            <div className="sub">{formatBytes(c.reclaimable)} can go</div>
                          ) : (
                            <div className="fx-share">
                              <i style={{ width: `${share}%` }} />
                            </div>
                          )}
                        </div>
                        {c.advice && (
                          <span className={`tag ${c.advice === 'review' ? 'review' : c.advice}`} title={c.note}>
                            {c.advice === 'keep' ? 'Keep' : c.advice === 'safe' ? 'Safe' : 'Review'}
                          </span>
                        )}
                        <span className="size">{formatBytes(c.size)}</span>
                        {canAct(c) && (
                          <button
                            type="button"
                            className="icon-btn"
                            title="Actions"
                            aria-label={`Actions for ${c.name}`}
                            aria-expanded={isActing}
                            onClick={(e) => {
                              e.stopPropagation();
                              setAskTrash(false);
                              setActing(isActing ? null : id);
                            }}
                          >
                            <Icon name="more" />
                          </button>
                        )}
                      </div>
                      {isActing && (
                        <div className="fx-actions">
                          {c.note && <p>{c.note}</p>}
                          {askTrash ? (
                            <div className="fx-actions-row">
                              <span className="grow">Move {c.name} ({formatBytes(c.size)}) to the Trash?</span>
                              <button type="button" className="btn small ghost" disabled={working} onClick={() => setAskTrash(false)}>
                                Cancel
                              </button>
                              <button type="button" className="btn small danger" disabled={working} onClick={() => void trash(c)}>
                                {working ? <span className="spinner" /> : <Icon name="trash" />}
                                Move to Trash
                              </button>
                            </div>
                          ) : (
                            <div className="fx-actions-row">
                              {c.app && (
                                <button type="button" className="btn small primary" onClick={() => setUninstalling(c.app ?? null)}>
                                  <Icon name="apps" />
                                  Uninstall {c.app.name}
                                </button>
                              )}
                              {c.advice !== 'keep' && !c.app && (
                                <>
                                  <button type="button" className="btn small" onClick={() => setAskTrash(true)}>
                                    <Icon name="trash" />
                                    Move to Trash
                                  </button>
                                  <button type="button" className="btn small" disabled={listed.some((l) => l.id === id)} onClick={() => addToList(c)}>
                                    <Icon name="plus" />
                                    {listed.some((l) => l.id === id) ? 'On the list' : 'Add to removal list'}
                                  </button>
                                </>
                              )}
                              <button type="button" className="btn small" onClick={() => reveal(c.path)}>
                                <Icon name="reveal" />
                                Show in folder
                              </button>
                              <button type="button" className="btn small ghost" title="Cleanly will never remove or list this" onClick={() => void protect(c)}>
                                <Icon name="lock" />
                                Never touch
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </Fragment>
                  );
                })}
                {kids.length > 200 && <div className="row sub muted">and {kids.length - 200} smaller items</div>}
              </div>
            )}
          </aside>
        </div>
      )}
      {listed.length > 0 && (
        <div className="fx-dock" role={askList ? 'alertdialog' : undefined} aria-label="Removal list">
          <span className="chip-ico">
            <Icon name="trash" />
          </span>
          <div className="grow">
            {askList ? (
              <>
                <div className="fx-dock-q">
                  Move {listed.length} {listed.length === 1 ? 'item' : 'items'} ({formatBytes(listed.reduce((n, l) => n + l.size, 0))}) to the Trash?
                </div>
                <div className="fx-dock-note">You can restore them from the Trash until you empty it.</div>
              </>
            ) : (
              <>
                <div className="fx-dock-q">
                  Removal list: {listed.length} {listed.length === 1 ? 'item' : 'items'} · {formatBytes(listed.reduce((n, l) => n + l.size, 0))}
                </div>
                <div className="fx-dock-sub" title={listed.map((l) => l.path).join('\n')}>
                  {listed.map((l) => l.name).join(', ')}
                </div>
              </>
            )}
          </div>
          <button type="button" className="btn ghost" disabled={working} onClick={() => (askList ? setAskList(false) : setListed([]))}>
            {askList ? 'Cancel' : 'Clear'}
          </button>
          <button type="button" className="btn primary" disabled={working} onClick={() => (askList ? void trashList() : setAskList(true))}>
            {working ? <span className="spinner on-ink" /> : <Icon name="trash" />}
            Move to Trash
          </button>
        </div>
      )}
      {uninstalling && (
        <UninstallFlow
          apps={[uninstalling]}
          mode="uninstall"
          onClose={(changed) => {
            setUninstalling(null);
            if (changed) {
              void refreshDisk();
              void rescan();
            }
          }}
        />
      )}
    </div>
  );
}

function SourceNote({ source, home }: { source: Source; home?: string }) {
  const d = source.disk;
  if (!d) return <span className="fx-source-note">{home ? `Your home folder · ${shortPath(home)}` : 'Your home folder'}</span>;
  const pct = d.total > 0 ? Math.min(100, (d.used / d.total) * 100) : 0;
  return (
    <span className="fx-source-note" title={`${d.label}: ${formatBytes(d.free)} free`}>
      <span className="bar" aria-hidden="true">
        <span className="used" style={{ width: `${pct}%` }} />
      </span>
      {formatBytes(d.used)} of {formatBytes(d.total)} used{d.system ? ' · system drive' : ''}
    </span>
  );
}
