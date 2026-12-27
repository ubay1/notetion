import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, Block, Page, StorageInfo } from "./api";
import { loadDoc, mergeUpdates, writePageToDoc } from "./crdt";
import type { AskRequest } from "./ai/AiPanel";
import { Workspace } from "./ai/tools";
import Editor from "./Editor";
import { IconChevron, IconFile, IconPlus, IconMoon, IconSearch, IconSidebar, IconSpark, IconStar, IconSun, IconTrash, IconUsers, PageIcon } from "./Icons";
import { broadcastPageYdoc, generateRoomCode, getPeerCount, getPeerIds, leaveAllRooms, syncActiveRooms } from "./p2p";

import { MOD, useTheme } from "./theme";

// Loaded on first use: it brings in the Claude SDK, which most visits don't need.
const AiPanel = lazy(() => import("./ai/AiPanel"));
/** Phone-sized: the sidebar becomes a drawer over the page (same width as in styles.css). */
const isNarrow = () => window.innerWidth <= 768;

type Meta = Page; // content & ydoc are empty in list results

export default function App() {
  const [pages, setPages] = useState<Meta[]>([]);
  const [current, setCurrent] = useState<Page | null>(null);
  const [remoteRev, setRemoteRev] = useState(0);
  const [remoteUndoable, setRemoteUndoable] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [askRequest, setAskRequest] = useState<AskRequest>({ n: 0 });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [searchOpen, setSearchOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);
  const [collabOpen, setCollabOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => !isNarrow());
  const [theme, toggleTheme] = useTheme();
  const closeDrawer = () => { if (isNarrow()) setSidebarOpen(false); };
  const aiUsed = useRef(false);
  const [, setPeerTick] = useState(0);
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const [online, setOnline] = useState(navigator.onLine);

  const currentRef = useRef<Page | null>(null);
  currentRef.current = current;
  const liveYdocs = useRef(new Map<string, string>());
  const pendingSaves = useRef(new Map<string, { timer: number; run: () => Promise<void> }>());
  const flushSave = useCallback(async (id: string) => {
    const p = pendingSaves.current.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    await p.run();
  }, []);

  // A closed or backgrounded tab may never run the save timers.
  useEffect(() => {
    const flushAll = () => {
      if (document.visibilityState === "hidden") pendingSaves.current.forEach((_, id) => void flushSave(id));
    };
    document.addEventListener("visibilitychange", flushAll);
    return () => document.removeEventListener("visibilitychange", flushAll);
  }, []);

  const refresh = useCallback(async () => setPages(await api.listPages()), []);

  const open = useCallback(async (id: string) => {
    await flushSave(id); // don't load a version older than the last keystroke
    const p = await api.getPage(id);
    if (p) {
      if (p.ydoc) liveYdocs.current.set(p.id, p.ydoc);
      setCurrent(p);
      setRemoteRev(0);
      localStorage.setItem("notetion.last", id);
    }
  }, []);

  useEffect(() => {
    (async () => {
      const [list, info] = await Promise.all([api.listPages(), api.getStorageInfo()]);
      setPages(list);
      setStorageInfo(info);
      const last = localStorage.getItem("notetion.last");
      const target = list.find((p) => p.id === last && !p.trashed) ?? list.find((p) => !p.trashed);
      if (target) await open(target.id);
    })();
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "p")) { e.preventDefault(); setSearchOpen(true); }
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") { e.preventDefault(); setSidebarOpen((o) => !o); }
      if ((e.metaKey || e.ctrlKey) && e.key === "j") { e.preventDefault(); setAiOpen((o) => !o); }
      if (e.key === "Escape") { setSearchOpen(false); setTrashOpen(false); setStorageOpen(false); setCollabOpen(false); setJoinOpen(false); }
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      window.removeEventListener("keydown", key);
    };
  }, []);

  const p2pQueue = useRef(Promise.resolve());
  const handleRemoteP2P = useCallback((pageId: string, remoteB64: string) => {
    p2pQueue.current = p2pQueue.current.then(async () => {
      // Write local edits first, or their delayed save would overwrite the merged content below.
      await flushSave(pageId);
      const inMem = liveYdocs.current.get(pageId);
      const localPage = inMem ? null : await api.getPage(pageId);
      const baseYdoc = inMem ?? localPage?.ydoc ?? "";
      const { changed, merged } = mergeUpdates(baseYdoc, [remoteB64]);
      if (!changed) return;
      liveYdocs.current.set(pageId, merged.ydoc);
      const content = JSON.stringify(merged.blocks);
      await api.updatePage(pageId, merged.title, merged.icon, content, merged.ydoc);
      await refresh();
      if (currentRef.current?.id === pageId) {
        const fresh = await api.getPage(pageId);
        if (fresh) {
          setCurrent(fresh);
          setRemoteUndoable(false);
          setRemoteRev((r) => r + 1);
        }
      }
    }).catch(() => {});
  }, [refresh]);

  useEffect(() => {
    syncActiveRooms(pages, handleRemoteP2P, () => setPeerTick((t) => t + 1));
  }, [pages, handleRemoteP2P]);

  useEffect(() => () => leaveAllRooms(), []);

  const createPage = async (parentId: string | null) => {
    const doc = loadDoc();
    const ydoc = writePageToDoc(doc, {
      parentId,
      title: "",
      icon: "",
      favorite: false,
      trashed: false,
      createdAt: Date.now(),
      blocks: [],
    });
    const p = await api.createPage(parentId, ydoc);
    if (parentId) setExpanded((s) => new Set(s).add(parentId));
    await refresh();
    setCurrent(p);
    setRemoteRev(0);
    localStorage.setItem("notetion.last", p.id);
  };

  const syncMetaChange = async (id: string, patch: { favorite?: boolean; trashed?: boolean }) => {
    const full = await api.getPage(id);
    if (!full) return;
    const doc = loadDoc(full.ydoc, full, safeParse(full.content));
    const ydoc = writePageToDoc(doc, patch);
    await api.updatePage(full.id, full.title, full.icon, full.content, ydoc);
    if (currentRef.current?.id === id) {
      setCurrent((c) => (c ? { ...c, ...patch, ydoc } : c));
    }
  };

  const trash = async (id: string) => {
    await syncMetaChange(id, { trashed: true });
    await api.setTrashed(id, true);
    await refresh();
    if (current?.id === id || isDescendant(pages, current?.id, id)) setCurrent(null);
  };

  const toggleFav = async (p: Meta) => {
    const next = !p.favorite;
    await syncMetaChange(p.id, { favorite: next });
    await api.setFavorite(p.id, next);
    refresh();
  };

  const save = useCallback(async (id: string, title: string, icon: string, blocks: Block[]) => {
    const cur = currentRef.current;
    const basePage = cur?.id === id ? cur : await api.getPage(id);
    const baseYdoc = liveYdocs.current.get(id) ?? basePage?.ydoc;
    const doc = loadDoc(baseYdoc, basePage ?? undefined, blocks);
    const ydoc = writePageToDoc(doc, {
      parentId: basePage?.parentId ?? null,
      title,
      icon,
      favorite: basePage?.favorite ?? false,
      trashed: basePage?.trashed ?? false,
      createdAt: basePage?.createdAt ?? Date.now(),
      blocks,
    });
    liveYdocs.current.set(id, ydoc);
    const content = JSON.stringify(blocks);
    if (currentRef.current?.id === id) {
      currentRef.current.title = title;
      currentRef.current.icon = icon;
      currentRef.current.content = content;
      currentRef.current.ydoc = ydoc;
    }
    setPages((ps) => ps.map((p) => (p.id === id ? { ...p, title, icon, updatedAt: Date.now() } : p)));

    const prev = pendingSaves.current.get(id);
    if (prev) clearTimeout(prev.timer);
    const run = async () => {
      pendingSaves.current.delete(id);
      const latestYdoc = liveYdocs.current.get(id) ?? ydoc;
      await api.updatePage(id, title, icon, content, latestYdoc);
      broadcastPageYdoc(id, latestYdoc);
      setSaved(Date.now());
    };
    pendingSaves.current.set(id, { timer: window.setTimeout(run, 150), run });
  }, []);

  // ---- AI assistant: same storage and save path as the editor ----
  const askAi = useCallback((selection?: { blockIds: string[]; text?: string; preview: string }) => {
    setAiOpen(true);
    const page = currentRef.current;
    const attach = selection && page ? { ...selection, pageId: page.id, title: page.title } : undefined;
    setAskRequest((r) => ({ n: r.n + 1, attach }));
  }, []);
  const loadLatest = async (id: string) => {
    await flushSave(id);
    const stored = await api.getPage(id);
    const page = currentRef.current?.id === id ? currentRef.current : stored;
    return page && !page.trashed ? page : null;
  };
  const toDoc = (p: Page) => ({ id: p.id, title: p.title, icon: p.icon, parentId: p.parentId, blocks: safeParse(p.content) });
  const workspace: Workspace = {
    listPages: async () => (await api.listPages()).filter((p) => !p.trashed),
    getPage: async (id) => {
      const p = await loadLatest(id);
      return p && toDoc(p);
    },
    editPage: async (id, change) => {
      const page = await loadLatest(id);
      if (!page) throw new Error("This page no longer exists");
      // No await between reading and saving, so typing can't slip in between.
      const doc = toDoc(currentRef.current?.id === id ? currentRef.current : page);
      const next = { ...doc, ...change(doc) };
      const saving = save(id, next.title, next.icon, next.blocks);
      if (currentRef.current?.id === id) {
        setCurrent({ ...currentRef.current });
        setRemoteUndoable(true);
        setRemoteRev((r) => r + 1);
      }
      await saving;
      await flushSave(id);
    },
    createPage: async (parentId, title, icon, blocks) => {
      const p = await api.createPage(parentId, writePageToDoc(loadDoc(), {
        parentId, title, icon, favorite: false, trashed: false, createdAt: Date.now(), blocks,
      }));
      await save(p.id, title, icon, blocks);
      await flushSave(p.id);
      if (parentId) setExpanded((s) => new Set(s).add(parentId));
      await refresh();
      return p.id;
    },
  };

  const shareCurrentPage = async () => {
    if (!current) return;
    const code = generateRoomCode();
    await api.setPageRoom(current.id, code);
    setCurrent((c) => (c ? { ...c, roomId: code } : c));
    await refresh();
  };

  const stopSharingCurrentPage = async () => {
    if (!current) return;
    await api.setPageRoom(current.id, null);
    setCurrent((c) => (c ? { ...c, roomId: null } : c));
    await refresh();
  };

  const joinSharedNote = async (roomCode: string) => {
    const page = await api.joinSharedPage(roomCode);
    await refresh();
    await open(page.id);
    setJoinOpen(false);
  };

  if (aiOpen) aiUsed.current = true; // stays mounted afterwards, so closing it keeps the chat
  const themeButton = (
    <button
      className="ghost icon-btn theme-btn"
      title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
      aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
      onClick={toggleTheme}
    >
      {theme === "dark" ? <IconSun /> : <IconMoon />}
    </button>
  );
  const live = pages.filter((p) => !p.trashed);
  const favorites = live.filter((p) => p.favorite);
  const crumbs = useMemo(() => {
    const out: Meta[] = [];
    let id = current?.parentId;
    while (id) {
      const p = pages.find((x) => x.id === id);
      if (!p) break;
      out.unshift(p);
      id = p.parentId;
    }
    return out;
  }, [current, pages]);

  const tree = (parentId: string | null, depth: number): JSX.Element[] =>
    live
      .filter((p) => p.parentId === parentId)
      .map((p) => {
        const kids = live.some((c) => c.parentId === p.id);
        const isOpen = expanded.has(p.id);
        return (
          <div key={p.id}>
            <div
              className={`nav-item ${current?.id === p.id ? "active" : ""}`}
              style={{ paddingLeft: 8 + depth * 14 }}
              onClick={() => { open(p.id); closeDrawer(); }}
            >
              <button
                className="ghost caret"
                onClick={(e) => {
                  e.stopPropagation();
                  setExpanded((s) => {
                    const n = new Set(s);
                    n.has(p.id) ? n.delete(p.id) : n.add(p.id);
                    return n;
                  });
                }}
              >
                {kids ? <IconChevron open={isOpen} /> : <span className="dot-spacer" />}
              </button>
              <PageIcon icon={p.icon} />
              <span className="nav-title">{p.title || "Untitled"}</span>
              <span className={`note-badge ${p.roomId ? "shared" : "local"}`}>
                {p.roomId ? "Collab" : "Local"}
              </span>
              <span className="nav-actions">
                <button className="ghost icon-btn" title="Favorite" onClick={(e) => { e.stopPropagation(); toggleFav(p); }}>
                  <IconStar filled={p.favorite} />
                </button>
                <button className="ghost icon-btn" title="Move to trash" onClick={(e) => { e.stopPropagation(); trash(p.id); }}>
                  <IconTrash />
                </button>
                <button className="ghost icon-btn" title="Add sub-page" onClick={(e) => { e.stopPropagation(); createPage(p.id); closeDrawer(); }}>
                  <IconPlus />
                </button>
              </span>
            </div>
            {isOpen && tree(p.id, depth + 1)}
          </div>
        );
      });

  return (
    <div className={`app ${sidebarOpen ? "" : "sidebar-hidden"}`}>
      {sidebarOpen && <div className="drawer-backdrop" onClick={() => setSidebarOpen(false)} />}
      {sidebarOpen && (
      <aside className="sidebar">
        <div className="workspace">
          <span className="ws-logo">N</span> Notetion
          <span
            className={`status ${online ? "on" : "off"}`}
            style={{ cursor: "pointer" }}
            onClick={() => setStorageOpen(true)}
            title="Local database location"
          >
            <span className="status-dot" />
            {online ? "Local" : "Offline"}
          </span>
        </div>
        <div className="nav-item" onClick={() => setSearchOpen(true)}><IconSearch /> <span className="nav-title">Search</span><kbd>{MOD}K</kbd></div>
        <div className="nav-item" onClick={() => { createPage(null); closeDrawer(); }}><IconPlus /> <span className="nav-title">New page</span></div>
        <div className="nav-item" onClick={() => setJoinOpen(true)}><IconUsers /> <span className="nav-title">Join Shared Note</span></div>
        <div className="nav-item" onClick={() => setStorageOpen(true)}>
          <IconFile /> <span className="nav-title">Local Storage</span>
        </div>

        {favorites.length > 0 && (
          <>
            <div className="section">Favorites</div>
            {favorites.map((p) => (
              <div key={p.id} className={`nav-item ${current?.id === p.id ? "active" : ""}`} onClick={() => { open(p.id); closeDrawer(); }}>
                <PageIcon icon={p.icon} />
                <span className="nav-title">{p.title || "Untitled"}</span>
                <span className={`note-badge ${p.roomId ? "shared" : "local"}`}>
                  {p.roomId ? "Collab" : "Local"}
                </span>
              </div>
            ))}
          </>
        )}

        <div className="section">
          Pages
          <button className="ghost icon-btn" onClick={() => { createPage(null); closeDrawer(); }} title="New page"><IconPlus /></button>
        </div>
        <div className="tree">{tree(null, 0)}</div>

        <div className="sidebar-bottom">
          <div className="nav-item" onClick={() => setTrashOpen(true)}><IconTrash /> <span className="nav-title">Trash</span></div>
          <button
            className="ghost icon-btn sidebar-toggle"
            title={`Hide sidebar (${MOD}\\)`}
            onClick={() => setSidebarOpen(false)}
          >
            <IconSidebar />
          </button>
        </div>
      </aside>
      )}

      <main className="main">
        {current ? (
          <>
            <div className="topbar">
              <div className="topbar-left">
                {!sidebarOpen && (
                  <button
                    className="ghost icon-btn sidebar-toggle"
                    title={`Show sidebar (${MOD}\\)`}
                    onClick={() => setSidebarOpen(true)}
                  >
                    <IconSidebar />
                  </button>
                )}
                <div className="crumbs">
                  <span>{pages.find((p) => p.id === current.id)?.title || "Untitled"}</span>
                </div>
              </div>
              <div className="topbar-right">
                <div className="saved">
                  {saved ? `Saved locally · ${new Date(saved).toLocaleTimeString()}` : "Stored on this device"}
                </div>
                {themeButton}
                <button
                  className={`ghost icon-btn collab-btn ${aiOpen ? "active" : ""}`}
                  onClick={() => setAiOpen((o) => !o)}
                  title={`AI assistant (${MOD}J)`}
                >
                  <IconSpark /> <span>AI</span>
                </button>
                <button
                  className={`ghost icon-btn collab-btn ${current.roomId ? "active" : ""}`}
                  onClick={() => setCollabOpen(true)}
                  title="Collaborate on this page (P2P)"
                >
                  <IconUsers />
                  <span>{current.roomId ? "Shared" : "Collaborate"}</span>
                  {getPeerCount(current.id) > 0 && <span className="collab-badge">{getPeerCount(current.id)} online</span>}
                </button>
              </div>
            </div>
            <Editor
              key={current.id}
              initialTitle={current.title}
              initialIcon={current.icon}
              initialBlocks={safeParse(current.content)}
              remoteRev={remoteRev}
              remoteUndoable={remoteUndoable}
              onAskAi={askAi}
              onSave={(t, i, b) => save(current.id, t, i, b)}
            />
            <SubPages pages={live.filter((p) => p.parentId === current.id)} open={open} create={() => createPage(current.id)} />
          </>
        ) : (
          <div className="empty-state">
            <div className="empty-theme">{themeButton}</div>
            {!sidebarOpen && (
              <button
                className="ghost icon-btn sidebar-toggle"
                style={{ position: "fixed", top: 12, left: 16 }}
                title={`Show sidebar (${MOD}\\)`}
                onClick={() => setSidebarOpen(true)}
              >
                <IconSidebar />
              </button>
            )}
            <h1>Welcome to Notetion</h1>
            <p>A local-first workspace. Everything stays on your device — share individual notes P2P without servers.</p>
            <button className="primary" onClick={() => createPage(null)}>Create your first page</button>
          </div>
        )}
      </main>

      {aiUsed.current && <Suspense fallback={null}><AiPanel
        open={aiOpen}
        request={askRequest}
        workspace={workspace}
        currentPage={current ? { id: current.id, title: pages.find((p) => p.id === current.id)?.title ?? current.title } : null}
        onOpenPage={open}
        onClose={() => setAiOpen(false)}
      /></Suspense>}

      {searchOpen && <SearchModal onClose={() => setSearchOpen(false)} onPick={(id) => { open(id); setSearchOpen(false); }} />}
      {trashOpen && (
        <TrashModal
          pages={pages.filter((p) => p.trashed)}
          onClose={() => setTrashOpen(false)}
          onRestore={async (id) => {
            await syncMetaChange(id, { trashed: false });
            await api.setTrashed(id, false);
            refresh();
          }}
          onDelete={async (id) => { await api.deletePage(id); refresh(); }}
        />
      )}
      {storageOpen && (
        <StorageModal info={storageInfo} onClose={() => setStorageOpen(false)} />
      )}
      {collabOpen && current && (
        <CollaborateModal
          pageTitle={pages.find((p) => p.id === current.id)?.title || "Untitled"}
          roomId={current.roomId}
          peerIds={getPeerIds(current.id)}
          onClose={() => setCollabOpen(false)}
          onSharePage={shareCurrentPage}
          onStopSharing={stopSharingCurrentPage}
        />
      )}
      {joinOpen && (
        <JoinModal
          onClose={() => setJoinOpen(false)}
          onJoin={joinSharedNote}
        />
      )}
    </div>
  );
}

