import * as Y from "yjs";
import { Block, BlockType, Page } from "./api";

export function toB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

export function fromB64(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function syncYText(yt: Y.Text, next: string) {
  const prev = yt.toString();
  if (prev === next) return;
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev[start] === next[start]) start++;
  let endPrev = prev.length;
  let endNext = next.length;
  while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) {
    endPrev--;
    endNext--;
  }
  if (endPrev > start) yt.delete(start, endPrev - start);
  if (endNext > start) yt.insert(start, next.slice(start, endNext));
}

function makeYBlock(b: Block): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  m.set("id", b.id);
  m.set("type", b.type);
  const yt = new Y.Text();
  if (b.text) yt.insert(0, b.text);
  m.set("text", yt);
  if (b.checked !== undefined) m.set("checked", b.checked);
  if (b.meta !== undefined) m.set("meta", b.meta);
  if (b.color !== undefined) m.set("color", b.color);
  if (b.bg !== undefined) m.set("bg", b.bg);
  if (b.indent !== undefined) m.set("indent", b.indent);
  return m;
}

export function loadDoc(ydocB64?: string, fallback?: Partial<Page>, fallbackBlocks?: Block[]): Y.Doc {
  const doc = new Y.Doc();
  if (ydocB64) {
    try {
      const bytes = fromB64(ydocB64);
      if (bytes.length > 0) Y.applyUpdate(doc, bytes);
    } catch {
      // ignore corrupted update and rebuild from fallback
    }
  }
  const meta = doc.getMap("meta");
  const yblocks = doc.getArray<Y.Map<unknown>>("blocks");
  if (fallback && meta.size === 0) {
    doc.transact(() => {
      if (fallback.parentId !== undefined) meta.set("parentId", fallback.parentId);
      meta.set("title", fallback.title ?? "");
      meta.set("icon", fallback.icon ?? "");
      meta.set("favorite", fallback.favorite ?? false);
      meta.set("trashed", fallback.trashed ?? false);
      meta.set("createdAt", fallback.createdAt ?? Date.now());
      if (fallbackBlocks?.length && yblocks.length === 0) {
        yblocks.insert(0, fallbackBlocks.map(makeYBlock));
      }
    });
  }
  return doc;
}

export function writePageToDoc(
  doc: Y.Doc,
  patch: {
    parentId?: string | null;
    title?: string;
    icon?: string;
    favorite?: boolean;
    trashed?: boolean;
    createdAt?: number;
    blocks?: Block[];
  },
): string {
  doc.transact(() => {
    const meta = doc.getMap("meta");
    if (patch.parentId !== undefined && meta.get("parentId") !== patch.parentId) {
      meta.set("parentId", patch.parentId);
    }
    if (patch.title !== undefined && meta.get("title") !== patch.title) meta.set("title", patch.title);
    if (patch.icon !== undefined && meta.get("icon") !== patch.icon) meta.set("icon", patch.icon);
    if (patch.favorite !== undefined && meta.get("favorite") !== patch.favorite) {
      meta.set("favorite", patch.favorite);
    }
    if (patch.trashed !== undefined && meta.get("trashed") !== patch.trashed) {
      meta.set("trashed", patch.trashed);
    }
    if (patch.createdAt !== undefined && meta.get("createdAt") === undefined) {
      meta.set("createdAt", patch.createdAt);
    }

    if (patch.blocks) {
      const yblocks = doc.getArray<Y.Map<unknown>>("blocks");
      const targetIds = new Set(patch.blocks.map((b) => b.id));

      // 1. Delete removed blocks
      for (let i = yblocks.length - 1; i >= 0; i--) {
        const id = yblocks.get(i).get("id") as string;
        if (!targetIds.has(id)) yblocks.delete(i, 1);
      }

      // 2. If existing relative order changed (drag-reorder), remove out-of-order entries so they re-insert cleanly
      const targetOrder = new Map(patch.blocks.map((b, idx) => [b.id, idx]));
      let lastIdx = -1;
      for (let i = 0; i < yblocks.length; i++) {
        const idx = targetOrder.get(yblocks.get(i).get("id") as string) ?? -1;
        if (idx < lastIdx) {
          yblocks.delete(i, 1);
          i--;
        } else {
          lastIdx = idx;
        }
      }

      // 3. Insert missing blocks & update existing in-place
      for (let i = 0; i < patch.blocks.length; i++) {
        const b = patch.blocks[i];
        const cur = i < yblocks.length ? yblocks.get(i) : undefined;
        if (!cur || cur.get("id") !== b.id) {
          yblocks.insert(i, [makeYBlock(b)]);
          continue;
        }
        if (cur.get("type") !== b.type) cur.set("type", b.type);
        if (cur.get("checked") !== b.checked) {
          if (b.checked === undefined) cur.delete("checked");
          else cur.set("checked", b.checked);
        }
        if (cur.get("meta") !== b.meta) {
          if (b.meta === undefined) cur.delete("meta");
          else cur.set("meta", b.meta);
        }
        if (cur.get("color") !== b.color) {
          if (b.color === undefined) cur.delete("color");
          else cur.set("color", b.color);
        }
        if (cur.get("bg") !== b.bg) {
          if (b.bg === undefined) cur.delete("bg");
          else cur.set("bg", b.bg);
        }
        if (cur.get("indent") !== b.indent) {
          if (b.indent === undefined) cur.delete("indent");
          else cur.set("indent", b.indent);
        }
        const yt = cur.get("text");
        if (yt instanceof Y.Text) syncYText(yt, b.text);
        else {
          const nextYt = new Y.Text();
          if (b.text) nextYt.insert(0, b.text);
          cur.set("text", nextYt);
        }
      }
    }
  });
  return toB64(Y.encodeStateAsUpdate(doc));
}

