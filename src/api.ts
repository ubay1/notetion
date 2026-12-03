import { invoke } from "@tauri-apps/api/core";

export type BlockType =
  | "p" | "h1" | "h2" | "h3" | "bullet" | "number" | "todo" | "toggle"
  | "quote" | "callout" | "warning" | "code" | "divider" | "table" | "image"
  | "calc" | "pomodoro" | "habit" | "secret" | "progress";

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

// ---- Browser fallback (localStorage) so `npm run dev` works without Tauri ----
const KEY = "notetion.pages";
const load = (): Page[] => JSON.parse(localStorage.getItem(KEY) || "[]");
const save = (p: Page[]) => localStorage.setItem(KEY, JSON.stringify(p));
const descendants = (all: Page[], id: string): string[] => {
  const out = [id];
  for (let i = 0; i < out.length; i++)
    all.filter((p) => p.parentId === out[i]).forEach((c) => out.push(c.id));
  return out;
};

const local = {
  getStorageInfo: async (): Promise<StorageInfo> => ({
    deviceId: "browser-local",
    dbPath: "Browser localStorage (key: notetion.pages)",
  }),
  listPages: async () => load().map((p) => ({ ...p, content: "", ydoc: "" })),
  getPage: async (id: string) => load().find((p) => p.id === id) ?? null,
  createPage: async (parentId: string | null, ydoc = "") => {
    const t = Date.now();
    const page: Page = {
      id: crypto.randomUUID(), parentId, title: "", icon: "", content: "[]", ydoc, roomId: null,
      favorite: false, trashed: false, createdAt: t, updatedAt: t,
    };
    save([...load(), page]);
    return page;
  },
  updatePage: async (id: string, title: string, icon: string, content: string, ydoc: string) =>
    save(load().map((p) => (p.id === id ? { ...p, title, icon, content, ydoc, updatedAt: Date.now() } : p))),
  setFavorite: async (id: string, favorite: boolean, ydoc?: string) =>
    save(load().map((p) => (p.id === id ? { ...p, favorite, ...(ydoc ? { ydoc } : {}) } : p))),
  setTrashed: async (id: string, trashed: boolean) => {
    const all = load();
    const ids = new Set(descendants(all, id));
    save(all.map((p) => (ids.has(p.id) ? { ...p, trashed } : p)));
  },
  deletePage: async (id: string) => {
    const all = load();
    const ids = new Set(descendants(all, id));
    save(all.filter((p) => !ids.has(p.id)));
  },
  searchPages: async (query: string) => {
    const q = query.toLowerCase();
    return load().filter(
      (p) => !p.trashed && (p.title.toLowerCase().includes(q) || p.content.toLowerCase().includes(q)),
    );
  },
  setPageRoom: async (id: string, roomId: string | null) =>
    save(load().map((p) => (p.id === id ? { ...p, roomId } : p))),
  joinSharedPage: async (roomId: string): Promise<Page> => {
    const all = load();
    const existing = all.find((p) => p.roomId === roomId);
    if (existing) return existing;
    const t = Date.now();
    const page: Page = {
      id: crypto.randomUUID(), parentId: null, title: "", icon: "", content: "[]", ydoc: "",
      roomId, favorite: false, trashed: false, createdAt: t, updatedAt: t,
    };
    save([...all, page]);
    return page;
  },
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