function safeParse(s: string): Block[] {
  try { return JSON.parse(s) as Block[]; } catch { return []; }
}

function isDescendant(pages: Meta[], id: string | undefined, ancestor: string): boolean {
  let p = pages.find((x) => x.id === id);
  while (p?.parentId) {
    if (p.parentId === ancestor) return true;
    p = pages.find((x) => x.id === p!.parentId);
  }
  return false;
}

function SubPages({ pages, open, create }: { pages: Meta[]; open: (id: string) => void; create: () => void }) {
  return (
    <div className="subpages">
      {pages.map((p) => (
        <div key={p.id} className="subpage" onClick={() => open(p.id)}>
          <PageIcon icon={p.icon} /> <u>{p.title || "Untitled"}</u>
        </div>
      ))}
      <button className="ghost icon-btn" onClick={create}><IconPlus /> Add sub-page</button>
    </div>
  );
}

function SearchModal({ onClose, onPick }: { onClose: () => void; onPick: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Page[]>([]);
  const [sel, setSel] = useState(0);
  useEffect(() => {
    const t = setTimeout(async () => { setResults(await api.searchPages(q)); setSel(0); }, 120);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <input
          autoFocus
          placeholder="Search pages…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, results.length - 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
            if (e.key === "Enter" && results[sel]) onPick(results[sel].id);
          }}
        />
        <div className="results">
          {results.map((r, i) => (
            <div key={r.id} className={`result ${i === sel ? "active" : ""}`} onMouseEnter={() => setSel(i)} onClick={() => onPick(r.id)}>
              <PageIcon icon={r.icon} /> {r.title || "Untitled"}
              <span className="muted">{new Date(r.updatedAt).toLocaleDateString()}</span>
            </div>
          ))}
          {!results.length && <div className="muted pad">No results</div>}
        </div>
      </div>
    </div>
  );
}

