// Data model for the Trello-style board block. Stored as JSON in Block.meta.

export const LABELS = [
  { id: "green", color: "#4bce97" },
  { id: "yellow", color: "#e2b203" },
  { id: "orange", color: "#f38a3f" },
  { id: "red", color: "#f15b50" },
  { id: "purple", color: "#9f8fef" },
  { id: "blue", color: "#579dff" },
] as const;
const LABEL_IDS: string[] = LABELS.map((l) => l.id);

export const COLUMN_COLORS = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];

export interface CheckItem { id: string; text: string; done: boolean }
export interface Card {
  id: string;
  title: string;
  desc: string;
  labels: string[];
  due: string; // YYYY-MM-DD or ""
  done: boolean;
  checklist: CheckItem[];
}
export interface Column { id: string; title: string; color: string; cards: Card[] }
export interface Board { columns: Column[] }

const uid = () => crypto.randomUUID();
const str = (v: unknown) => (typeof v === "string" ? v : "");
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

export const newCard = (title: string): Card => ({
  id: uid(), title, desc: "", labels: [], due: "", done: false, checklist: [],
});
/** For lists without a stored color: older boards, and lists written by the AI without one. */
const guessColor = (title: string) =>
  /done|complete|selesai/i.test(title) ? "green" : /doing|progress|proses|jalan/i.test(title) ? "orange" : "gray";
const columnColor = (color: string, title: string) => (COLUMN_COLORS.includes(color) ? color : guessColor(title));

export const newColumn = (title: string, color = ""): Column => ({
  id: uid(), title, color: columnColor(color, title), cards: [],
});
export const defaultBoard = (): Board => ({ columns: ["Not started", "In progress", "Done"].map((t) => newColumn(t)) });

export function parseBoard(meta?: string): Board {
  try {
    const raw = JSON.parse(meta || "");
    if (!Array.isArray(raw?.columns)) return { columns: [] };
    return {
      columns: raw.columns.filter(Boolean).map((c: Partial<Column>, ci: number) => ({
        id: str(c.id) || `col-${ci}`,
        title: str(c.title),
        color: columnColor(str(c.color), str(c.title)),
        cards: (Array.isArray(c.cards) ? c.cards : []).filter(Boolean).map((k: Partial<Card>, ki: number) => ({
          id: str(k.id) || `card-${ci}-${ki}`,
          title: str(k.title),
          desc: str(k.desc),
          labels: Array.isArray(k.labels) ? k.labels.filter((l) => LABEL_IDS.includes(l)) : [],
          due: isDate(str(k.due)) ? str(k.due) : "",
          done: Boolean(k.done),
          checklist: (Array.isArray(k.checklist) ? k.checklist : []).filter(Boolean).map((i, ii) => ({
            id: str(i.id) || `item-${ci}-${ki}-${ii}`, text: str(i.text), done: Boolean(i.done),
          })),
        })),
      })),
    };
  } catch {
    return { columns: [] };
  }
}

/** Move a card so it lands before `beforeId` (or at the end of the column when null). */
export function moveCard(board: Board, cardId: string, toColumn: string, beforeId: string | null): Board {
  const card = board.columns.flatMap((c) => c.cards).find((k) => k.id === cardId);
  if (!card || beforeId === cardId || !board.columns.some((c) => c.id === toColumn)) return board;
  return {
    columns: board.columns.map((c) => {
      const cards = c.cards.filter((k) => k.id !== cardId);
      if (c.id === toColumn) {
        const at = beforeId ? cards.findIndex((k) => k.id === beforeId) : -1;
        cards.splice(at < 0 ? cards.length : at, 0, card);
      }
      return { ...c, cards };
    }),
  };
}

/** Move a list so it lands before `beforeId` (or last when null). */
export function moveColumn(board: Board, colId: string, beforeId: string | null): Board {
  const col = board.columns.find((c) => c.id === colId);
  if (!col || beforeId === colId) return board;
  const columns = board.columns.filter((c) => c.id !== colId);
  const at = beforeId ? columns.findIndex((c) => c.id === beforeId) : -1;
  columns.splice(at < 0 ? columns.length : at, 0, col);
  return { columns };
}

// ---------- Markdown form, used by the AI assistant ----------
// ## Column | color: orange
// - [ ] Card title | due: 2026-01-31 | labels: red, blue
//   Description line
//   - [x] Checklist item
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ").trim();

export function boardToMarkdown(b: Board): string {
  const out: string[] = [];
  for (const c of b.columns) {
    out.push(`## ${oneLine(c.title) || "Untitled"} | color: ${c.color}`);
    for (const k of c.cards) {
      let line = `- [${k.done ? "x" : " "}] ${oneLine(k.title) || "Untitled"}`;
      if (k.due) line += ` | due: ${k.due}`;
      if (k.labels.length) line += ` | labels: ${k.labels.join(", ")}`;
      out.push(line);
      if (k.desc) out.push(...k.desc.split("\n").map((l) => `  ${l}`));
      out.push(...k.checklist.map((i) => `  - [${i.done ? "x" : " "}] ${oneLine(i.text)}`));
    }
  }
  return out.join("\n");
}

export function boardFromMarkdown(md: string): Board {
  const board: Board = { columns: [] };
  let card: Card | null = null;
  for (const line of md.split("\n")) {
    const head = line.match(/^#{1,3}\s+(.*)$/);
    const col = board.columns[board.columns.length - 1];
    const top = line.match(/^[-*]\s+(?:\[([ xX])\]\s+)?(.*)$/);
    const item = line.match(/^\s+[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (head) {
      const [, title, color] = head[1].match(/^(.*?)(?:\s*\|\s*color:\s*(\w+))?\s*$/i)!;
      board.columns.push(newColumn(title.trim(), (color ?? "").toLowerCase()));
      card = null;
    } else if (top && col) {
      let title = top[2];
      const next = newCard("");
      next.done = (top[1] ?? "").toLowerCase() === "x";
      title = title.replace(/\s*\|\s*due:\s*(\d{4}-\d{2}-\d{2})/i, (_, d: string) => ((next.due = d), ""));
      title = title.replace(/\s*\|\s*labels:\s*([a-z, ]+)/i, (_, l: string) => {
        next.labels = l.toLowerCase().split(",").map((s) => s.trim()).filter((s) => LABEL_IDS.includes(s));
        return "";
      });
      next.title = title.trim();
      col.cards.push(next);
      card = next;
    } else if (card && item) {
      card.checklist.push({ id: uid(), text: item[2].trim(), done: item[1].toLowerCase() === "x" });
    } else if (card && line.trim()) {
      card.desc += (card.desc ? "\n" : "") + line.replace(/^ {1,2}/, "");
    }
  }
  return board;
}