export function readDocState(doc: Y.Doc): {
  parentId: string | null;
  title: string;
  icon: string;
  favorite: boolean;
  trashed: boolean;
  createdAt: number;
  blocks: Block[];
  ydoc: string;
} {
  const meta = doc.getMap("meta");
  const yblocks = doc.getArray<Y.Map<unknown>>("blocks");
  const blocks: Block[] = yblocks.toArray().map((m) => {
    const t = m.get("text");
    const checked = m.get("checked");
    const blockMeta = m.get("meta");
    const color = m.get("color");
    const bg = m.get("bg");
    const indent = m.get("indent");
    return {
      id: (m.get("id") as string) || crypto.randomUUID(),
      type: ((m.get("type") as BlockType) || "p"),
      text: t instanceof Y.Text ? t.toString() : String(t ?? ""),
      ...(checked !== undefined ? { checked: Boolean(checked) } : {}),
      ...(blockMeta !== undefined ? { meta: String(blockMeta) } : {}),
      ...(color !== undefined ? { color: String(color) } : {}),
      ...(bg !== undefined ? { bg: String(bg) } : {}),
      ...(indent !== undefined ? { indent: Number(indent) } : {}),
    };
  });
  return {
    parentId: (meta.get("parentId") as string | null) ?? null,
    title: (meta.get("title") as string) ?? "",
    icon: (meta.get("icon") as string) ?? "",
    favorite: Boolean(meta.get("favorite")),
    trashed: Boolean(meta.get("trashed")),
    createdAt: (meta.get("createdAt") as number) || Date.now(),
    blocks,
    ydoc: toB64(Y.encodeStateAsUpdate(doc)),
  };
}

export function mergeUpdates(localB64: string, remoteUpdatesB64: string[]): {
  changed: boolean;
  merged: ReturnType<typeof readDocState>;
} {
  const doc = loadDoc(localB64);
  const before = toB64(Y.encodeStateAsUpdate(doc));
  for (const u of remoteUpdatesB64) {
    if (!u || u === localB64) continue;
    try {
      const bytes = fromB64(u);
      if (bytes.length > 0) Y.applyUpdate(doc, bytes);
    } catch {
      // skip invalid remote file
    }
  }
  const state = readDocState(doc);
  return { changed: state.ydoc !== before, merged: state };
}