function TrashModal(props: {
  pages: Meta[]; onClose: () => void; onRestore: (id: string) => void; onDelete: (id: string) => void;
}) {
  const ids = new Set(props.pages.map((p) => p.id));
  const roots = props.pages.filter((p) => !p.parentId || !ids.has(p.parentId));
  return (
    <div className="overlay" onClick={props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 className="pad">Trash</h3>
        <div className="results">
          {roots.map((p) => (
            <div key={p.id} className="result">
              <PageIcon icon={p.icon} /> {p.title || "Untitled"}
              <span className="row-actions">
                <button className="ghost" onClick={() => props.onRestore(p.id)}>Restore</button>
                <button className="ghost danger" onClick={() => props.onDelete(p.id)}>Delete forever</button>
              </span>
            </div>
          ))}
          {!roots.length && <div className="muted pad">Trash is empty</div>}
        </div>
      </div>
    </div>
  );
}

function StorageModal({ info, onClose }: { info: StorageInfo | null; onClose: () => void }) {
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal sync-modal" onClick={(e) => e.stopPropagation()}>
        <h3 className="pad">Local Storage</h3>
        <div className="sync-body">
          <div className="sync-field">
            <div className="sync-label">Database</div>
            <code className="sync-path">{info?.dbPath || "Loading…"}</code>
          </div>
          <div className="sync-field">
            <div className="sync-label">Device ID</div>
            <code className="sync-path">{info?.deviceId || "—"}</code>
          </div>
          <p className="muted" style={{ margin: 0 }}>
            All notes are stored locally on your device. Only pages you explicitly share via <strong>Collaborate</strong> sync P2P via WebRTC. If you use the AI assistant, the notes it reads are sent to Anthropic.
          </p>
        </div>
      </div>
    </div>
  );
}

