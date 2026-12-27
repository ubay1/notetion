import { invoke } from "@tauri-apps/api/core";
import { addPage, allPages, changeTree, onePage, patchPage } from "./webdb";

export type BlockType =
  | "p" | "h1" | "h2" | "h3" | "bullet" | "number" | "todo" | "toggle"
  | "quote" | "callout" | "warning" | "code" | "divider" | "table" | "image"
  | "calc" | "pomodoro" | "habit" | "secret" | "progress" | "kanban" | "excalidraw";

export interface Block {
  id: string;
  type: BlockType;
  text: string;
  checked?: boolean;
  meta?: string;
  color?: string;
  bg?: string;
  indent?: number;
}

export interface Page {
  id: string;
  parentId: string | null;
  title: string;
  icon: string;
  content: string; // JSON-encoded Block[]
  ydoc: string;    // base64-encoded Yjs state
  roomId: string | null; // P2P WebRTC room (null = private local-only page)
  favorite: boolean;
  trashed: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface StorageInfo {
  deviceId: string;
  dbPath: string;
}

export const isTauri = "__TAURI_INTERNALS__" in window;

// ---- Web version: same interface as the Rust commands, stored in the browser ----
const blankPage = (patch: Partial<Page>): Page => {
  const t = Date.now();
  return {
    id: crypto.randomUUID(), parentId: null, title: "", icon: "", content: "[]", ydoc: "", roomId: null,
    favorite: false, trashed: false, createdAt: t, updatedAt: t, ...patch,
  };
};

const local = {
  getStorageInfo: async (): Promise<StorageInfo> => ({
    deviceId: "browser",
    dbPath: `This browser's storage for ${location.origin} (IndexedDB)`,
  }),
  listPages: async () => (await allPages()).map((p) => ({ ...p, content: "", ydoc: "" })),
  getPage: (id: string) => onePage(id),
  createPage: (parentId: string | null, ydoc = "") => {
    // Ask the browser not to evict the notes when disk space runs low.
    void navigator.storage?.persist?.().catch(() => {});
    return addPage(blankPage({ parentId, ydoc }));
  },
  updatePage: (id: string, title: string, icon: string, content: string, ydoc: string) =>
    patchPage(id, { title, icon, content, ydoc, updatedAt: Date.now() }),
  setFavorite: (id: string, favorite: boolean, ydoc?: string) => patchPage(id, { favorite, ...(ydoc ? { ydoc } : {}) }),
  setTrashed: (id: string, trashed: boolean) => changeTree(id, (p) => ({ ...p, trashed, updatedAt: Date.now() })),
  deletePage: (id: string) => changeTree(id, () => null),
  searchPages: async (query: string) => {
    const q = query.toLowerCase();
    return (await allPages())
      .filter((p) => !p.trashed && (p.title.toLowerCase().includes(q) || p.content.toLowerCase().includes(q)))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 50);
  },
  setPageRoom: (id: string, roomId: string | null) => patchPage(id, { roomId }),
  joinSharedPage: async (roomId: string): Promise<Page> =>
    (await allPages()).find((p) => p.roomId === roomId) ?? addPage(blankPage({ roomId })),
};

const native = {
  getStorageInfo: () => invoke<StorageInfo>("get_storage_info"),
  listPages: () => invoke<Page[]>("list_pages"),
  getPage: (id: string) => invoke<Page | null>("get_page", { id }),
  createPage: (parentId: string | null, ydoc?: string) =>
    invoke<Page>("create_page", { parentId, ydoc }),
  updatePage: (id: string, title: string, icon: string, content: string, ydoc: string) =>
    invoke<void>("update_page", { id, title, icon, content, ydoc }),
  setFavorite: (id: string, favorite: boolean, ydoc?: string) =>
    invoke<void>("set_favorite", { id, favorite, ydoc }),
  setTrashed: (id: string, trashed: boolean) => invoke<void>("set_trashed", { id, trashed }),
  deletePage: (id: string) => invoke<void>("delete_page", { id }),
  searchPages: (query: string) => invoke<Page[]>("search_pages", { query }),
  setPageRoom: (id: string, roomId: string | null) => invoke<void>("set_page_room", { id, roomId }),
  joinSharedPage: (roomId: string) => invoke<Page>("join_shared_page", { roomId }),
};

export const api = isTauri ? native : local;

export const newBlock = (type: BlockType = "p", text = ""): Block => ({
  id: crypto.randomUUID(), type, text,
});
