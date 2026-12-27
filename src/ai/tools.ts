import type Anthropic from "@anthropic-ai/sdk";
import { Block, Page } from "../api";
import { blockToMarkdown, markdownToBlocks } from "../markdown";

export interface PageDoc { id: string; title: string; icon: string; parentId: string | null; blocks: Block[] }

/** What the assistant may touch. Implemented by App, so edits share the editor's save path. */
export interface Workspace {
  listPages(): Promise<Page[]>;
  getPage(id: string): Promise<PageDoc | null>;
  /** `change` runs synchronously against the newest version of the page. */
  editPage(id: string, change: (page: PageDoc) => Partial<Pick<PageDoc, "title" | "icon" | "blocks">>): Promise<void>;
  createPage(parentId: string | null, title: string, icon: string, blocks: Block[]): Promise<string>;
}

/** Note content the user attached to a message. `text` is set when only part of a block was selected. */
export interface Attachment { pageId: string; title: string; blockIds: string[]; text?: string; preview: string }

/** Attachments as the model sees them, read when the message is sent so edits made since then count. */
export async function describeAttachments(items: Attachment[], ws: Workspace): Promise<string> {
  const out: string[] = [];
  for (const a of items) {
    const page = await ws.getPage(a.pageId);
    const blocks = page?.blocks.filter((b) => a.blockIds.includes(b.id)) ?? [];
    if (!page || !blocks.length) continue; // deleted since
    out.push(
      `<selection page_id="${page.id}" title=${JSON.stringify(page.title || "Untitled")}>`,
      ...blocks.map(blockTag),
      ...(a.text ? [`Highlighted part: """${a.text}"""`] : []),
      "</selection>",
    );
  }
  return out.join("\n");
}

/** The open note in full, so a small-quota model needn't spend a request on reading it. "" when it is long. */
export async function describePage(id: string, ws: Workspace, maxChars = 6000): Promise<string> {
  const page = await ws.getPage(id);
  const text = page?.blocks.map(blockTag).join("\n") ?? "";
  return text && text.length <= maxChars ? `<page page_id="${id}">\n${text}\n</page>` : "";
}

type Input = Record<string, unknown>;
/** A validated call. Edits carry a preview for the approval card. */
export interface PreparedCall {
  title: string;
  before?: string;
  after?: string;
  run: () => Promise<{ text: string; pageId?: string }>;
}
interface ToolDef {
  description: string;
  properties: Record<string, object>;
  required: string[];
  write: boolean;
  prepare: (input: Input, ws: Workspace) => Promise<PreparedCall>;
}

const need = (input: Input, key: string): string => {
  const v = input[key];
  if (typeof v !== "string" || !v.trim()) throw new Error(`"${key}" must be a non-empty string`);
  return v;
};
const optional = (input: Input, key: string): string | undefined => {
  const v = input[key];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") throw new Error(`"${key}" must be a string`);
  return v;
};

const shortId = (id: string) => id.slice(0, 8);
const blockTag = (b: Block) => `<block id="${shortId(b.id)}">${blockToMarkdown(b)}</block>`;
function findById<T extends { id: string }>(items: T[], ref: string, what: string): T {
  const exact = items.find((x) => x.id === ref);
  if (exact) return exact;
  const hits = ref.length >= 8 ? items.filter((x) => x.id.startsWith(ref)) : [];
  if (hits.length !== 1) throw new Error(`No ${what} with id "${ref}". Read it again to get current ids.`);
  return hits[0];
}
async function loadPage(ws: Workspace, ref: string): Promise<PageDoc> {
  const page = await ws.getPage(findById(await ws.listPages(), ref, "page").id);
  if (!page) throw new Error(`Page "${ref}" no longer exists`);
  return page;
}
const nameOf = (p: { title: string }) => `“${p.title || "Untitled"}”`;
const parseMd = (md: string) => {
  const blocks = markdownToBlocks(md);
  if (!blocks.length) throw new Error("The Markdown produced no blocks");
  return blocks;
};
const toMd = (blocks: Block[]) => blocks.map(blockToMarkdown).join("\n");