function CollaborateModal(props: {
  pageTitle: string;
  roomId: string | null;
  peerIds: string[];
  onClose: () => void;
  onSharePage: () => void;
  onStopSharing: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    if (!props.roomId) return;
    navigator.clipboard.writeText(props.roomId);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="overlay" onClick={props.onClose}>
      <div className="modal sync-modal" onClick={(e) => e.stopPropagation()}>
        <h3 className="pad" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <IconUsers /> Collaborate · {props.pageTitle}
        </h3>
        <div className="sync-body">
          <div className="sync-field">
            <div className="sync-label">P2P Room (WebRTC · Only this page is shared)</div>
            {props.roomId ? (
              <>
                <div className="collab-item">
                  <code style={{ fontSize: 13 }}>{props.roomId}</code>
                  <button className="ghost" style={{ marginLeft: "auto" }} onClick={copy}>
                    {copied ? "Copied!" : "Copy Code"}
                  </button>
                </div>
                <p className="muted" style={{ margin: "6px 0 0" }}>
                  Online peers connected: <strong>{props.peerIds.length}</strong>. Share this code once with collaborators — they click <strong>Join Shared Note</strong> in the sidebar.
                </p>
                <div className="sync-actions" style={{ marginTop: 8 }}>
                  <button className="ghost danger" onClick={props.onStopSharing}>Stop Sharing This Page</button>
                </div>
              </>
            ) : (
              <>
                <div className="muted">This page is private and stored only on your device.</div>
                <div className="sync-actions" style={{ marginTop: 8 }}>
                  <button className="primary" onClick={props.onSharePage}>Share This Page (P2P)</button>
                </div>
              </>
            )}
          </div>

          <div className="sync-note">
            <strong>How P2P Collaboration works:</strong>
            <ol style={{ margin: "4px 0 0", paddingLeft: 18 }}>
              <li>Only this note is shared; your other notes stay private.</li>
              <li>Collaborators enter the Room Code <strong>1 time</strong> via <em>Join Shared Note</em>.</li>
              <li>Offline edits stay in local <code>notetion.db</code> and auto-merge via CRDT when peers are online together.</li>
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}

function JoinModal({ onClose, onJoin }: { onClose: () => void; onJoin: (roomCode: string) => void }) {
  const [code, setCode] = useState("");
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 className="pad" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <IconUsers /> Join Shared Note
        </h3>
        <div className="sync-body">
          <div className="muted">Paste the Room Code from a collaborator (entered once and saved locally):</div>
          <input
            autoFocus
            placeholder="e.g. note-a1b2-c3d4"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && code.trim()) onJoin(code.trim());
            }}
            style={{ border: "1px solid var(--border)", borderRadius: 6, padding: "10px 12px" }}
          />
          <div className="sync-actions">
            <button className="primary" disabled={!code.trim()} onClick={() => onJoin(code.trim())}>
              Join Note
            </button>
            <button className="ghost" onClick={onClose}>Cancel</button>
          </div>
        </div>
      </div>
    </div>
  );
}
