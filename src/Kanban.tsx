import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Board, Card, Column, COLUMN_COLORS, LABELS, moveCard, moveColumn, newCard, newColumn, parseBoard } from "./board";
import { IconBoard, IconGrip, IconPlus, IconTrash } from "./Icons";

const labelColor = (id: string) => LABELS.find((l) => l.id === id)?.color;
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const fmtDue = (due: string) =>
  new Date(`${due}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

type Drop = { colId: string; beforeId: string | null };

export default function KanbanBlock({ meta, onChange }: { meta?: string; onChange: (meta: string) => void }) {
  const board = useMemo(() => parseBoard(meta), [meta]);
  const boardRef = useRef(board);
  boardRef.current = board;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [adding, setAdding] = useState<{ colId: string; top: boolean } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ colId: string; x: number; y: number } | null>(null);
  const [colDrag, setColDrag] = useState<{ id: string; beforeId: string | null } | null>(null);
  const [draft, setDraft] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ card: Card; x: number; y: number; w: number } | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);

  const save = (b: Board) => {
    boardRef.current = b;
    onChange(JSON.stringify(b));
  };
  const setColumns = (fn: (cols: Column[]) => Column[]) => save({ columns: fn(boardRef.current.columns) });
  const patchCol = (id: string, fn: (c: Column) => Column) =>
    setColumns((cols) => cols.map((c) => (c.id === id ? fn(c) : c)));
  const patchCard = (id: string, patch: Partial<Card>) =>
    setColumns((cols) =>
      cols.map((c) => ({ ...c, cards: c.cards.map((k) => (k.id === id ? { ...k, ...patch } : k)) })),
    );
  const deleteCard = (id: string) => {
    setOpenId(null);
    setColumns((cols) => cols.map((c) => ({ ...c, cards: c.cards.filter((k) => k.id !== id) })));
  };
  const addColumn = () => {
    const col = newColumn("New list");
    setColumns((cols) => [...cols, col]);
    setRenaming(col.id);
  };
  const addCard = (colId: string, top: boolean) => {
    const title = draft.trim();
    setDraft("");
    if (!title) return;
    patchCol(colId, (c) => ({ ...c, cards: top ? [newCard(title), ...c.cards] : [...c.cards, newCard(title)] }));
  };

  // Pointer-based drag, like block reordering: HTML5 drag & drop is intercepted by the Tauri webview.
  const track = (e: React.PointerEvent, onDrag: (ev: PointerEvent) => void, onEnd: (moved: boolean) => void) => {
    e.preventDefault();
    const [sx, sy] = [e.clientX, e.clientY];
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
      moved = true;
      onDrag(ev);
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", stop);
      stopDrag.current = null;
      setDrag(null);
      setDrop(null);
      setColDrag(null);
    };
    const onUp = () => {
      stop();
      onEnd(moved);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", stop);
    stopDrag.current = stop;
  };
  const columnEls = () => Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-col-id]") ?? []);

  const startCardDrag = (e: React.PointerEvent<HTMLElement>, card: Card) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const [sx, sy] = [e.clientX, e.clientY];
    let target: Drop | null = null;
    track(
      e,
      (ev) => {
        setDrag({ card, x: rect.left + ev.clientX - sx, y: rect.top + ev.clientY - sy, w: rect.width });
        const area = rootRef.current!.getBoundingClientRect();
        // The whole height of the board counts, so short and empty lists are easy to hit.
        const col = ev.clientY < area.top - 20 || ev.clientY > area.bottom + 40 ? undefined : columnEls().find((el) => {
          const r = el.getBoundingClientRect();
          return ev.clientX >= r.left - 8 && ev.clientX <= r.right + 8;
        });
        const before = col && Array.from(col.querySelectorAll<HTMLElement>("[data-card-id]")).find((el) => {
          const r = el.getBoundingClientRect();
          return el.dataset.cardId !== card.id && ev.clientY < r.top + r.height / 2;
        });
        target = col ? { colId: col.dataset.colId!, beforeId: before?.dataset.cardId ?? null } : null;
        setDrop(target);
      },
      (moved) => {
        if (!moved) setOpenId(card.id);
        else if (target) save(moveCard(boardRef.current, card.id, target.colId, target.beforeId));
      },
    );
  };

  const startColumnDrag = (e: React.PointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0) return;
    let beforeId: string | null = null;
    track(
      e,
      (ev) => {
        const next = columnEls().find((el) => {
          const r = el.getBoundingClientRect();
          return el.dataset.colId !== id && ev.clientX < r.left + r.width / 2;
        });
        beforeId = next?.dataset.colId ?? null;
        setColDrag({ id, beforeId });
      },
      (moved) => { if (moved) save(moveColumn(boardRef.current, id, beforeId)); },
    );
  };

  const cardInput = (colId: string, top: boolean) => (
    <div className="kb-add" data-native-undo>
      <textarea
        autoFocus
        rows={1}
        value={draft}
        placeholder="Type a name…"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey) { e.preventDefault(); addCard(colId, top); }
          if (e.key === "Escape") { setDraft(""); setAdding(null); }
        }}
        onBlur={() => { addCard(colId, top); setAdding(null); }}
      />
    </div>
  );
  const menuCol = board.columns.find((c) => c.id === menu?.colId);

  const openCol = board.columns.find((c) => c.cards.some((k) => k.id === openId));
  const openCard = openCol?.cards.find((k) => k.id === openId);

  return (
    <div className="kanban-block" ref={rootRef}>
      <div className="kb-tabs">
        <span className="kb-tab"><IconBoard /> Board</span>
        <button className="ghost icon-btn" title="Add list" aria-label="Add list" onClick={addColumn}><IconPlus /></button>
      </div>
      <div className="kb-columns">
        {board.columns.map((col, ci) => (
          <div
            key={col.id}
            data-col-id={col.id}
            className={`kb-col ${colDrag?.id === col.id ? "dragging" : ""} ${
              colDrag && colDrag.id !== col.id
                ? colDrag.beforeId === col.id
                  ? "drop-before"
                  : colDrag.beforeId === null && !board.columns.slice(ci + 1).some((c) => c.id !== colDrag.id)
                    ? "drop-after"
                    : ""
                : ""
            }`}
          >
            <div className="kb-col-head">
              <span className="kb-grip" title="Drag to move list" onPointerDown={(e) => startColumnDrag(e, col.id)}><IconGrip /></span>
              {renaming === col.id ? (
                <input
                  autoFocus
                  className={`kb-pill kb-c-${col.color}`}
                  value={col.title}
                  aria-label="List name"
                  style={{ width: `calc(${Math.max(4, col.title.length + 1)}ch + 16px)` }}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => patchCol(col.id, (c) => ({ ...c, title: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter" || e.key === "Escape") setRenaming(null);
                  }}
                  onBlur={() => setRenaming(null)}
                />
              ) : (
                <button className={`kb-pill kb-c-${col.color}`} title="Rename list" onClick={() => setRenaming(col.id)}>
                  {col.title || "Untitled"}
                </button>
              )}
              <span className="kb-count">{col.cards.length}</span>
              <span className="kb-col-actions">
                <button
                  className="ghost icon-btn"
                  title="List options"
                  aria-label="List options"
                  onClick={(e) => {
                    const b = e.currentTarget.getBoundingClientRect();
                    setMenu({
                      colId: col.id,
                      x: Math.max(8, Math.min(b.left, window.innerWidth - 208)),
                      y: Math.max(8, Math.min(b.bottom + 4, window.innerHeight - 170)),
                    });
                  }}
                >
                  <span className="kb-dots">•••</span>
                </button>
                <button
                  className="ghost icon-btn"
                  title="Add card at the top"
                  aria-label="Add card at the top"
                  onClick={() => { setDraft(""); setAdding({ colId: col.id, top: true }); }}
                >
                  <IconPlus />
                </button>
              </span>
            </div>
            <div className="kb-cards">
              {adding?.colId === col.id && adding.top && cardInput(col.id, true)}
              {col.cards.map((k) => (
                <div key={k.id}>
                  {drop?.colId === col.id && drop.beforeId === k.id && <div className="kb-drop" />}
                  <div
                    className={`kb-card ${drag?.card.id === k.id ? "dragging" : ""}`}
                    data-card-id={k.id}
                    role="button"
                    tabIndex={0}
                    onPointerDown={(e) => startCardDrag(e, k)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") { e.preventDefault(); setOpenId(k.id); }
                    }}
                  >
                    <CardFace card={k} />
                  </div>
                </div>
              ))}
              {drop?.colId === col.id && !drop.beforeId && <div className="kb-drop" />}
              {adding?.colId === col.id && !adding.top && cardInput(col.id, false)}
            </div>
            <button className="ghost kb-add-btn" onClick={() => { setDraft(""); setAdding({ colId: col.id, top: false }); }}>
              <IconPlus /> New
            </button>
          </div>
        ))}
      </div>

      {menu && menuCol && (
        <ColumnMenu
          x={menu.x}
          y={menu.y}
          column={menuCol}
          onRename={() => { setMenu(null); setRenaming(menuCol.id); }}
          onColor={(color) => patchCol(menuCol.id, (c) => ({ ...c, color }))}
          onDelete={() => { setMenu(null); setColumns((cols) => cols.filter((c) => c.id !== menuCol.id)); }}
          onClose={() => setMenu(null)}
        />
      )}
      {drag && createPortal(
        <div className="kb-card kb-ghost" style={{ left: drag.x, top: drag.y, width: drag.w }}>
          <CardFace card={drag.card} />
        </div>,
        document.body,
      )}
      {openCard && openCol && (
        <CardModal
          card={openCard}
          columns={board.columns}
          columnId={openCol.id}
          onPatch={(p) => patchCard(openCard.id, p)}
          onMove={(colId) => save(moveCard(boardRef.current, openCard.id, colId, null))}
          onDelete={() => deleteCard(openCard.id)}
          onClose={() => setOpenId(null)}
        />
      )}
    </div>
  );
}

function ColumnMenu(props: {
  x: number;
  y: number;
  column: Column;
  onRename: () => void;
  onColor: (color: string) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const close = useRef(props.onClose);
  close.current = props.onClose;
  useEffect(() => {
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close.current(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close.current(); };
    const onScroll = () => close.current();
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, []);
  return createPortal(
    <div ref={ref} className="block-menu kb-menu" style={{ left: props.x, top: props.y }}>
      <button className="block-menu-item" onClick={props.onRename}>Rename</button>
      <div className="kb-colors">
        {COLUMN_COLORS.map((c) => (
          <button
            key={c}
            className={`kb-c-${c}`}
            title={c}
            aria-label={c}
            aria-pressed={props.column.color === c}
            onClick={() => props.onColor(c)}
          >
            {props.column.color === c ? "✓" : "A"}
          </button>
        ))}
      </div>
      <button className="block-menu-item danger" title="⌘Z / Ctrl+Z to undo" onClick={props.onDelete}>
        <span className="bm-icon"><IconTrash /></span> Delete list
      </button>
    </div>,
    document.body,
  );
}

function CardFace({ card }: { card: Card }) {
  const done = card.checklist.filter((i) => i.done).length;
  const overdue = card.due && !card.done && card.due < today();
  return (
    <>
      {card.labels.length > 0 && (
        <div className="kb-labels">
          {card.labels.map((l) => <span key={l} title={l} style={{ background: labelColor(l) }} />)}
        </div>
      )}
      <div className={`kb-title ${card.done ? "is-done" : ""}`}>{card.title || "Untitled"}</div>
      {(card.due || card.desc || card.checklist.length > 0) && (
        <div className="kb-meta">
          {card.due && <span className={overdue ? "overdue" : ""}>{fmtDue(card.due)}</span>}
          {card.checklist.length > 0 && <span>☑ {done}/{card.checklist.length}</span>}
          {card.desc && <span title="Has description">≡</span>}
        </div>
      )}
    </>
  );
}

function CardModal(props: {
  card: Card;
  columns: Column[];
  columnId: string;
  onPatch: (p: Partial<Card>) => void;
  onMove: (colId: string) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const { card, onPatch } = props;
  const [item, setItem] = useState("");
  const close = useRef(props.onClose);
  close.current = props.onClose;
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close.current(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const setItems = (checklist: Card["checklist"]) => onPatch({ checklist });

  return createPortal(
    <div className="overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="modal kb-modal" role="dialog" aria-label="Card details">
        <input
          autoFocus
          className="kb-modal-title"
          value={card.title}
          placeholder="Card title"
          onChange={(e) => onPatch({ title: e.target.value })}
        />
        <div className="kb-form">
          <label className="kb-complete">
            <input type="checkbox" checked={card.done} onChange={() => onPatch({ done: !card.done })} /> Mark as complete
          </label>
          <div className="kb-row">
            <label>List
              <select value={props.columnId} onChange={(e) => props.onMove(e.target.value)}>
                {props.columns.map((c) => <option key={c.id} value={c.id}>{c.title || "Untitled"}</option>)}
              </select>
            </label>
            <label>Due date
              <input type="date" value={card.due} onChange={(e) => onPatch({ due: e.target.value })} />
            </label>
          </div>
          <div>
            <div className="sync-label">Labels</div>
            <div className="kb-label-picker">
              {LABELS.map((l) => {
                const on = card.labels.includes(l.id);
                return (
                  <button
                    key={l.id}
                    title={l.id}
                    aria-pressed={on}
                    style={{ background: l.color }}
                    onClick={() => onPatch({ labels: on ? card.labels.filter((x) => x !== l.id) : [...card.labels, l.id] })}
                  >
                    {on ? "✓" : ""}
                  </button>
                );
              })}
            </div>
          </div>
          <label>Description
            <textarea
              rows={4}
              value={card.desc}
              placeholder="Add more detail…"
              onChange={(e) => onPatch({ desc: e.target.value })}
            />
          </label>
          <div>
            <div className="sync-label">Checklist</div>
            {card.checklist.map((i) => (
              <div key={i.id} className="kb-check">
                <input
                  type="checkbox"
                  checked={i.done}
                  aria-label="Done"
                  onChange={() => setItems(card.checklist.map((x) => (x.id === i.id ? { ...x, done: !x.done } : x)))}
                />
                <input
                  value={i.text}
                  aria-label="Checklist item"
                  onChange={(e) => setItems(card.checklist.map((x) => (x.id === i.id ? { ...x, text: e.target.value } : x)))}
                />
                <button className="ghost danger" title="Remove item" onClick={() => setItems(card.checklist.filter((x) => x.id !== i.id))}>×</button>
              </div>
            ))}
            <input
              className="kb-new-item"
              value={item}
              placeholder="Add an item, then Enter"
              onChange={(e) => setItem(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing || !item.trim()) return;
                setItems([...card.checklist, { id: crypto.randomUUID(), text: item.trim(), done: false }]);
                setItem("");
              }}
            />
          </div>
          <div className="kb-row">
            <button className="ghost danger icon-btn" onClick={props.onDelete}><IconTrash /> Delete card</button>
            <button className="primary" style={{ marginLeft: "auto" }} onClick={props.onClose}>Done</button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