/** The blocks with these ids, once each and in page order. */
function blocksIn(page: PageDoc, refs: unknown): Block[] {
  if (!Array.isArray(refs) || !refs.length || !refs.every((r): r is string => typeof r === "string")) {
    throw new Error('"block_ids" must be a non-empty list of strings');
  }
  const ids = new Set(refs.map((r) => findById(page.blocks, r, "block").id));
  return page.blocks.filter((b) => ids.has(b.id));
}

const PAGE_ID = { type: "string", description: "Page id from list_pages or search_pages" };
const MARKDOWN = { type: "string", description: "Content in the Markdown dialect described in the system prompt" };

const TOOLS: Record<string, ToolDef> = {
  list_pages: {
    description: "List every note with its id, title and parent. Call this to find notes or to see how the workspace is organised.",
    properties: {}, required: [], write: false,
    prepare: async (_, ws) => ({
      title: "List pages",
      run: async () => {
        const pages = await ws.listPages();
        return {
          text: pages.map((p) => `${p.id} | ${p.title || "Untitled"}${p.parentId ? ` | parent: ${p.parentId}` : ""}`).join("\n") || "No pages yet.",
        };
      },
    }),
  },
  search_pages: {
    description: "Find notes whose title or text contains a phrase (case-insensitive). Returns page ids with the matching lines.",
    properties: { query: { type: "string", description: "Word or phrase to look for" } },
    required: ["query"], write: false,
    prepare: async (input, ws) => {
      const query = need(input, "query");
      return {
        title: `Search “${query}”`,
        run: async () => {
          const q = query.toLowerCase();
          const out: string[] = [];
          for (const meta of await ws.listPages()) {
            const page = await ws.getPage(meta.id);
            if (!page) continue;
            const hits = toMd(page.blocks).split("\n").filter((l) => l.toLowerCase().includes(q));
            if (!hits.length && !page.title.toLowerCase().includes(q)) continue;
            out.push(`${page.id} | ${page.title || "Untitled"}`, ...hits.slice(0, 5).map((l) => `    ${l.trim().slice(0, 200)}`));
            if (out.length > 120) { out.push("(more results omitted; use a narrower query)"); break; }
          }
          return { text: out.join("\n") || "No matches." };
        },
      };
    },
  },
  read_page: {
    description: "Read one note. Each block is returned as <block id=\"…\">Markdown</block>; use those ids when editing. Read a note before you edit it.",
    properties: { page_id: PAGE_ID }, required: ["page_id"], write: false,
    prepare: async (input, ws) => {
      const page = await loadPage(ws, need(input, "page_id"));
      return {
        title: `Read ${nameOf(page)}`,
        run: async () => ({
          text: `Title: ${page.title || "Untitled"}\n` +
            (page.blocks.map(blockTag).join("\n") || "(empty page)"),
        }),
      };
    },
  },
  create_page: {
    description: "Create a new note. The user sees the content and may have to approve it.",
    properties: {
      title: { type: "string" },
      markdown: { ...MARKDOWN, description: `${MARKDOWN.description}. Do not repeat the title as a heading.` },
      icon: { type: "string", description: "Optional single emoji" },
      parent_id: { type: "string", description: "Optional id of the page to nest this one under" },
    },
    required: ["title", "markdown"], write: true,
    prepare: async (input, ws) => {
      const title = need(input, "title").replace(/\s*\n\s*/g, " ");
      const blocks = parseMd(need(input, "markdown"));
      const icon = optional(input, "icon") ?? "";
      if (icon && !/^\p{Extended_Pictographic}/u.test(icon)) throw new Error('"icon" must be an emoji');
      const parentRef = optional(input, "parent_id");
      const parent = parentRef ? await loadPage(ws, parentRef) : null;
      return {
        title: `Create page ${nameOf({ title })}${parent ? ` in ${nameOf(parent)}` : ""}`,
        after: toMd(blocks),
        run: async () => {
          const id = await ws.createPage(parent?.id ?? null, title, icon, blocks);
          return { text: `Created page ${id}`, pageId: id };
        },
      };
    },
  },
  insert_blocks: {
    description: "Add content to a note, after a given block or at the end. Use this to add to a note without touching what is there.",
    properties: {
      page_id: PAGE_ID,
      markdown: MARKDOWN,
      after_block_id: { type: "string", description: "Insert after this block. Use \"start\" for the top of the page; omit to append at the end." },
    },
    required: ["page_id", "markdown"], write: true,
    prepare: async (input, ws) => {
      const page = await loadPage(ws, need(input, "page_id"));
      const blocks = parseMd(need(input, "markdown"));
      const after = optional(input, "after_block_id");
      const anchor = after && after !== "start" ? findById(page.blocks, after, "block") : null;
      return {
        title: `Add to ${nameOf(page)}`,
        after: toMd(blocks),
        run: async () => {
          await ws.editPage(page.id, (cur) => {
            const at = anchor ? cur.blocks.findIndex((b) => b.id === anchor.id) + 1 : after === "start" ? 0 : cur.blocks.length;
            if (anchor && at === 0) throw new Error("That block was removed in the meantime. Read the page again.");
            return { blocks: [...cur.blocks.slice(0, at), ...blocks, ...cur.blocks.slice(at)] };
          });
          return { text: `Added blocks: ${blocks.map((b) => shortId(b.id)).join(", ")}`, pageId: page.id };
        },
      };
    },
  },
  update_block: {
    description: "Replace one block with new Markdown (one or more blocks). To tick a to-do, or to change a Kanban board, send the whole block again with the change made. Inline colours and fonts in the replaced text are lost.",
    properties: { page_id: PAGE_ID, block_id: { type: "string", description: "Block id from read_page" }, markdown: MARKDOWN },
    required: ["page_id", "block_id", "markdown"], write: true,
    prepare: async (input, ws) => {
      const page = await loadPage(ws, need(input, "page_id"));
      const old = findById(page.blocks, need(input, "block_id"), "block");
      if (old.type === "secret" || old.type === "image" || old.type === "excalidraw") throw new Error(`A ${old.type} block can't be rewritten; the user has to edit it`);
      const [first, ...rest] = parseMd(need(input, "markdown"));
      const before = blockToMarkdown(old);
      const merged: Block = { ...first, id: old.id, color: old.color, bg: old.bg };
      // Weekly ticks aren't part of the Markdown form, so carry them over.
      if (old.type === "habit" && first.type === "habit") merged.meta = old.meta;
      return {
        title: `Edit ${nameOf(page)}`,
        before,
        after: toMd([merged, ...rest]),
        run: async () => {
          await ws.editPage(page.id, (cur) => {
            const at = cur.blocks.findIndex((b) => b.id === old.id);
            if (at < 0 || blockToMarkdown(cur.blocks[at]) !== before) {
              throw new Error("The user changed this block in the meantime. Read the page again.");
            }
            return { blocks: [...cur.blocks.slice(0, at), merged, ...rest, ...cur.blocks.slice(at + 1)] };
          });
          return { text: "Updated.", pageId: page.id };
        },
      };
    },
  },
  replace_blocks: {
    description: "Replace several blocks of a note with new Markdown in one step, for example to turn lines of text into a table or to rewrite a section. The new content goes where the first of them was. Inline colours and fonts in the replaced text are lost.",
    properties: {
      page_id: PAGE_ID,
      block_ids: { type: "array", items: { type: "string" }, description: "Block ids from read_page or a <selection>" },
      markdown: MARKDOWN,
    },
    required: ["page_id", "block_ids", "markdown"], write: true,
    prepare: async (input, ws) => {
      const page = await loadPage(ws, need(input, "page_id"));
      const old = blocksIn(page, input.block_ids);
      const fixed = old.find((b) => ["secret", "image", "excalidraw"].includes(b.type));
      if (fixed) throw new Error(`Block ${shortId(fixed.id)} is a ${fixed.type} block, which can't be rewritten. Leave it out.`);
      const blocks = parseMd(need(input, "markdown"));
      const seen = new Map(old.map((b) => [b.id, JSON.stringify(b)]));
      return {
        title: `Edit ${seen.size} block${seen.size > 1 ? "s" : ""} in ${nameOf(page)}`,
        before: toMd(old),
        after: toMd(blocks),
        run: async () => {
          await ws.editPage(page.id, (cur) => {
            const now = cur.blocks.filter((b) => seen.get(b.id) === JSON.stringify(b));
            if (now.length !== seen.size) throw new Error("The user changed one of these blocks in the meantime. Read the page again.");
            const at = cur.blocks.findIndex((b) => seen.has(b.id));
            const rest = (list: Block[]) => list.filter((b) => !seen.has(b.id));
            return { blocks: [...cur.blocks.slice(0, at), ...blocks, ...rest(cur.blocks.slice(at))] };
          });
          return { text: `Replaced. New blocks: ${blocks.map((b) => shortId(b.id)).join(", ")}`, pageId: page.id };
        },
      };
    },
  },
  delete_blocks: {
    description: "Delete blocks from a note.",
    properties: { page_id: PAGE_ID, block_ids: { type: "array", items: { type: "string" }, description: "Block ids from read_page" } },
    required: ["page_id", "block_ids"], write: true,
    prepare: async (input, ws) => {
      const page = await loadPage(ws, need(input, "page_id"));
      const old = blocksIn(page, input.block_ids);
      const seen = new Map(old.map((b) => [b.id, JSON.stringify(b)]));
      return {
        title: `Delete ${seen.size} block${seen.size > 1 ? "s" : ""} from ${nameOf(page)}`,
        before: toMd(old),
        run: async () => {
          await ws.editPage(page.id, (cur) => {
            if (cur.blocks.some((b) => seen.has(b.id) && seen.get(b.id) !== JSON.stringify(b))) {
              throw new Error("The user changed one of these blocks in the meantime. Read the page again.");
            }
            return { blocks: cur.blocks.filter((b) => !seen.has(b.id)) };
          });
          return { text: "Deleted.", pageId: page.id };
        },
      };
    },
  },
  rename_page: {
    description: "Change a note's title.",
    properties: { page_id: PAGE_ID, title: { type: "string" } }, required: ["page_id", "title"], write: true,
    prepare: async (input, ws) => {
      const page = await loadPage(ws, need(input, "page_id"));
      const title = need(input, "title").replace(/\s*\n\s*/g, " ");
      return {
        title: `Rename ${nameOf(page)}`,
        before: page.title || "Untitled",
        after: title,
        run: async () => {
          await ws.editPage(page.id, () => ({ title }));
          return { text: "Renamed.", pageId: page.id };
        },
      };
    },
  },
};

export const isWriteTool = (name: string) => TOOLS[name]?.write ?? false;

export function prepareCall(name: string, input: unknown, ws: Workspace): Promise<PreparedCall> {
  const tool = Object.prototype.hasOwnProperty.call(TOOLS, name) ? TOOLS[name] : undefined;
  if (!tool) return Promise.reject(new Error(`Unknown tool "${name}"`));
  if (!input || typeof input !== "object" || Array.isArray(input)) return Promise.reject(new Error("Input must be an object"));
  return tool.prepare(input as Input, ws);
}

// Sent identically on every request: changing it mid-chat would invalidate the cache and earlier thinking.
export const TOOL_PARAMS: Anthropic.Beta.BetaTool[] = Object.entries(TOOLS).map(([name, t]) => ({
  name,
  description: t.description,
  eager_input_streaming: true,
  input_schema: { type: "object", properties: t.properties, required: t.required, additionalProperties: false },
}));
