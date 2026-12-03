import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Block, BlockType, newBlock } from "./api";
import {
  EmojiDisplay,
  IconAlert,
  IconCalc,
  IconCheckSquare,
  IconChevron,
  IconEye,
  IconFlame,
  IconGrip,
  IconImage,
  IconLightbulb,
  IconPlus,
  IconSearch,
  IconSmile,
  IconTable,
  IconTimer,
  IconTrash,
  NOTION_ICONS,
  NOTION_ICON_COLORS,
} from "./Icons";

// ---------- caret helpers ----------
function nodeLengthUpTo(root: HTMLElement, targetNode: Node, targetOffset: number): number {
  const range = document.createRange();
  range.selectNodeContents(root);
  range.setEnd(targetNode, targetOffset);
  const frag = range.cloneContents();
  let len = 0;
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) {
      len += n.textContent?.length ?? 0;
    } else if (n.nodeName === "BR") {
      len += 1;
    } else {
      n.childNodes.forEach(walk);
    }
  };
  frag.childNodes.forEach(walk);
  return len;
}

function caretOffset(el: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return 0;
  const r = sel.getRangeAt(0);
  if (!el.contains(r.startContainer)) return 0;
  return nodeLengthUpTo(el, r.startContainer, r.startOffset);
}
function hasSelection(): boolean {
  const s = window.getSelection();
  return !!s && !s.isCollapsed;
}
function setCaret(el: HTMLElement, offset: number, preventScroll = false) {
  el.focus({ preventScroll });
  const sel = window.getSelection()!;
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let remaining = offset;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node.nodeType === Node.TEXT_NODE) {
      const len = node.textContent!.length;
      if (remaining <= len) {
        range.setStart(node, remaining);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
      remaining -= len;
    } else if (node.nodeName === "BR") {
      if (remaining === 0) {
        range.setStartBefore(node);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
      if (remaining <= 1) {
        range.setStartAfter(node);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
      remaining -= 1;
    }
  }
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}
const readText = (el: HTMLElement) => {
  const t = el.innerText;
  return t === "\n" ? "" : t;
};
const readHtml = (el: HTMLElement) => {
  const t = el.innerText;
  if (t === "\n" || t === "") return "";
  return el.innerHTML.replace(/<div><br><\/div>/gi, "").replace(/<br>$/i, "");
};

// ---------- uncontrolled contentEditable that syncs from props ----------
interface EditableProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "onInput"> {
  text: string;
  onText: (t: string, el: HTMLDivElement) => void;
  placeholder?: string;
  elRef?: (el: HTMLDivElement | null) => void;
  plain?: boolean;
}
function Editable({ text, onText, placeholder, elRef, className, plain, ...rest }: EditableProps) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (plain) {
      if (readText(el) !== text) el.innerText = text;
    } else {
      if (readHtml(el) !== text || (!text && el.innerHTML === "")) {
        el.innerHTML = text || "<br>";
      }
    }
  });
  return (
    <div
      {...rest}
      ref={(el) => {
        (ref as React.MutableRefObject<HTMLDivElement | null>).current = el;
        elRef?.(el);
      }}
      className={`editable ${className ?? ""} ${text ? "" : "empty"}`}
      contentEditable={plain ? "plaintext-only" : true}
      suppressContentEditableWarning
      spellCheck
      data-placeholder={placeholder}
      onInput={(e) => onText(plain ? readText(e.currentTarget) : readHtml(e.currentTarget), e.currentTarget)}
    />
  );
}

// ---------- block menu ----------
type MenuId = BlockType | "now";

const BLOCK_TYPES: { id: MenuId; group: "Basic" | "Power"; label: string; hint: string; icon: React.ReactNode }[] = [
  { id: "p", group: "Basic", label: "Text", hint: "Plain text", icon: "T" },
  { id: "h1", group: "Basic", label: "Heading 1", hint: "# ", icon: "H1" },
  { id: "h2", group: "Basic", label: "Heading 2", hint: "## ", icon: "H2" },
  { id: "h3", group: "Basic", label: "Heading 3", hint: "### ", icon: "H3" },
  { id: "bullet", group: "Basic", label: "Bulleted list", hint: "- ", icon: "•" },
  { id: "number", group: "Basic", label: "Numbered list", hint: "1. ", icon: "1." },
  { id: "todo", group: "Basic", label: "To-do list", hint: "[] ", icon: <IconCheckSquare /> },
  { id: "toggle", group: "Basic", label: "Toggle list", hint: ">> ", icon: <IconChevron open={false} /> },
  { id: "table", group: "Basic", label: "Table", hint: "/table", icon: <IconTable /> },
  { id: "image", group: "Basic", label: "Image", hint: "/image", icon: <IconImage /> },
  { id: "quote", group: "Basic", label: "Quote", hint: "> ", icon: "❝" },
  { id: "callout", group: "Basic", label: "Callout", hint: "! ", icon: <IconLightbulb /> },
  { id: "warning", group: "Basic", label: "Warning callout", hint: "!! ", icon: <IconAlert /> },
  { id: "code", group: "Basic", label: "Code", hint: "``` ", icon: "</>" },
  { id: "divider", group: "Basic", label: "Divider", hint: "---", icon: "—" },
  // Unique Notetion Power Blocks (not in Notion)
  { id: "calc", group: "Power", label: "Live Calculator", hint: "= math", icon: <IconCalc /> },
  { id: "pomodoro", group: "Power", label: "Pomodoro Timer", hint: "25m focus", icon: <IconTimer /> },
  { id: "habit", group: "Power", label: "Weekly Habit Tracker", hint: "7-day streak", icon: <IconFlame /> },
  { id: "progress", group: "Power", label: "Progress Bar", hint: "0–100%", icon: "%" },
  { id: "secret", group: "Power", label: "Secret / Blurred Text", hint: "Click to reveal", icon: <IconEye /> },
  { id: "now", group: "Power", label: "Insert Timestamp", hint: "Date & time", icon: <IconTimer /> },
];

const SHORTCUTS: [RegExp, BlockType][] = [
  [/^#\s/, "h1"], [/^##\s/, "h2"], [/^###\s/, "h3"],
  [/^[-*]\s/, "bullet"], [/^1\.\s/, "number"], [/^\[\]\s/, "todo"],
  [/^>>\s/, "toggle"], [/^>\s/, "quote"], [/^!!\s/, "warning"],
  [/^!\s/, "callout"], [/^=\s/, "calc"], [/^```\s?/, "code"],
];

const PLACEHOLDER: Partial<Record<BlockType, string>> = {
  p: "Type '/' for commands", h1: "Heading 1", h2: "Heading 2", h3: "Heading 3",
  bullet: "List", number: "List", todo: "To-do", toggle: "Toggle heading",
  quote: "Quote", code: "Code", callout: "Callout", warning: "Warning note",
  calc: "Type math e.g. (150000 * 12) + 50000", pomodoro: "Focus task name…",
  habit: "Habit name (e.g. Read 30 mins)", progress: "Goal / milestone…",
  secret: "Secret text (PIN, API key, spoiler)…",
};

const ANIMATED_EMOJIS = "😂 😍 🥰 🤩 🥳 🤯 😭 😱 🤔 🔥 ❤️ 💖 💯 🎉 🚀 ⭐️ 💡 ✅ 👏 🙏 💪 🎯 🧠 💰 ☕️ 🍀 🌈 ⚡️ 🏆 🎵 👀 💀 🫡 🫶 ✨ 🦋".split(" ");

const EMOJI_CATEGORIES: { id: string; label: string; iconD: string; emojis: string[] }[] = [
  {
    id: "animated",
    label: "Animated ✨",
    iconD: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 6v6l4 2",
    emojis: ANIMATED_EMOJIS,
  },
  {
    id: "people",
    label: "People",
    iconD: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M8 14s1.5 2 4 2 4-2 4-2 M9 9h.01 M15 9h.01",
    emojis: "😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😛 😝 😜 🤪 🤨 🧐 🤓 😎 🥸 🤩 🥳 😏 😒 😞 😔 😟 😕 🙁 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤬 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🤭 🤫 🤥 😶 😐 😑 😬 🙄 😯 😦 😧 😮 😲 🥱 😴 🤤 😪 😵 🤐 🥴 🤢 🤮 🤧 😷 🤒 🤕 🤑 🤠 😈 👿 👻 💀 👽 🤖 💩 👋 🤚 🖐️ ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 👏 🙌 🫶 🤝 🙏 💪".split(" "),
  },
  {
    id: "nature",
    label: "Nature",
    iconD: "M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12",
    emojis: "🌱 🌿 ☘️ 🍀 🎍 🎋 🍃 🍂 🍁 🍄 🌾 💐 🌷 🌹 🥀 🌺 🌸 🌼 🌻 🌞 🌝 🌛 🌜 🌚 🌕 🌙 ⭐️ 🌟 ✨ ⚡️ ☄️ 💥 🔥 🌪️ 🌈 ☀️ 🌤️ ⛅️ ☁️ 🌧️ ⛈️ ❄️ 💧 🌊 🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🦇 🐺 🐝 🐛 🦋 🐌 🐞 🐢 🐍 🦕 🐙 🐬 🐳".split(" "),
  },
  {
    id: "food",
    label: "Food & Drink",
    iconD: "M2.27 21.7s9.87-3.5 12.73-6.36a4.5 4.5 0 0 0-6.36-6.37C5.77 11.84 2.27 21.7 2.27 21.7z M15 9l6-6 M18 6l-3-3 M21 9l-3-3",
    emojis: "🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍈 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🥦 🥬 🥒 🌶️ 🌽 🥕 🧄 🧅 🥔 🥐 🥯 🍞 🥖 🥨 🧀 🥚 🍳 🥞 🧇 🥓 🥩 🍗 🍖 🌭 🍔 🍟 🍕 🫓 🥪 🥙 🧆 🌮 🌯 🥗 🥘 🍝 🍜 🍲 🍛 🍣 🍱 🥟 🍤 🍙 🍚 🍘 🍥 🥠 🍢 🍡 🍧 🍨 🍦 🥧 🧁 🍰 🎂 🍮 🍭 🍬 🍫 🍿 🍩 🍪 ☕️ 🍵 🧋 🍺 🍷 🥂 🥃".split(" "),
  },
  {
    id: "activity",
    label: "Activity",
    iconD: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 2a14.5 14.5 0 0 0 0 20 M2 12h20",
    emojis: "⚽️ 🏀 🏈 ⚾️ 🥎 🎾 🏐 🏉 🥏 🎱 🪀 🏓 🏸 🏒 🏑 🥍 🏏 🪃 🥅 ⛳️ 🪁 🏹 🎣 🤿 🥊 🥋 🎽 🛹 🛼 🛷 ⛸️ 🥌 🎿 ⛷️ 🏂 🏆 🥇 🥈 🥉 🏅 🎖️ 🏵️ 🎗️ 🎫 🎟️ 🎪 🎭 🎨 🎬 🎤 🎧 🎼 🎹 🥁 🎷 🎺 🎸 🎻 🎲 ♟️ 🎯 🎳 🎮 🕹️ 🧩".split(" "),
  },
  {
    id: "travel",
    label: "Travel & Places",
    iconD: "M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z",
    emojis: "🚗 🚕 🚙 🚌 🚎 🏎️ 🚓 🚑 🚒 🚐 🛻 🚚 🚛 🚜 🦯 🦽 🦼 🛴 🚲 🛵 🏍️ 🛺 🚨 🚔 🚍 🚘 🚖 🚡 🚠 🚟 🚃 🚋 🚞 🚝 🚄 🚅 🚈 🚂 🚆 🚇 🚊 🚉 ✈️ 🛫 🛬 🛩️ 💺 🛰️ 🚀 🛸 🚁 🛶 ⛵️ 🚤 🛥️ 🛳️ ⛴️ 🚢 ⚓️ 🚧 🚦 🗺️ 🧭 🏠 🏡 🏢 🏫 🏥 🏦 🏨 🏪 🏰 🗼 🗽 ⛲️ ⛺️ 🏖️ 🏝️ 🏜️ 🌋 ⛰️ 🏔️".split(" "),
  },
  {
    id: "objects",
    label: "Objects",
    iconD: "M9 18h6 M10 22h4 M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14",
    emojis: "📄 📝 📚 📖 📓 📔 📒 📕 📗 📘 📙 📌 📍 📎 🖇️ ✂️ 📐 📏 ✏️ 🖊️ 🖋️ 🖌️ 🖍️ 📁 📂 🗂️ 📅 📆 🗒️ 🗓️ 📊 📈 📉 📋 💡 🔦 🏮 🪔 📔 📕 💰 💵 💴 💶 💷 💳 💎 ⚖️ 🧰 🪛 🔧 🔨 ⚒️ 🛠️ ⛏️ ⚙️ 🧱 ⛓️ 🧲 🔫 💣 🧨 🪓 🔪 🗡️ ⚔️ 🛡️ 🚬 ⚰️ ⚱️ 🏺 🔮 📿 🧿 💈 ⚗️ 🔭 🔬 🕳️ 🩹 🩺 💊 💉 🩸 🧬 🦠 🧫 🧪 🌡️ 🧹 🧺 🧻 🚽 🚰 🚿 🛁 🧼 🧽 🧯 🛒 💻 🖥️ ⌨️ 🖱️ 📱 💾 💿 📷 📸 📹 📺 📻 📢 🔔 📣 🔑 🔒 🔓 🔍 🔎 ⏳ ⏰ ⌚️".split(" "),
  },
  {
    id: "symbols",
    label: "Symbols",
    iconD: "M22 11.08V12a10 10 0 1 1-5.93-9.14 M22 4 12 14.01l-3-3",
    emojis: "❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ☮️ ✝️ ☪️ 🕉️ ☸️ ✡️ 🔯 🕎 ☯️ ☦️ 🛐 ⛎ ♈️ ♉️ ♊️ ♋️ ♌️ ♍️ ♎️ ♏️ ♐️ ♑️ ♒️ ♓️ 🆔 ⚛️ 🉑 ☢️ ☣️ 📴 📳 🈶 🈚️ 🈸 🈺 🈷️ ✴️ 🆚 💮 🉐 ㊙️ 祝 🈴 🈵 🈹 🈲 🅰️ 🅱️ 🆎 🆑 🅾️ 🆘 ❌ ⭕️ 🛑 ⛔️ 📛 🚫 💯 💢 ♨️ 🚷 🚯 🚳 🚱 🔞 📵 🚭 ❗️ ❕ ❓ ❔ ‼️ ⁉️ 🔅 🔆 〽️ ⚠️ 🚸 🔱 ⚜️ 🔰 ♻️ ✅ ☑️ ✔️ ✖️ ➕ ➖ ➗ ➰ ➿ 〽️ ✳️ ❇️ ©️ ®️ ™️".split(" "),
  },
];

const LIST_TYPES: BlockType[] = ["bullet", "number", "todo"];
const NON_TEXT_TYPES: BlockType[] = ["divider", "table", "image"];

// ---------- Editor ----------
interface Props {
  initialTitle: string;
  initialIcon: string;
  initialBlocks: Block[];
  remoteRev: number;
  onSave: (title: string, icon: string, blocks: Block[]) => void;
}

export default function Editor({ initialTitle, initialIcon, initialBlocks, remoteRev, onSave }: Props) {
  const [title, setTitle] = useState(initialTitle);
  const [icon, setIcon] = useState(initialIcon);
  const [blocks, setBlocks] = useState<Block[]>(initialBlocks.length ? initialBlocks : [newBlock()]);
  const [menu, setMenu] = useState<{ id: string; index: number } | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [selMenu, setSelMenu] = useState<{
    x: number;
    y: number;
    blockId: string;
    start: number;
    end: number;
    text: string;
  } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null);
  const [blockMenu, setBlockMenu] = useState<{ id: string; x: number; y: number; colorOpen?: boolean } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [multiColorOpen, setMultiColorOpen] = useState(false);
  const [turnMenu, setTurnMenu] = useState<"sel" | "multi" | null>(null);
  const [multiBarPos, setMultiBarPos] = useState<{ x: number; y: number } | null>(null);
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;

  const refs = useRef(new Map<string, HTMLDivElement>());
  const titleRef = useRef<HTMLDivElement | null>(null);
  const blocksRef = useRef<HTMLDivElement | null>(null);
  const emojiPopRef = useRef<HTMLDivElement | null>(null);
  const blockMenuRef = useRef<HTMLDivElement | null>(null);
  const pendingFocus = useRef<{ id: string; offset: number; preventScroll?: boolean } | null>(null);
  const pendingScroll = useRef<number | null>(null);
  const desiredCaretX = useRef<number | null>(null);

  // ---- autosave + Undo/Redo (⌘Z / ⌘⇧Z) ----
  type Snap = { title: string; icon: string; blocks: Block[] };
  const first = useRef(true);
  const skipSave = useRef(false);
  const isUndoRedo = useRef(false);
  const skipHistoryOnce = useRef(false);
  const prevSnap = useRef<Snap>({ title, icon, blocks });
  const past = useRef<Snap[]>([]);
  const future = useRef<Snap[]>([]);
  const lastPushAt = useRef(0);

  const pushHistory = (snap: Snap, force = false) => {
    const now = Date.now();
    if (force || now - lastPushAt.current > 400 || past.current.length === 0) {
      past.current.push(snap);
      if (past.current.length > 100) past.current.shift();
      lastPushAt.current = now;
    }
    future.current = [];
  };

  useEffect(() => {
    const focusChangedBlock = (target: Snap, before: Snap) => {
      const changed =
        target.blocks.find((b, i) => {
          const ob = before.blocks[i];
          return !ob || ob.id !== b.id || ob.text !== b.text || ob.type !== b.type || ob.meta !== b.meta;
        }) ?? target.blocks[target.blocks.length - 1];
      if (changed && !NON_TEXT_TYPES.includes(changed.type)) {
        pendingFocus.current = { id: changed.id, offset: Infinity, preventScroll: true };
      }
    };
    const selectedPlainText = () =>
      prevSnap.current.blocks
        .filter((b) => selectedIdsRef.current.has(b.id))
        .map((b) => {
          const d = document.createElement("div");
          d.innerHTML = b.text;
          return d.innerText;
        })
        .join("\n");

    const deleteSelectedBlocks = () => {
      const ids = selectedIdsRef.current;
      const cur = prevSnap.current.blocks;
      const firstIdx = cur.findIndex((b) => ids.has(b.id));
      const remaining = cur.filter((b) => !ids.has(b.id));
      setSelectedIds(new Set());
      if (remaining.length === 0) {
        const fresh = newBlock();
        setBlocks([fresh]);
        focus(fresh.id, 0);
      } else {
        setBlocks(remaining);
        const focusTarget = remaining[Math.min(firstIdx, remaining.length - 1)];
        if (focusTarget && !NON_TEXT_TYPES.includes(focusTarget.type)) {
          focus(focusTarget.id, 0);
        }
      }
    };

    const onKey = (e: KeyboardEvent) => {
      if (selectedIdsRef.current.size > 0) {
        if (e.key === "Escape") {
          e.preventDefault();
          setSelectedIds(new Set());
          return;
        }
        if ((e.key === "Backspace" || e.key === "Delete") && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          deleteSelectedBlocks();
          return;
        }
        if ((e.metaKey || e.ctrlKey) && !e.altKey) {
          const ck = e.key.toLowerCase();
          if (ck === "c") {
            e.preventDefault();
            navigator.clipboard.writeText(selectedPlainText());
            return;
          }
          if (ck === "x") {
            e.preventDefault();
            navigator.clipboard.writeText(selectedPlainText());
            deleteSelectedBlocks();
            return;
          }
        }
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "d") {
        const blockEl = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-block-id]");
        const bid = blockEl?.dataset.blockId;
        if (bid) {
          e.preventDefault();
          duplicateBlock(bid);
        }
        return;
      }
      if (k === "a") {
        if (document.querySelector(".overlay")) return;
        const active = document.activeElement as HTMLElement | null;
        if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT")) {
          return;
        }
        if (active && active.isContentEditable) {
          const sel = window.getSelection();
          const len = readText(active).length;
          const selLen = sel ? sel.toString().length : 0;
          if (len > 0 && selLen < len) return;
          active.blur();
        }
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        setSelectedIds(new Set(prevSnap.current.blocks.map((b) => b.id)));
        return;
      }
      if (k === "z" && !e.shiftKey) {
        if (!past.current.length) return;
        e.preventDefault();
        const main = document.querySelector<HTMLElement>(".main");
        if (main) pendingScroll.current = main.scrollTop;
        const cur = prevSnap.current;
        const prev = past.current.pop()!;
        future.current.push(cur);
        isUndoRedo.current = true;
        setMenu(null);
        setTitle(prev.title);
        setIcon(prev.icon);
        setBlocks(prev.blocks);
        focusChangedBlock(prev, cur);
      } else if ((k === "z" && e.shiftKey) || k === "y") {
        if (!future.current.length) return;
        e.preventDefault();
        const main = document.querySelector<HTMLElement>(".main");
        if (main) pendingScroll.current = main.scrollTop;
        const cur = prevSnap.current;
        const next = future.current.pop()!;
        past.current.push(cur);
        isUndoRedo.current = true;
        setMenu(null);
        setTitle(next.title);
        setIcon(next.icon);
        setBlocks(next.blocks);
        focusChangedBlock(next, cur);
      }
    };
    let anchorId: string | null = null;
    let lastBlockId: string | null = null;
    let crossed = false;

    const onFocusIn = (e: FocusEvent) => {
      const blockEl = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-block-id]");
      if (blockEl?.dataset.blockId) lastBlockId = blockEl.dataset.blockId;
    };

    const blockIdAtY = (y: number): string | null => {
      const els = Array.from(document.querySelectorAll<HTMLElement>("[data-block-id]"));
      for (const el of els) {
        const rect = el.getBoundingClientRect();
        if (y >= rect.top && y <= rect.bottom) return el.dataset.blockId || null;
      }
      if (els.length) {
        const firstRect = els[0].getBoundingClientRect();
        if (y < firstRect.top) return els[0].dataset.blockId || null;
        const lastRect = els[els.length - 1].getBoundingClientRect();
        if (y > lastRect.bottom) return els[els.length - 1].dataset.blockId || null;
      }
      return null;
    };

    const selectBlockRange = (fromId: string, toId: string) => {
      const bs = prevSnap.current.blocks;
      const aIdx = bs.findIndex((b) => b.id === fromId);
      const bIdx = bs.findIndex((b) => b.id === toId);
      if (aIdx < 0 || bIdx < 0) return;
      const lo = Math.min(aIdx, bIdx);
      const hi = Math.max(aIdx, bIdx);
      (document.activeElement as HTMLElement | null)?.blur?.();
      window.getSelection()?.removeAllRanges();
      setSelMenu(null);
      setSelectedIds(new Set(bs.slice(lo, hi + 1).map((b) => b.id)));
    };

    const onPointerDown = (e: PointerEvent) => {
      desiredCaretX.current = null;
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (!target || target.closest(".handles, button, input, select, textarea, .sel-toolbar, .slash-menu, .emoji-pop, .table-block, .code-toolbar")) {
        if (selectedIdsRef.current.size > 0) setSelectedIds(new Set());
        anchorId = null;
        return;
      }
      const blockEl = target.closest<HTMLElement>("[data-block-id]");
      const clickedId = blockEl?.dataset.blockId ?? null;
      if (e.shiftKey && clickedId && lastBlockId && clickedId !== lastBlockId) {
        e.preventDefault();
        selectBlockRange(lastBlockId, clickedId);
        anchorId = lastBlockId;
        crossed = true;
        return;
      }
      if (selectedIdsRef.current.size > 0) setSelectedIds(new Set());
      if (clickedId) lastBlockId = clickedId;
      anchorId = clickedId;
      crossed = false;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!anchorId || (e.buttons & 1) === 0) return;
      const hoverId = blockIdAtY(e.clientY);
      if (!hoverId) return;
      if (hoverId !== anchorId) crossed = true;
      if (!crossed) return;
      selectBlockRange(anchorId, hoverId);
    };

    const onPointerUp = () => {
      anchorId = null;
      crossed = false;
    };

    window.addEventListener("keydown", onKey, true);
    window.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("focusin", onFocusIn, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerUp, true);
    };
  }, []);

  // ---- floating selection toolbar ----
  useEffect(() => {
    const updateSel = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) {
        setSelMenu(null);
        setTurnMenu((t) => (t === "sel" ? null : t));
        return;
      }
      const range = sel.getRangeAt(0);
      const selectedText = sel.toString();
      if (!selectedText.trim()) {
        setSelMenu(null);
        return;
      }
      const startEl = (range.startContainer.nodeType === Node.TEXT_NODE
        ? range.startContainer.parentElement
        : (range.startContainer as HTMLElement | null))?.closest<HTMLElement>(".block .editable.content");
      const endEl = (range.endContainer.nodeType === Node.TEXT_NODE
        ? range.endContainer.parentElement
        : (range.endContainer as HTMLElement | null))?.closest<HTMLElement>(".block .editable.content");
      if (!startEl || startEl !== endEl) {
        setSelMenu(null);
        return;
      }
      const blockEl = startEl.closest<HTMLElement>("[data-block-id]");
      const blockId = blockEl?.dataset.blockId;
      if (!blockId) {
        setSelMenu(null);
        return;
      }
      const start = nodeLengthUpTo(startEl, range.startContainer, range.startOffset);
      const end = nodeLengthUpTo(startEl, range.endContainer, range.endOffset);
      if (start === end) {
        setSelMenu(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) {
        setSelMenu(null);
        return;
      }
      const x = Math.min(window.innerWidth - 190, Math.max(190, rect.left + rect.width / 2));
      const y = Math.max(12, rect.top - 48);
      setSelMenu({ x, y, blockId, start: Math.min(start, end), end: Math.max(start, end), text: selectedText });
    };
    document.addEventListener("selectionchange", updateSel);
    window.addEventListener("scroll", updateSel, true);
    return () => {
      document.removeEventListener("selectionchange", updateSel);
      window.removeEventListener("scroll", updateSel, true);
    };
  }, []);

  // ---- close emoji & block action popovers on outside click ----
  useEffect(() => {
    if (!emojiOpen && !blockMenu) return;
    const onDown = (e: MouseEvent) => {
      if (emojiOpen && emojiPopRef.current && !emojiPopRef.current.contains(e.target as Node)) {
        setEmojiOpen(false);
      }
      if (blockMenu && blockMenuRef.current && !blockMenuRef.current.contains(e.target as Node)) {
        setBlockMenu(null);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [emojiOpen, blockMenu]);

  useEffect(() => {
    if (remoteRev === 0) return;
    skipSave.current = true;
    const nextBlocks = initialBlocks.length ? initialBlocks : [newBlock()];
    prevSnap.current = { title: initialTitle, icon: initialIcon, blocks: nextBlocks };
    setTitle(initialTitle);
    setIcon(initialIcon);
    setBlocks(nextBlocks);
  }, [remoteRev]);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      prevSnap.current = { title, icon, blocks };
      return;
    }
    if (skipSave.current) {
      skipSave.current = false;
      prevSnap.current = { title, icon, blocks };
      return;
    }
    if (isUndoRedo.current) {
      isUndoRedo.current = false;
      prevSnap.current = { title, icon, blocks };
      onSave(title, icon, blocks);
      return;
    }
    if (skipHistoryOnce.current) {
      skipHistoryOnce.current = false;
    } else {
      const prev = prevSnap.current;
      const structural =
        prev.blocks.length !== blocks.length ||
        prev.blocks.some((pb, idx) => pb.id !== blocks[idx]?.id || pb.type !== blocks[idx]?.type);
      pushHistory(prev, structural);
    }
    prevSnap.current = { title, icon, blocks };
    onSave(title, icon, blocks);
  }, [title, icon, blocks]);

  useLayoutEffect(() => {
    const f = pendingFocus.current;
    if (f) {
      pendingFocus.current = null;
      const el = refs.current.get(f.id);
      if (el) setCaret(el, f.offset, f.preventScroll);
    }
    if (pendingScroll.current !== null) {
      const main = document.querySelector<HTMLElement>(".main");
      if (main) main.scrollTop = pendingScroll.current;
      pendingScroll.current = null;
    }
  });

  useEffect(() => {
    if (selectedIds.size === 0) {
      setMultiBarPos(null);
      setMultiColorOpen(false);
      setTurnMenu((t) => (t === "multi" ? null : t));
      return;
    }
    const updatePos = () => {
      const firstId = blocks.find((b) => selectedIds.has(b.id))?.id;
      const el = firstId ? document.querySelector<HTMLElement>(`[data-block-id="${firstId}"]`) : null;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const x = Math.min(window.innerWidth - 220, Math.max(220, rect.left + rect.width / 2));
      const y = Math.max(12, rect.top - 48);
      setMultiBarPos({ x, y });
    };
    updatePos();
    window.addEventListener("scroll", updatePos, true);
    return () => window.removeEventListener("scroll", updatePos, true);
  }, [selectedIds, blocks]);

  const focus = (id: string, offset = Infinity) => (pendingFocus.current = { id, offset });

  const update = (id: string, patch: Partial<Block>) =>
    setBlocks((bs) => bs.map((b) => (b.id === id ? { ...b, ...patch } : b)));

  const insertAfter = (index: number, block: Block) => {
    setBlocks((bs) => [...bs.slice(0, index + 1), block, ...bs.slice(index + 1)]);
    focus(block.id, 0);
  };

  const setType = (b: Block, index: number, type: MenuId, text = "") => {
    pushHistory(
      {
        title,
        icon,
        blocks: blocks.map((x) => (x.id === b.id && x.text.startsWith("/") ? { ...x, text: "" } : x)),
      },
      true,
    );
    skipHistoryOnce.current = true;
    if (type === "now") {
      const stamp = new Date().toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
      update(b.id, { type: "p", text: stamp });
      focus(b.id, stamp.length);
      return;
    }
    if (type === "divider") {
      const next = newBlock();
      setBlocks((bs) => {
        const copy = [...bs];
        copy.splice(index, 1, { ...b, type: "divider", text: "" }, next);
        return copy;
      });
      focus(next.id, 0);
    } else if (type === "table") {
      const defaultTable = JSON.stringify([
        ["Column 1", "Column 2", "Column 3"],
        ["", "", ""],
        ["", "", ""],
      ]);
      if (index < blocks.length - 1) {
        update(b.id, { type: "table", text: "", meta: defaultTable });
      } else {
        const next = newBlock();
        setBlocks((bs) => {
          const copy = [...bs];
          copy.splice(index, 1, { ...b, type: "table", text: "", meta: defaultTable }, next);
          return copy;
        });
      }
    } else {
      const defaultMeta =
        type === "habit"
          ? JSON.stringify([false, false, false, false, false, false, false])
          : type === "progress"
            ? "50"
            : type === "toggle"
              ? ""
              : type === "code"
                ? JSON.stringify({ lang: "javascript", theme: "dark" })
                : undefined;
      update(b.id, {
        type,
        text,
        checked: type === "todo" ? false : type === "toggle" ? true : undefined,
        meta: defaultMeta,
      });
      focus(b.id, 0);
    }
  };

  // ---- slash menu ----
  const menuBlock = menu ? blocks.find((b) => b.id === menu.id) : undefined;
  const menuItems = useMemo(() => {
    if (!menuBlock) return [];
    const q = menuBlock.text.slice(1).toLowerCase();
    return BLOCK_TYPES.filter(
      (t) => t.label.toLowerCase().includes(q) || t.id.includes(q) || t.group.toLowerCase().includes(q),
    );
  }, [menuBlock?.text]);
  useEffect(() => {
    if (menu && (!menuBlock || !menuBlock.text.startsWith("/"))) setMenu(null);
    else if (menu && menu.index >= menuItems.length && menuItems.length > 0) {
      setMenu({ ...menu, index: 0 });
    }
  }, [menuBlock?.text, menuItems.length]);

  const pickMenu = (id: MenuId) => {
    if (!menuBlock) return;
    setType(menuBlock, blocks.indexOf(menuBlock), id);
    setMenu(null);
  };

  // ---- input handling ----
  const onText = (b: Block, index: number, text: string, el?: HTMLDivElement) => {
    const plainText = el ? readText(el) : text;
    if (b.type !== "code") {
      if (plainText === "---") return setType(b, index, "divider");
      for (const [re, type] of SHORTCUTS) {
        if (re.test(plainText) && b.type !== type && (b.type === "p" || type !== "p")) {
          return setType(b, index, type, plainText.replace(re, ""));
        }
      }
    }
    update(b.id, { text });
    if (plainText.startsWith("/") && !menu) setMenu({ id: b.id, index: 0 });
  };

  const applyFormat = (cmd: "bold" | "italic" | "underline" | "strikeThrough" | "code") => {
    if (!selMenu) return;
    const el = refs.current.get(selMenu.blockId);
    if (!el) return;
    if (cmd === "code") {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const range = sel.getRangeAt(0);
        const existingCode = (
          range.commonAncestorContainer.nodeType === Node.TEXT_NODE
            ? range.commonAncestorContainer.parentElement
            : (range.commonAncestorContainer as HTMLElement)
        )?.closest("code");
        if (existingCode && el.contains(existingCode)) {
          const parent = existingCode.parentNode!;
          while (existingCode.firstChild) parent.insertBefore(existingCode.firstChild, existingCode);
          parent.removeChild(existingCode);
        } else {
          const codeEl = document.createElement("code");
          codeEl.appendChild(range.extractContents());
          range.insertNode(codeEl);
          const newRange = document.createRange();
          newRange.selectNodeContents(codeEl);
          sel.removeAllRanges();
          sel.addRange(newRange);
        }
      }
    } else {
      document.execCommand(cmd, false);
    }
    update(selMenu.blockId, { text: readHtml(el) });
  };

  const onPaste = (e: React.ClipboardEvent<HTMLDivElement>, b: Block) => {
    if (b.type === "code") return;
    const imgItem = Array.from(e.clipboardData.items || []).find((it) => it.type.startsWith("image/"));
    if (imgItem) {
      const file = imgItem.getAsFile();
      if (file) {
        e.preventDefault();
        readImageAsDataUrl(file, (src) => {
          const meta = JSON.stringify({ src });
          if (!readText(e.currentTarget)) {
            update(b.id, { type: "image", text: "", meta });
          } else {
            const idx = blocks.findIndex((x) => x.id === b.id);
            if (idx >= 0) insertAfter(idx, { ...newBlock("image"), meta });
          }
        });
        return;
      }
    }
    const plain = e.clipboardData.getData("text/plain");
    if (!plain) return;
    const lines = plain
      .replace(/\r\n?/g, "\n")
      .split(/\n+/)
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    e.preventDefault();
    if (lines.length <= 1) {
      document.execCommand("insertText", false, plain.replace(/\r\n?/g, " "));
      return;
    }
    const el = e.currentTarget;
    const text = readText(el);
    const at = caretOffset(el);
    const before = text.slice(0, at);
    const after = text.slice(at);
    const extraBlocks = lines.slice(1).map((line, idx) =>
      newBlock("p", idx === lines.length - 2 ? line + after : line),
    );
    const lastBlock = extraBlocks[extraBlocks.length - 1];
    const lastOffset = lines[lines.length - 1].length;
    setBlocks((bs) => {
      const idx = bs.findIndex((x) => x.id === b.id);
      if (idx < 0) return bs;
      const head = { ...bs[idx], text: before + lines[0] };
      return [...bs.slice(0, idx), head, ...extraBlocks, ...bs.slice(idx + 1)];
    });
    focus(lastBlock.id, lastOffset);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, b: Block, index: number) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget;

    if (menu && menu.id === b.id && menuItems.length) {
      if (e.key === "ArrowDown") { e.preventDefault(); return setMenu({ ...menu, index: (menu.index + 1) % menuItems.length }); }
      if (e.key === "ArrowUp") { e.preventDefault(); return setMenu({ ...menu, index: (menu.index - 1 + menuItems.length) % menuItems.length }); }
      if (e.key === "Enter") { e.preventDefault(); return pickMenu(menuItems[menu.index].id); }
      if (e.key === "Escape") { e.preventDefault(); return setMenu(null); }
    }

    if (e.key === "Tab" && b.type !== "code") {
      e.preventDefault();
      const cur = b.indent ?? 0;
      const nextIndent = e.shiftKey ? Math.max(0, cur - 1) : Math.min(8, cur + 1);
      if (nextIndent !== cur) {
        update(b.id, { indent: nextIndent || undefined });
      }
      return;
    }

    if (e.key === "Enter" && !e.shiftKey && !(b.type === "code" && !(e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      const plainText = readText(el);
      if (LIST_TYPES.includes(b.type) && plainText === "") {
        if ((b.indent ?? 0) > 0) {
          const nextIndent = (b.indent ?? 0) - 1;
          return update(b.id, { indent: nextIndent || undefined });
        }
        return setType(b, index, "p");
      }
      const nextType: BlockType = LIST_TYPES.includes(b.type) ? b.type : "p";
      let headText: string;
      let tailText: string;
      if (b.type === "code") {
        const at = caretOffset(el);
        headText = plainText.slice(0, at);
        tailText = "";
      } else {
        const sel = window.getSelection();
        if (sel && sel.rangeCount) {
          const r = sel.getRangeAt(0);
          const beforeRange = document.createRange();
          beforeRange.selectNodeContents(el);
          beforeRange.setEnd(r.startContainer, r.startOffset);
          const afterRange = document.createRange();
          afterRange.selectNodeContents(el);
          afterRange.setStart(r.startContainer, r.startOffset);
          const d1 = document.createElement("div");
          d1.appendChild(beforeRange.cloneContents());
          const d2 = document.createElement("div");
          d2.appendChild(afterRange.cloneContents());
          headText = d1.innerHTML;
          tailText = d2.innerHTML;
        } else {
          headText = readHtml(el);
          tailText = "";
        }
      }
      const nb = newBlock(nextType, tailText);
      if (nextType === "todo") nb.checked = false;
      if (LIST_TYPES.includes(nextType) && b.indent) nb.indent = b.indent;
      setBlocks((bs) => {
        const idx = bs.findIndex((x) => x.id === b.id);
        if (idx < 0) return bs;
        const head = { ...bs[idx], text: headText };
        return [...bs.slice(0, idx), head, nb, ...bs.slice(idx + 1)];
      });
      focus(nb.id, 0);
      return;
    }

    if (e.key === "Backspace" && !hasSelection() && caretOffset(el) === 0) {
      if ((b.indent ?? 0) > 0) {
        e.preventDefault();
        const nextIndent = (b.indent ?? 0) - 1;
        return update(b.id, { indent: nextIndent || undefined });
      }
      if (b.type !== "p") { e.preventDefault(); return update(b.id, { type: "p", meta: undefined, checked: undefined }); }
      if (index === 0) return;
      e.preventDefault();
      const prev = blocks[index - 1];
      if (NON_TEXT_TYPES.includes(prev.type)) {
        setBlocks((bs) => bs.filter((x) => x.id !== prev.id));
        return focus(b.id, 0);
      }
      const prevEl = refs.current.get(prev.id);
      const prevLen = prevEl ? readText(prevEl).length : prev.text.length;
      const curHtml = readHtml(el);
      setBlocks((bs) =>
        bs.filter((x) => x.id !== b.id).map((x) => (x.id === prev.id ? { ...x, text: x.text + curHtml } : x)),
      );
      return focus(prev.id, prevLen);
    }

    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") desiredCaretX.current = null;

    const editableNeighbor = (dir: -1 | 1) => {
      for (let i = index + dir; i >= 0 && i < blocks.length; i += dir) {
        const cand = blocks[i];
        if (!NON_TEXT_TYPES.includes(cand.type) && refs.current.get(cand.id)) return cand;
      }
    };

    const caretRect = (target: HTMLElement) => {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const r = sel.getRangeAt(0).cloneRange();
        r.collapse(true);
        const rects = r.getClientRects();
        if (rects.length && rects[0].height > 0) return rects[0];
      }
      return target.getBoundingClientRect();
    };

    const onBoundaryLine = (target: HTMLElement, dir: -1 | 1) => {
      if (readText(target) === "") return true;
      const cr = caretRect(target);
      const er = target.getBoundingClientRect();
      const cs = getComputedStyle(target);
      const pt = parseFloat(cs.paddingTop) || 0;
      const pb = parseFloat(cs.paddingBottom) || 0;
      return dir === -1 ? cr.top - (er.top + pt) < 10 : er.bottom - pb - cr.bottom < 10;
    };

    const focusAtVisualX = (target: HTMLElement, xCoord: number, dir: -1 | 1) => {
      target.focus();
      if (readText(target) === "") {
        setCaret(target, 0);
        return;
      }
      const rect = target.getBoundingClientRect();
      const cs = getComputedStyle(target);
      const pt = parseFloat(cs.paddingTop) || 0;
      const pb = parseFloat(cs.paddingBottom) || 0;
      const x = Math.min(rect.right - 2, Math.max(rect.left + 2, xCoord));
      const y = dir === -1 ? rect.bottom - pb - 8 : rect.top + pt + 8;
      const r = document.caretRangeFromPoint?.(x, y);
      if (r && target.contains(r.startContainer)) {
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(r);
          return;
        }
      }
      setCaret(target, dir === -1 ? Infinity : 0);
    };

    if (e.key === "ArrowUp" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (onBoundaryLine(el, -1)) {
        const cr = caretRect(el);
        const x = desiredCaretX.current ?? cr.left;
        desiredCaretX.current = x;
        const p = editableNeighbor(-1);
        e.preventDefault();
        if (p) focusAtVisualX(refs.current.get(p.id)!, x, -1);
        else if (titleRef.current) focusAtVisualX(titleRef.current, x, -1);
      }
    }
    if (e.key === "ArrowDown" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (onBoundaryLine(el, 1)) {
        const cr = caretRect(el);
        const x = desiredCaretX.current ?? cr.left;
        desiredCaretX.current = x;
        const n = editableNeighbor(1);
        if (n) {
          e.preventDefault();
          focusAtVisualX(refs.current.get(n.id)!, x, 1);
        }
      }
    }
  };

  const duplicateBlock = (id: string) => {
    setBlocks((bs) => {
      const idx = bs.findIndex((b) => b.id === id);
      if (idx < 0) return bs;
      const copy: Block = { ...bs[idx], id: crypto.randomUUID() };
      return [...bs.slice(0, idx + 1), copy, ...bs.slice(idx + 1)];
    });
    setBlockMenu(null);
  };

  const deleteBlock = (id: string) => {
    setBlocks((bs) => (bs.length > 1 ? bs.filter((b) => b.id !== id) : [newBlock()]));
    setBlockMenu(null);
  };

  const fitTableToWidth = (id: string) => {
    const b = blocks.find((x) => x.id === id);
    if (!b || b.type !== "table") return;
    const data = parseTableData(b.meta);
    const cols = data.rows[0]?.length || 1;
    const avail = Math.max(240, (blocksRef.current?.clientWidth || 632) - 32);
    const colW = Math.max(80, Math.floor(avail / cols));
    update(id, { meta: JSON.stringify({ ...data, widths: Array(cols).fill(colW) }) });
    setBlockMenu(null);
  };

  // ---- pointer-based drag & drop reorder (click opens block menu) ----
  const startDrag = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const handleRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    let currentTarget: { id: string; after: boolean } | null = null;

    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 4) {
        moved = true;
        setDragId(id);
        setBlockMenu(null);
      }
      if (!moved) return;
      const els = Array.from(document.querySelectorAll<HTMLElement>("[data-block-id]"));
      let best: { id: string; after: boolean; dist: number } | null = null;
      for (const el of els) {
        const bid = el.dataset.blockId!;
        const rect = el.getBoundingClientRect();
        const mid = rect.top + rect.height / 2;
        const dist = Math.abs(ev.clientY - mid);
        if (!best || dist < best.dist) {
          best = { id: bid, after: ev.clientY > mid, dist };
        }
      }
      currentTarget = best && best.id !== id ? { id: best.id, after: best.after } : null;
      setDropTarget(currentTarget);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (!moved) {
        const x = Math.min(window.innerWidth - 230, Math.max(12, handleRect.right + 6));
        const y = Math.min(window.innerHeight - 280, Math.max(12, handleRect.top));
        setBlockMenu((prev) => (prev?.id === id ? null : { id, x, y }));
        return;
      }
      if (currentTarget && currentTarget.id !== id) {
        const target = currentTarget;
        setBlocks((bs) => {
          const from = bs.findIndex((b) => b.id === id);
          if (from < 0) return bs;
          const copy = [...bs];
          const [movedBlock] = copy.splice(from, 1);
          let to = copy.findIndex((b) => b.id === target.id);
          if (to < 0) return bs;
          if (target.after) to += 1;
          copy.splice(to, 0, movedBlock);
          return copy;
        });
      }
      setDragId(null);
      setDropTarget(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const numCounts: Record<number, number> = {};
  const BULLET_MARKERS = ["•", "◦", "▪"];
  return (
    <div className="editor">
      <div className="page-header">
        <div className="icon-wrap" ref={emojiPopRef}>
          {icon ? (
            <button className="page-icon" onClick={() => setEmojiOpen((o) => !o)}>
              <EmojiDisplay icon={icon} size={64} />
            </button>
          ) : (
            <button className="ghost add-icon icon-btn" onClick={() => setEmojiOpen((o) => !o)}><IconSmile /> Add icon</button>
          )}
          {emojiOpen && (
            <NotionIconPicker
              icon={icon}
              onSelect={(val) => {
                setIcon(val);
                setEmojiOpen(false);
              }}
            />
          )}
        </div>
        <Editable
          className="title"
          plain
          text={title}
          placeholder="Untitled"
          elRef={(el) => (titleRef.current = el)}
          onText={(t) => setTitle(t.replace(/\n/g, ""))}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === "ArrowDown") {
              e.preventDefault();
              const firstEditable = blocks.find((b) => !NON_TEXT_TYPES.includes(b.type));
              if (firstEditable && e.key === "ArrowDown") return setCaret(refs.current.get(firstEditable.id)!, 0);
              const nb = newBlock();
              setBlocks((bs) => [nb, ...bs]);
              focus(nb.id, 0);
            }
          }}
        />
      </div>

      <div className={`blocks ${selectedIds.size > 0 ? "multi-selecting" : ""}`} ref={blocksRef}>
        {blocks.map((b, i) => {
          const lvl = b.indent ?? 0;
          if (b.type === "number") {
            numCounts[lvl] = (numCounts[lvl] || 0) + 1;
            for (const k of Object.keys(numCounts)) {
              if (Number(k) > lvl) numCounts[Number(k)] = 0;
            }
          } else if (!LIST_TYPES.includes(b.type) || lvl === 0) {
            for (const k of Object.keys(numCounts)) {
              if (Number(k) >= lvl) numCounts[Number(k)] = 0;
            }
          }
          const num = numCounts[lvl] || 1;
          return (
            <div
              key={b.id}
              data-block-id={b.id}
              style={{
                marginLeft: lvl ? lvl * 24 : undefined,
                color: b.color || undefined,
                backgroundColor: b.bg || undefined,
                borderRadius: b.bg ? 6 : undefined,
                paddingLeft: b.bg ? 8 : undefined,
                paddingRight: b.bg ? 8 : undefined,
              }}
              className={`block block-${b.type} ${dragId === b.id ? "dragging" : ""} ${
                selectedIds.has(b.id) ? "selected" : ""
              } ${dropTarget?.id === b.id ? (dropTarget.after ? "drop-after" : "drop-before") : ""}`}
            >
              <div className="handles">
                <button className="ghost icon-btn" title="Add block below" onClick={() => insertAfter(i, newBlock())}><IconPlus /></button>
                <span
                  className="drag"
                  title="Click for menu • Drag to move"
                  onPointerDown={(e) => startDrag(e, b.id)}
                ><IconGrip /></span>
              </div>

              {b.type === "divider" ? (
                <hr />
              ) : b.type === "table" ? (
                <TableBlock block={b} onChange={(meta) => update(b.id, { meta })} />
              ) : b.type === "image" ? (
                <ImageBlock block={b} onChange={(meta) => update(b.id, { meta })} />
              ) : b.type === "code" ? (
                <CodeBlock
                  block={b}
                  elRef={(el) => (el ? refs.current.set(b.id, el) : refs.current.delete(b.id))}
                  onText={(t, el) => onText(b, i, t, el)}
                  onKeyDown={(e) => onKeyDown(e, b, i)}
                  onMeta={(meta) => update(b.id, { meta })}
                />
              ) : b.type === "toggle" ? (
                <div className="toggle-wrap">
                  <div className="toggle-head">
                    <button
                      className="ghost caret"
                      onClick={() => update(b.id, { checked: !b.checked })}
                    >
                      <IconChevron open={!!b.checked} />
                    </button>
                    <Editable
                      className="content"
                      text={b.text}
                      placeholder={PLACEHOLDER.toggle}
                      elRef={(el) => (el ? refs.current.set(b.id, el) : refs.current.delete(b.id))}
                      onText={(t, el) => onText(b, i, t, el)}
                      onKeyDown={(e) => onKeyDown(e, b, i)}
                    />
                  </div>
                  {b.checked && (
                    <textarea
                      className="toggle-body"
                      placeholder="Toggle details…"
                      value={b.meta ?? ""}
                      onChange={(e) => update(b.id, { meta: e.target.value })}
                      rows={Math.max(2, (b.meta ?? "").split("\n").length)}
                    />
                  )}
                </div>
              ) : b.type === "calc" ? (
                <div className="power-row calc-row">
                  <span className="marker"><IconCalc /></span>
                  <Editable
                    className="content"
                    text={b.text}
                    placeholder={PLACEHOLDER.calc}
                    elRef={(el) => (el ? refs.current.set(b.id, el) : refs.current.delete(b.id))}
                    onText={(t, el) => onText(b, i, t, el)}
                    onKeyDown={(e) => onKeyDown(e, b, i)}
                  />
                  <span
                    className="calc-result"
                    title="Click to copy result"
                    onClick={() => {
                      const r = evalMath(b.text);
                      if (r !== null) navigator.clipboard.writeText(String(r));
                    }}
                  >
                    {formatMathResult(b.text)}
                  </span>
                </div>
              ) : b.type === "pomodoro" ? (
                <PomodoroBlock
                  block={b}
                  elRef={(el) => (el ? refs.current.set(b.id, el) : refs.current.delete(b.id))}
                  onText={(t, el) => onText(b, i, t, el)}
                  onKeyDown={(e) => onKeyDown(e, b, i)}
                />
              ) : b.type === "habit" ? (
                <HabitBlock
                  block={b}
                  elRef={(el) => (el ? refs.current.set(b.id, el) : refs.current.delete(b.id))}
                  onText={(t, el) => onText(b, i, t, el)}
                  onKeyDown={(e) => onKeyDown(e, b, i)}
                  onMeta={(meta) => update(b.id, { meta })}
                />
              ) : b.type === "progress" ? (
                <div className="power-row progress-row">
                  <Editable
                    className="content"
                    text={b.text}
                    placeholder={PLACEHOLDER.progress}
                    elRef={(el) => (el ? refs.current.set(b.id, el) : refs.current.delete(b.id))}
                    onText={(t, el) => onText(b, i, t, el)}
                    onKeyDown={(e) => onKeyDown(e, b, i)}
                  />
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Number(b.meta ?? 50)}
                    onChange={(e) => update(b.id, { meta: e.target.value })}
                  />
                  <span className="progress-val">{b.meta ?? 50}%</span>
                </div>
              ) : b.type === "secret" ? (
                <div className="power-row secret-row">
                  <Editable
                    className={`content ${b.checked ? "" : "blurred"}`}
                    text={b.text}
                    placeholder={PLACEHOLDER.secret}
                    elRef={(el) => (el ? refs.current.set(b.id, el) : refs.current.delete(b.id))}
                    onText={(t, el) => onText(b, i, t, el)}
                    onKeyDown={(e) => onKeyDown(e, b, i)}
                  />
                  <button
                    className="ghost icon-btn"
                    title={b.checked ? "Hide secret" : "Reveal secret"}
                    onClick={() => update(b.id, { checked: !b.checked })}
                  >
                    <IconEye off={!!b.checked} />
                  </button>
                </div>
              ) : (
                <>
                  {b.type === "bullet" && <span className="marker">{BULLET_MARKERS[lvl % 3]}</span>}
                  {b.type === "number" && <span className="marker">{num}.</span>}
                  {b.type === "todo" && (
                    <input
                      type="checkbox"
                      className="marker"
                      checked={!!b.checked}
                      onChange={(e) => update(b.id, { checked: e.target.checked })}
                    />
                  )}
                  {b.type === "callout" && <span className="marker"><IconLightbulb /></span>}
                  {b.type === "warning" && <span className="marker"><IconAlert /></span>}
                  <Editable
                    className={`content ${b.type === "todo" && b.checked ? "done" : ""}`}
                    text={b.text}
                    placeholder={PLACEHOLDER[b.type]}
                    elRef={(el) => (el ? refs.current.set(b.id, el) : refs.current.delete(b.id))}
                    onText={(t, el) => onText(b, i, t, el)}
                    onKeyDown={(e) => onKeyDown(e, b, i)}
                    onPaste={(e) => onPaste(e, b)}
                  />
                </>
              )}

              {menu?.id === b.id && menuItems.length > 0 && (
                <div className="slash-menu">
                  {menuItems.map((t, mi) => {
                    const prevGroup = mi > 0 ? menuItems[mi - 1].group : null;
                    return (
                      <div key={t.id}>
                        {t.group !== prevGroup && (
                          <div className="menu-title">
                            {t.group === "Basic" ? "Notion blocks" : "Notetion power blocks ✨"}
                          </div>
                        )}
                        <div
                          ref={(el) => {
                            if (el && mi === menu.index) {
                              el.scrollIntoView({ block: "nearest" });
                            }
                          }}
                          className={`menu-item ${mi === menu.index ? "active" : ""}`}
                          onMouseEnter={() => setMenu({ ...menu, index: mi })}
                          onMouseDown={(e) => { e.preventDefault(); pickMenu(t.id); }}
                        >
                          <span className="menu-icon">{t.icon}</span>
                          <span>{t.label}</span>
                          <span className="menu-hint">{t.hint}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
        <div
          className="click-below"
          onClick={() => {
            const last = blocks[blocks.length - 1];
            if (last && last.type === "p" && !last.text) return setCaret(refs.current.get(last.id)!, 0);
            insertAfter(blocks.length - 1, newBlock());
          }}
        />
      </div>

      {selMenu && (() => {
        const curBlock = blocks.find((x) => x.id === selMenu.blockId);
        const curLabel = BLOCK_TYPES.find((t) => t.id === curBlock?.type)?.label ?? "Text";
        return (
          <div
            className="sel-toolbar"
            style={{ left: selMenu.x, top: selMenu.y }}
            onMouseDown={(e) => e.preventDefault()}
          >
            <button
              className={`turn-btn ${turnMenu === "sel" ? "active" : ""}`}
              title="Turn into"
              onClick={() => setTurnMenu((t) => (t === "sel" ? null : "sel"))}
            >
              <span>{curLabel}</span>
              <span className="turn-caret">▾</span>
            </button>
            <span className="sel-sep" />
            <button title="Bold (⌘B)" onClick={() => applyFormat("bold")}><b>B</b></button>
            <button title="Italic (⌘I)" onClick={() => applyFormat("italic")}><i>I</i></button>
            <button title="Underline (⌘U)" onClick={() => applyFormat("underline")}><u>U</u></button>
            <button title="Strikethrough" onClick={() => applyFormat("strikeThrough")}><s>S</s></button>
            <button title="Inline code" onClick={() => applyFormat("code")}>&lt;/&gt;</button>
            <span className="sel-sep" />
            <button
              title="Copy selected text"
              onClick={() => {
                navigator.clipboard.writeText(selMenu.text);
                setSelMenu(null);
                setTurnMenu(null);
              }}
            >
              Copy
            </button>
            {turnMenu === "sel" && curBlock && (
              <div className="slash-menu turn-dropdown">
                {BLOCK_TYPES.map((t, mi) => {
                  const prevGroup = mi > 0 ? BLOCK_TYPES[mi - 1].group : null;
                  return (
                    <div key={t.id}>
                      {t.group !== prevGroup && (
                        <div className="menu-title">
                          {t.group === "Basic" ? "Notion blocks" : "Notetion power blocks ✨"}
                        </div>
                      )}
                      <div
                        className={`menu-item ${curBlock.type === t.id ? "active" : ""}`}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setType(curBlock, blocks.indexOf(curBlock), t.id, curBlock.text);
                          setTurnMenu(null);
                          setSelMenu(null);
                        }}
                      >
                        <span className="menu-icon">{t.icon}</span>
                        <span>{t.label}</span>
                        <span className="menu-hint">{t.hint}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {selectedIds.size > 0 && multiBarPos && (
        <div
          className="sel-toolbar multi-toolbar"
          style={{ left: multiBarPos.x, top: multiBarPos.y }}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <button
            className={`turn-btn ${turnMenu === "multi" ? "active" : ""}`}
            title="Turn selected blocks into…"
            onClick={() => {
              setMultiColorOpen(false);
              setTurnMenu((t) => (t === "multi" ? null : "multi"));
            }}
          >
            <span>Turn into</span>
            <span className="turn-caret">▾</span>
          </button>
          <span className="sel-sep" />
          <button
            title="Outdent (⇧Tab)"
            onClick={() =>
              setBlocks((bs) =>
                bs.map((x) =>
                  selectedIds.has(x.id)
                    ? { ...x, indent: Math.max(0, (x.indent ?? 0) - 1) || undefined }
                    : x,
                ),
              )
            }
          >
            ⇤
          </button>
          <button
            title="Indent (Tab)"
            onClick={() =>
              setBlocks((bs) =>
                bs.map((x) =>
                  selectedIds.has(x.id) ? { ...x, indent: Math.min(8, (x.indent ?? 0) + 1) } : x,
                ),
              )
            }
          >
            ⇥
          </button>
          <button
            title="Color"
            onClick={() => {
              setTurnMenu(null);
              setMultiColorOpen((o) => !o);
            }}
          >
            ◐
          </button>
          <span className="sel-sep" />
          <button
            title="Duplicate selected blocks"
            onClick={() => {
              setBlocks((bs) => {
                const out: Block[] = [];
                const copies: Block[] = [];
                let lastIdx = -1;
                bs.forEach((x) => {
                  out.push(x);
                  if (selectedIds.has(x.id)) {
                    copies.push({ ...x, id: crypto.randomUUID() });
                    lastIdx = out.length - 1;
                  }
                });
                if (lastIdx >= 0) out.splice(lastIdx + 1, 0, ...copies);
                return out;
              });
              setSelectedIds(new Set());
              setTurnMenu(null);
            }}
          >
            Duplicate
          </button>
          <button
            title="Copy selected blocks"
            onClick={() => {
              const txt = blocks
                .filter((b) => selectedIds.has(b.id))
                .map((b) => {
                  const d = document.createElement("div");
                  d.innerHTML = b.text;
                  return d.innerText;
                })
                .join("\n");
              navigator.clipboard.writeText(txt);
              setSelectedIds(new Set());
              setTurnMenu(null);
            }}
          >
            Copy
          </button>
          <button
            className="danger"
            title="Delete selected blocks"
            onClick={() => {
              const remaining = blocks.filter((b) => !selectedIds.has(b.id));
              setSelectedIds(new Set());
              setTurnMenu(null);
              if (remaining.length === 0) {
                const fresh = newBlock();
                setBlocks([fresh]);
                focus(fresh.id, 0);
              } else {
                setBlocks(remaining);
              }
            }}
          >
            Delete
          </button>
          {turnMenu === "multi" && (
            <div className="slash-menu turn-dropdown">
              {BLOCK_TYPES.filter((t) => t.id !== "now").map((t, mi, arr) => {
                const prevGroup = mi > 0 ? arr[mi - 1].group : null;
                return (
                  <div key={t.id}>
                    {t.group !== prevGroup && (
                      <div className="menu-title">
                        {t.group === "Basic" ? "Notion blocks" : "Notetion power blocks ✨"}
                      </div>
                    )}
                    <div
                      className="menu-item"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        const targetType = t.id as BlockType;
                        setBlocks((bs) =>
                          bs.map((x) =>
                            selectedIds.has(x.id) && !NON_TEXT_TYPES.includes(x.type)
                              ? {
                                  ...x,
                                  type: targetType,
                                  checked: targetType === "todo" ? false : targetType === "toggle" ? true : undefined,
                                  meta:
                                    targetType === "habit"
                                      ? JSON.stringify([false, false, false, false, false, false, false])
                                      : targetType === "progress"
                                        ? "50"
                                        : targetType === "code"
                                          ? JSON.stringify({ lang: "javascript", theme: "dark" })
                                          : targetType === "table"
                                            ? JSON.stringify([["Column 1", "Column 2", "Column 3"], ["", "", ""], ["", "", ""]])
                                            : undefined,
                                }
                              : x,
                          ),
                        );
                        setTurnMenu(null);
                      }}
                    >
                      <span className="menu-icon">{t.icon}</span>
                      <span>{t.label}</span>
                      <span className="menu-hint">{t.hint}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {multiColorOpen && (
            <div className="multi-color-pop">
              <div className="table-pop-label">Text color</div>
              <div className="table-swatches">
                {TABLE_TEXT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    title={c.label}
                    className="swatch"
                    style={{ color: c.value || "var(--text)" }}
                    onClick={() =>
                      setBlocks((bs) =>
                        bs.map((x) => (selectedIds.has(x.id) ? { ...x, color: c.value || undefined } : x)),
                      )
                    }
                  >
                    A
                  </button>
                ))}
              </div>
              <div className="table-pop-label">Background</div>
              <div className="table-swatches">
                {TABLE_BG_COLORS.map((c) => (
                  <button
                    key={c.id}
                    title={c.label}
                    className="swatch bg-swatch"
                    style={{ backgroundColor: c.value || "transparent" }}
                    onClick={() =>
                      setBlocks((bs) =>
                        bs.map((x) => (selectedIds.has(x.id) ? { ...x, bg: c.value || undefined } : x)),
                      )
                    }
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {blockMenu && (() => {
        const mb = blocks.find((x) => x.id === blockMenu.id);
        if (!mb) return null;
        return (
          <div
            ref={blockMenuRef}
            className="block-menu"
            style={{ left: blockMenu.x, top: blockMenu.y }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <button
              className="block-menu-item"
              onClick={() => setBlockMenu({ ...blockMenu, colorOpen: !blockMenu.colorOpen })}
            >
              <span className="bm-icon">◐</span>
              <span>Color</span>
              <span className="bm-kbd">›</span>
            </button>
            {blockMenu.colorOpen && (
              <div className="block-menu-colors">
                <div className="table-pop-label">Text color</div>
                <div className="table-swatches">
                  {TABLE_TEXT_COLORS.map((c) => (
                    <button
                      key={c.id}
                      title={c.label}
                      className={`swatch ${(mb.color || "") === c.value ? "active" : ""}`}
                      style={{ color: c.value || "var(--text)" }}
                      onClick={() => update(mb.id, { color: c.value || undefined })}
                    >
                      A
                    </button>
                  ))}
                </div>
                <div className="table-pop-label">Background</div>
                <div className="table-swatches">
                  {TABLE_BG_COLORS.map((c) => (
                    <button
                      key={c.id}
                      title={c.label}
                      className={`swatch ${(mb.bg || "") === c.value ? "active" : ""}`}
                      style={{ backgroundColor: c.value || "transparent" }}
                      onClick={() => update(mb.id, { bg: c.value || undefined })}
                    />
                  ))}
                </div>
              </div>
            )}
            <button className="block-menu-item" onClick={() => duplicateBlock(mb.id)}>
              <span className="bm-icon">⧉</span>
              <span>Duplicate</span>
              <span className="bm-kbd">⌘D</span>
            </button>
            {mb.type === "table" && (
              <button className="block-menu-item" onClick={() => fitTableToWidth(mb.id)}>
                <span className="bm-icon">↔</span>
                <span>Fit to width</span>
              </button>
            )}
            <button className="block-menu-item danger" onClick={() => deleteBlock(mb.id)}>
              <span className="bm-icon"><IconTrash /></span>
              <span>Delete</span>
              <span className="bm-kbd">Del</span>
            </button>
          </div>
        );
      })()}
    </div>
  );
}

// ---------- Notion-style Icon / Emoji / Upload Picker ----------
function NotionIconPicker({ icon, onSelect }: { icon: string; onSelect: (val: string) => void }) {
  const [tab, setTab] = useState<"emoji" | "icons" | "upload">("emoji");
  const [query, setQuery] = useState("");
  const [svgColor, setSvgColor] = useState<string>("currentColor");
  const [urlInput, setUrlInput] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const pickRandom = () => {
    if (tab === "icons") {
      const pick = NOTION_ICONS[Math.floor(Math.random() * NOTION_ICONS.length)];
      onSelect(`svg:${pick.id}:${svgColor}`);
    } else {
      const pool = EMOJI_CATEGORIES.flatMap((c) => c.emojis.map((em) => (c.id === "animated" ? `anim:${em}` : em)));
      onSelect(pool[Math.floor(Math.random() * pool.length)]);
    }
  };

  const handleUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 128;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const scale = Math.min(size / img.width, size / img.height);
          const w = img.width * scale;
          const h = img.height * scale;
          ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
          onSelect(`img:${canvas.toDataURL("image/png")}`);
        } else {
          onSelect(`img:${String(reader.result)}`);
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const filteredIcons = NOTION_ICONS.filter(
    (ic) => !query || ic.label.toLowerCase().includes(query.toLowerCase()) || ic.id.includes(query.toLowerCase()),
  );

  const scrollToCat = (id: string) => {
    const target = scrollRef.current?.querySelector<HTMLElement>(`[data-emoji-cat="${id}"]`);
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="emoji-pop notion-picker" onMouseDown={(e) => e.stopPropagation()}>
      <div className="picker-header">
        <div className="picker-tabs">
          <button className={tab === "emoji" ? "active" : ""} onClick={() => setTab("emoji")}>Emoji</button>
          <button className={tab === "icons" ? "active" : ""} onClick={() => setTab("icons")}>Icons</button>
          <button className={tab === "upload" ? "active" : ""} onClick={() => setTab("upload")}>Upload</button>
        </div>
        {icon && (
          <button className="ghost picker-remove" onClick={() => onSelect("")}>
            Remove
          </button>
        )}
      </div>

      {tab !== "upload" && (
        <div className="picker-filter-row">
          <div className="picker-search-wrap">
            <IconSearch />
            <input
              className="emoji-search"
              placeholder="Filter…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button className="picker-rand" title="Random" onClick={pickRandom}>
            <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
              <polyline points="16 3 21 3 21 8" />
              <line x1="4" y1="20" x2="21" y2="3" />
              <polyline points="21 16 21 21 16 21" />
              <line x1="15" y1="15" x2="21" y2="21" />
              <line x1="4" y1="4" x2="9" y2="9" />
            </svg>
          </button>
        </div>
      )}

      {tab === "emoji" && (
        <>
          <div className="picker-scroll" ref={scrollRef}>
            {EMOJI_CATEGORIES.filter((c) => !query || c.label.toLowerCase().includes(query.toLowerCase()) || c.id.includes(query.toLowerCase())).map((cat) => (
              <div key={cat.id} data-emoji-cat={cat.id} className="emoji-section">
                <div className="emoji-sec-title">{cat.label}</div>
                <div className="emoji-grid">
                  {cat.emojis.map((em, idx) => {
                    const val = cat.id === "animated" ? `anim:${em}` : em;
                    return (
                      <button
                        key={`${val}-${idx}`}
                        title={cat.id === "animated" ? "Animated emoji" : em}
                        onClick={() => onSelect(val)}
                      >
                        <EmojiDisplay icon={val} size={24} />
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          <div className="picker-footer">
            {EMOJI_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                title={cat.label}
                onClick={() => scrollToCat(cat.id)}
              >
                <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
                  <path d={cat.iconD} />
                </svg>
              </button>
            ))}
          </div>
        </>
      )}

      {tab === "icons" && (
        <div className="picker-scroll">
          <div className="icon-color-row">
            {NOTION_ICON_COLORS.map((c) => (
              <button
                key={c.id}
                title={c.label}
                className={`icon-color-dot ${svgColor === c.value ? "active" : ""}`}
                style={{ backgroundColor: c.value === "currentColor" ? "var(--text)" : c.value }}
                onClick={() => setSvgColor(c.value)}
              />
            ))}
          </div>
          <div className="emoji-grid">
            {filteredIcons.map((ic) => {
              const val = `svg:${ic.id}:${svgColor}`;
              return (
                <button key={ic.id} title={ic.label} onClick={() => onSelect(val)}>
                  <EmojiDisplay icon={val} size={22} />
                </button>
              );
            })}
          </div>
        </div>
      )}

      {tab === "upload" && (
        <div className="picker-upload">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            style={{ display: "none" }}
            onChange={handleUpload}
          />
          <button className="primary upload-btn" onClick={() => fileRef.current?.click()}>
            Upload an image
          </button>
          <div className="upload-or">or paste image URL</div>
          <div className="upload-url-row">
            <input
              className="emoji-search"
              placeholder="https://example.com/icon.png"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
            />
            <button
              className="ghost"
              onClick={() => {
                if (urlInput.trim()) onSelect(`img:${urlInput.trim()}`);
              }}
            >
              Submit
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- Image Block (Upload / Web URL / Paste + Resize) ----------
function readImageAsDataUrl(file: File, cb: (src: string) => void) {
  const reader = new FileReader();
  reader.onload = () => {
    const raw = String(reader.result);
    if (file.type === "image/gif" || file.type === "image/svg+xml") return cb(raw);
    const img = new Image();
    img.onload = () => {
      const maxW = 1200;
      const scale = img.width > maxW ? maxW / img.width : 1;
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        cb(canvas.toDataURL("image/webp", 0.86));
      } else {
        cb(raw);
      }
    };
    img.onerror = () => cb(raw);
    img.src = raw;
  };
  reader.readAsDataURL(file);
}

function ImageBlock({ block, onChange }: { block: Block; onChange: (meta: string) => void }) {
  const meta = useMemo(() => {
    try {
      const p = JSON.parse(block.meta || "{}");
      return {
        src: typeof p.src === "string" ? p.src : "",
        width: typeof p.width === "number" ? p.width : undefined,
        caption: typeof p.caption === "string" ? p.caption : "",
      };
    } catch {
      return { src: "", width: undefined, caption: "" };
    }
  }, [block.meta]);

  const [tab, setTab] = useState<"upload" | "url">("upload");
  const [url, setUrl] = useState("");
  const [liveW, setLiveW] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const save = (patch: Partial<typeof meta>) => onChange(JSON.stringify({ ...meta, ...patch }));

  const startResize = (e: React.PointerEvent, dir: -1 | 1) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = imgRef.current?.getBoundingClientRect().width || meta.width || 480;
    let latest = startW;
    const onMove = (ev: PointerEvent) => {
      const maxW = imgRef.current?.closest(".editor")?.clientWidth ? imgRef.current.closest(".editor")!.clientWidth - 128 : 680;
      latest = Math.max(120, Math.min(maxW, Math.round(startW + (ev.clientX - startX) * dir)));
      setLiveW(latest);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setLiveW(null);
      save({ width: latest });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const imgItem = Array.from(e.clipboardData.items || []).find((it) => it.type.startsWith("image/"));
    if (imgItem) {
      const f = imgItem.getAsFile();
      if (f) {
        e.preventDefault();
        readImageAsDataUrl(f, (src) => save({ src }));
      }
    }
  };

  if (!meta.src) {
    return (
      <div className="image-placeholder" tabIndex={0} onPaste={handlePaste}>
        <div className="image-ph-tabs">
          <button className={tab === "upload" ? "active" : ""} onClick={() => setTab("upload")}>Upload</button>
          <button className={tab === "url" ? "active" : ""} onClick={() => setTab("url")}>Embed link</button>
        </div>
        {tab === "upload" ? (
          <div className="image-ph-body">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) readImageAsDataUrl(f, (src) => save({ src }));
              }}
            />
            <button className="primary" onClick={() => fileRef.current?.click()}>Choose an image</button>
            <span className="muted">or paste an image directly (⌘V)</span>
          </div>
        ) : (
          <div className="image-ph-url">
            <input
              className="emoji-search"
              placeholder="Paste the image link (https://...)"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && url.trim()) save({ src: url.trim() });
              }}
            />
            <button className="primary" onClick={() => { if (url.trim()) save({ src: url.trim() }); }}>Embed</button>
          </div>
        )}
      </div>
    );
  }

  const displayW = liveW ?? meta.width;
  return (
    <div className="image-block">
      <div className="image-frame" style={displayW ? { width: `${displayW}px` } : undefined}>
        <img ref={imgRef} src={meta.src} alt={meta.caption || "Image"} draggable={false} />
        <span className="img-resizer left" title="Drag to resize" onPointerDown={(e) => startResize(e, -1)} />
        <span className="img-resizer right" title="Drag to resize" onPointerDown={(e) => startResize(e, 1)} />
        <button className="img-replace" title="Replace image" onClick={() => save({ src: "" })}>Replace</button>
      </div>
      <input
        className="image-caption"
        placeholder="Write a caption…"
        value={meta.caption}
        onChange={(e) => save({ caption: e.target.value })}
      />
    </div>
  );
}

// ---------- Safe Math Evaluator ----------
function evalMath(expr: string): number | null {
  const cleaned = expr.replace(/,/g, "").replace(/%/g, "/100").trim();
  if (!cleaned || !/^[0-9+\-*/().\s]+$/.test(cleaned)) return null;
  try {
    const val = Function(`"use strict"; return (${cleaned})`)();
    return typeof val === "number" && isFinite(val) ? val : null;
  } catch {
    return null;
  }
}
function formatMathResult(expr: string): string {
  const v = evalMath(expr);
  return v === null ? "= ?" : `= ${v.toLocaleString(undefined, { maximumFractionDigits: 4 })}`;
}

// ---------- Table Block ----------
type TableStyle = { color?: string; bg?: string };
type TableData = {
  rows: string[][];
  widths: number[];
  colStyles: TableStyle[];
  rowStyles: TableStyle[];
  cellStyles: TableStyle[][];
};

const TABLE_TEXT_COLORS: { id: string; label: string; value: string }[] = [
  { id: "default", label: "Default", value: "" },
  { id: "gray", label: "Gray", value: "#9b9a97" },
  { id: "brown", label: "Brown", value: "#ba856f" },
  { id: "orange", label: "Orange", value: "#d9730d" },
  { id: "yellow", label: "Yellow", value: "#dfab01" },
  { id: "green", label: "Green", value: "#4dab9a" },
  { id: "blue", label: "Blue", value: "#529cca" },
  { id: "purple", label: "Purple", value: "#9a6dd7" },
  { id: "pink", label: "Pink", value: "#e255a1" },
  { id: "red", label: "Red", value: "#ff7369" },
];

const TABLE_BG_COLORS: { id: string; label: string; value: string }[] = [
  { id: "default", label: "Default", value: "" },
  { id: "gray", label: "Gray", value: "rgba(155, 154, 151, 0.2)" },
  { id: "brown", label: "Brown", value: "rgba(147, 114, 100, 0.22)" },
  { id: "orange", label: "Orange", value: "rgba(217, 115, 13, 0.2)" },
  { id: "yellow", label: "Yellow", value: "rgba(223, 171, 1, 0.2)" },
  { id: "green", label: "Green", value: "rgba(77, 171, 154, 0.2)" },
  { id: "blue", label: "Blue", value: "rgba(35, 131, 226, 0.2)" },
  { id: "purple", label: "Purple", value: "rgba(154, 109, 215, 0.2)" },
  { id: "pink", label: "Pink", value: "rgba(226, 85, 161, 0.2)" },
  { id: "red", label: "Red", value: "rgba(255, 115, 105, 0.2)" },
];

function parseTableData(meta?: string): TableData {
  const fallbackRows = [
    ["Column 1", "Column 2", "Column 3"],
    ["", "", ""],
    ["", "", ""],
  ];
  try {
    const parsed = JSON.parse(meta || "[]");
    if (Array.isArray(parsed) && parsed.length) {
      const cols = parsed[0]?.length || 2;
      return {
        rows: parsed,
        widths: Array(cols).fill(180),
        colStyles: Array.from({ length: cols }, () => ({})),
        rowStyles: Array.from({ length: parsed.length }, () => ({})),
        cellStyles: parsed.map(() => Array.from({ length: cols }, () => ({}))),
      };
    }
    if (parsed && Array.isArray(parsed.rows) && parsed.rows.length) {
      const rows: string[][] = parsed.rows;
      const cols = rows[0]?.length || 2;
      return {
        rows,
        widths: Array.from({ length: cols }, (_, i) => Number(parsed.widths?.[i]) || 180),
        colStyles: Array.from({ length: cols }, (_, i) => parsed.colStyles?.[i] || {}),
        rowStyles: Array.from({ length: rows.length }, (_, i) => parsed.rowStyles?.[i] || {}),
        cellStyles: rows.map((_, ri) =>
          Array.from({ length: cols }, (_, ci) => parsed.cellStyles?.[ri]?.[ci] || {}),
        ),
      };
    }
  } catch {}
  return {
    rows: fallbackRows,
    widths: [180, 180, 180],
    colStyles: [{}, {}, {}],
    rowStyles: [{}, {}, {}],
    cellStyles: fallbackRows.map(() => [{}, {}, {}]),
  };
}

function TableBlock({ block, onChange }: { block: Block; onChange: (meta: string) => void }) {
  const data = useMemo(() => parseTableData(block.meta), [block.meta]);
  const [liveWidths, setLiveWidths] = useState<number[] | null>(null);
  const [dragCol, setDragCol] = useState<number | null>(null);
  const [dropCol, setDropCol] = useState<number | null>(null);
  const [menuPop, setMenuPop] = useState<{
    kind: "col" | "row" | "cell";
    index: number;
    col?: number;
    x: number;
    y: number;
  } | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const colRefs = useRef<(HTMLTableCellElement | null)[]>([]);

  const widths = liveWidths ?? data.widths;
  const save = (next: TableData) => onChange(JSON.stringify(next));

  useEffect(() => {
    if (!menuPop) return;
    const onDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) setMenuPop(null);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menuPop]);

  const setCell = (r: number, c: number, val: string) => {
    save({
      ...data,
      rows: data.rows.map((row, ri) => row.map((cell, ci) => (ri === r && ci === c ? val : cell))),
    });
  };
  const addRow = () =>
    save({
      ...data,
      rows: [...data.rows, new Array(data.rows[0].length).fill("")],
      rowStyles: [...data.rowStyles, {}],
      cellStyles: [...data.cellStyles, Array.from({ length: data.rows[0].length }, () => ({}))],
    });
  const addCol = () =>
    save({
      ...data,
      rows: data.rows.map((r, i) => [...r, i === 0 ? `Column ${r.length + 1}` : ""]),
      widths: [...data.widths, 180],
      colStyles: [...data.colStyles, {}],
      cellStyles: data.cellStyles.map((r) => [...r, {}]),
    });
  const removeRow = (ri: number) => {
    if (data.rows.length <= 1) return;
    setMenuPop(null);
    save({
      ...data,
      rows: data.rows.filter((_, i) => i !== ri),
      rowStyles: data.rowStyles.filter((_, i) => i !== ri),
      cellStyles: data.cellStyles.filter((_, i) => i !== ri),
    });
  };
  const removeCol = (ci: number) => {
    if (data.rows[0].length <= 1) return;
    setMenuPop(null);
    save({
      ...data,
      rows: data.rows.map((r) => r.filter((_, i) => i !== ci)),
      widths: data.widths.filter((_, i) => i !== ci),
      colStyles: data.colStyles.filter((_, i) => i !== ci),
      cellStyles: data.cellStyles.map((r) => r.filter((_, i) => i !== ci)),
    });
  };
  const moveCol = (from: number, to: number) => {
    if (from === to || to < 0 || to >= data.rows[0].length) return;
    const reorder = <T,>(arr: T[]) => {
      const copy = [...arr];
      const [item] = copy.splice(from, 1);
      copy.splice(to, 0, item);
      return copy;
    };
    save({
      ...data,
      rows: data.rows.map(reorder),
      widths: reorder(data.widths),
      colStyles: reorder(data.colStyles),
      cellStyles: data.cellStyles.map(reorder),
    });
  };
  const setColStyle = (ci: number, patch: Partial<TableStyle>) => {
    save({
      ...data,
      colStyles: data.colStyles.map((s, i) => (i === ci ? { ...s, ...patch } : s)),
    });
  };
  const setRowStyle = (ri: number, patch: Partial<TableStyle>) => {
    save({
      ...data,
      rowStyles: data.rowStyles.map((s, i) => (i === ri ? { ...s, ...patch } : s)),
    });
  };
  const setCellStyle = (ri: number, ci: number, patch: Partial<TableStyle>) => {
    save({
      ...data,
      cellStyles: data.cellStyles.map((row, r) =>
        r === ri ? row.map((s, c) => (c === ci ? { ...s, ...patch } : s)) : row,
      ),
    });
  };

  const startResize = (e: React.PointerEvent, ci: number) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = widths[ci] || 180;
    let latest = [...widths];
    const onMove = (ev: PointerEvent) => {
      const w = Math.max(80, Math.round(startW + (ev.clientX - startX)));
      latest = widths.map((x, i) => (i === ci ? w : x));
      setLiveWidths(latest);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setLiveWidths(null);
      save({ ...data, widths: latest });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const startColDrag = (e: React.PointerEvent, ci: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setDragCol(ci);
    let target = ci;
    const onMove = (ev: PointerEvent) => {
      let best = ci;
      let bestDist = Infinity;
      colRefs.current.forEach((cell, idx) => {
        if (!cell) return;
        const rect = cell.getBoundingClientRect();
        const mid = rect.left + rect.width / 2;
        const dist = Math.abs(ev.clientX - mid);
        if (dist < bestDist) {
          bestDist = dist;
          best = idx;
        }
      });
      target = best;
      setDropCol(best !== ci ? best : null);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (target !== ci) moveCol(ci, target);
      setDragCol(null);
      setDropCol(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const openMenu = (e: React.MouseEvent, kind: "col" | "row" | "cell", index: number, col?: number) => {
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.min(window.innerWidth - 220, Math.max(12, rect.left));
    const y = Math.min(window.innerHeight - 260, rect.bottom + 4);
    setMenuPop((prev) =>
      prev?.kind === kind && prev.index === index && prev.col === col ? null : { kind, index, col, x, y },
    );
  };

  const activeStyle =
    menuPop?.kind === "col"
      ? data.colStyles[menuPop.index]
      : menuPop?.kind === "row"
        ? data.rowStyles[menuPop.index]
        : menuPop?.kind === "cell"
          ? data.cellStyles[menuPop.index]?.[menuPop.col ?? 0]
          : undefined;

  return (
    <div className="table-block">
      <div className="table-scroll">
        <table>
          <colgroup>
            {widths.map((w, ci) => (
              <col key={ci} style={{ width: `${w}px`, minWidth: `${w}px` }} />
            ))}
            <col style={{ width: "28px" }} />
          </colgroup>
          <tbody>
            {data.rows.map((row, ri) => (
              <tr key={ri} className={ri === 0 ? "table-head" : ""}>
                {row.map((cell, ci) => {
                  const rs = data.rowStyles[ri] || {};
                  const cs = data.colStyles[ci] || {};
                  const fs = data.cellStyles[ri]?.[ci] || {};
                  const bg = fs.bg || rs.bg || cs.bg || undefined;
                  const color = fs.color || rs.color || cs.color || undefined;
                  return (
                    <td
                      key={ci}
                      ref={(el) => {
                        if (ri === 0) colRefs.current[ci] = el;
                      }}
                      className={`${dragCol === ci ? "col-dragging" : ""} ${dropCol === ci ? "col-drop" : ""}`}
                      style={{ backgroundColor: bg, color }}
                    >
                      <div className="table-cell">
                        {ri === 0 && (
                          <span
                            className="col-grip"
                            title="Drag to reorder column"
                            onPointerDown={(e) => startColDrag(e, ci)}
                          >
                            ⋮⋮
                          </span>
                        )}
                        <Editable
                          plain
                          className="table-input"
                          text={cell}
                          placeholder={ri === 0 ? "Header" : ""}
                          onText={(val) => setCell(ri, ci, val)}
                        />
                        <button
                          className="table-menu-btn cell-menu-btn"
                          title="Field color"
                          onClick={(e) => openMenu(e, "cell", ri, ci)}
                        >
                          ◐
                        </button>
                        {ri === 0 && (
                          <button
                            className="table-menu-btn col-menu-btn"
                            title="Column options & colors"
                            onClick={(e) => openMenu(e, "col", ci)}
                          >
                            ⋯
                          </button>
                        )}
                        <span
                          className="col-resizer"
                          title="Drag to resize column"
                          onPointerDown={(e) => startResize(e, ci)}
                        />
                      </div>
                    </td>
                  );
                })}
                <td className="table-row-action">
                  <button
                    className="table-menu-btn row-menu-btn"
                    title="Row options & colors"
                    onClick={(e) => openMenu(e, "row", ri)}
                  >
                    ⋮
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="table-actions">
        <button className="ghost" onClick={addRow}>+ Row</button>
        <button className="ghost" onClick={addCol}>+ Column</button>
      </div>

      {menuPop && (
        <div
          ref={popRef}
          className="table-popover"
          style={{ left: menuPop.x, top: menuPop.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {menuPop.kind === "col" && (
            <div className="table-pop-row">
              <button
                className="ghost"
                disabled={menuPop.index === 0}
                onClick={() => {
                  moveCol(menuPop.index, menuPop.index - 1);
                  setMenuPop({ ...menuPop, index: menuPop.index - 1 });
                }}
              >
                ◀ Move left
              </button>
              <button
                className="ghost"
                disabled={menuPop.index === data.rows[0].length - 1}
                onClick={() => {
                  moveCol(menuPop.index, menuPop.index + 1);
                  setMenuPop({ ...menuPop, index: menuPop.index + 1 });
                }}
              >
                Move right ▶
              </button>
            </div>
          )}
          <div className="table-pop-label">
            {menuPop.kind === "cell" ? "Field text color" : "Text color"}
          </div>
          <div className="table-swatches">
            {TABLE_TEXT_COLORS.map((c) => (
              <button
                key={c.id}
                title={c.label}
                className={`swatch ${activeStyle?.color === c.value || (!activeStyle?.color && !c.value) ? "active" : ""}`}
                style={{ color: c.value || "var(--text)" }}
                onClick={() =>
                  menuPop.kind === "col"
                    ? setColStyle(menuPop.index, { color: c.value })
                    : menuPop.kind === "row"
                      ? setRowStyle(menuPop.index, { color: c.value })
                      : setCellStyle(menuPop.index, menuPop.col ?? 0, { color: c.value })
                }
              >
                A
              </button>
            ))}
          </div>
          <div className="table-pop-label">
            {menuPop.kind === "cell" ? "Field background" : "Background"}
          </div>
          <div className="table-swatches">
            {TABLE_BG_COLORS.map((c) => (
              <button
                key={c.id}
                title={c.label}
                className={`swatch bg-swatch ${activeStyle?.bg === c.value || (!activeStyle?.bg && !c.value) ? "active" : ""}`}
                style={{ backgroundColor: c.value || "transparent" }}
                onClick={() =>
                  menuPop.kind === "col"
                    ? setColStyle(menuPop.index, { bg: c.value })
                    : menuPop.kind === "row"
                      ? setRowStyle(menuPop.index, { bg: c.value })
                      : setCellStyle(menuPop.index, menuPop.col ?? 0, { bg: c.value })
                }
              />
            ))}
          </div>
          {((menuPop.kind === "col" && data.rows[0].length > 1) ||
            (menuPop.kind === "row" && data.rows.length > 1)) && (
            <button
              className="ghost danger table-pop-del"
              onClick={() =>
                menuPop.kind === "col" ? removeCol(menuPop.index) : removeRow(menuPop.index)
              }
            >
              Delete {menuPop.kind === "col" ? "column" : "row"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- Code Block (Language + Theme + Syntax Highlighting) ----------
const CODE_LANGS = [
  "javascript",
  "typescript",
  "python",
  "rust",
  "go",
  "html",
  "css",
  "sql",
  "json",
  "bash",
  "plaintext",
] as const;

const CODE_THEMES = [
  { id: "dark", label: "Dark" },
  { id: "dracula", label: "Dracula" },
  { id: "github", label: "GitHub Light" },
  { id: "nord", label: "Nord" },
  { id: "monokai", label: "Monokai" },
] as const;

const TOKEN_RE =
  /(<!--[\s\S]*?-->|\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(<\/?[a-zA-Z][\w-]*(?:\s+[^>]*)?>)|\b(const|let|var|function|return|if|else|for|while|switch|case|break|continue|import|from|export|default|async|await|class|interface|type|extends|implements|new|try|catch|finally|throw|def|elif|pass|lambda|yield|fn|pub|mut|impl|struct|enum|match|use|mod|crate|where|select|insert|update|delete|create|table|drop|alter|join|inner|left|right|group|order|by|limit|true|false|null|undefined|None|True|False|self|this)\b|\b(console|window|document|Math|JSON|Object|Array|String|Number|Boolean|Promise|Map|Set|Date|Error|RegExp|navigator|localStorage|fetch|setTimeout|clearTimeout|setInterval|clearInterval|print|len|range|str|int|float|list|dict|Vec|Option|Result|Some|Ok|Err|fmt|println)\b|\b(\d+(?:\.\d+)?)\b|\b([a-zA-Z_]\w*)(?=\s*\()|\.([a-zA-Z_]\w*)\b|\b([A-Z]\w*)\b|\b([a-zA-Z_]\w*)\b|([=+\-*/%&|^!~<>?:;,.()[\]{}]+)/g;

function tokenizeCode(code: string, lang: string) {
  if (lang === "plaintext" || !code) return [code];
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const re = new RegExp(TOKEN_RE.source, "g");
  while ((match = re.exec(code)) !== null) {
    if (match.index > lastIndex) {
      parts.push(code.slice(lastIndex, match.index));
    }
    const [full, comment, str, tag, kw, builtin, num, fn, prop, typeName, ident, punct] = match;
    if (prop) {
      parts.push(
        <span key={match.index}>
          <span className="tok-punct">.</span>
          <span className="tok-prop">{prop}</span>
        </span>,
      );
    } else {
      const cls = comment
        ? "tok-comment"
        : str
          ? "tok-str"
          : tag
            ? "tok-tag"
            : kw
              ? "tok-kw"
              : builtin
                ? "tok-builtin"
                : num
                  ? "tok-num"
                  : fn
                    ? "tok-fn"
                    : typeName
                      ? "tok-type"
                      : ident
                        ? "tok-var"
                        : punct
                          ? "tok-punct"
                          : "";
      parts.push(
        <span key={match.index} className={cls}>
          {full}
        </span>,
      );
    }
    lastIndex = re.lastIndex;
  }
  if (lastIndex < code.length) {
    parts.push(code.slice(lastIndex));
  }
  return parts;
}

function CodeBlock(props: {
  block: Block;
  elRef: (el: HTMLDivElement | null) => void;
  onText: (t: string, el: HTMLDivElement) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onMeta: (meta: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const { lang, theme } = useMemo(() => {
    try {
      const p = JSON.parse(props.block.meta || "{}");
      return {
        lang: p.lang || "javascript",
        theme: p.theme || "dark",
      };
    } catch {
      return { lang: "javascript", theme: "dark" };
    }
  }, [props.block.meta]);

  const setConfig = (patch: { lang?: string; theme?: string }) => {
    props.onMeta(JSON.stringify({ lang, theme, ...patch }));
  };

  return (
    <div className={`code-wrap theme-${theme}`}>
      <div className="code-toolbar">
        <select
          className="code-select"
          value={lang}
          onChange={(e) => setConfig({ lang: e.target.value })}
          title="Language"
        >
          {CODE_LANGS.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
        <select
          className="code-select"
          value={theme}
          onChange={(e) => setConfig({ theme: e.target.value })}
          title="Theme"
        >
          {CODE_THEMES.map((t) => (
            <option key={t.id} value={t.id}>
              Theme: {t.label}
            </option>
          ))}
        </select>
        <button
          className="code-copy"
          onClick={() => {
            navigator.clipboard.writeText(props.block.text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
        >
          {copied ? "Copied!" : "Copy"}
        </button>
      </div>
      <div className="code-editor-area">
        <pre className="code-highlight" aria-hidden="true">
          {tokenizeCode(props.block.text, lang)}
          {"\n"}
        </pre>
        <Editable
          className="content code-input"
          plain
          text={props.block.text}
          placeholder={PLACEHOLDER.code}
          elRef={props.elRef}
          onText={props.onText}
          onKeyDown={props.onKeyDown}
        />
      </div>
    </div>
  );
}

// ---------- Pomodoro Block ----------
function PomodoroBlock(props: {
  block: Block;
  elRef: (el: HTMLDivElement | null) => void;
  onText: (t: string, el: HTMLDivElement) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
}) {
  const [seconds, setSeconds] = useState(25 * 60);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      setSeconds((s) => {
        if (s <= 1) {
          setRunning(false);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [running]);

  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");

  return (
    <div className="power-row pomodoro-row">
      <span className="marker"><IconTimer /></span>
      <Editable
        className="content"
        text={props.block.text}
        placeholder={PLACEHOLDER.pomodoro}
        elRef={props.elRef}
        onText={props.onText}
        onKeyDown={props.onKeyDown}
      />
      <code className="pomo-time">{mm}:{ss}</code>
      <button className="ghost" onClick={() => setRunning((r) => !r)}>{running ? "Pause" : "Start"}</button>
      <button className="ghost" onClick={() => { setRunning(false); setSeconds(25 * 60); }}>25m</button>
      <button className="ghost" onClick={() => { setRunning(false); setSeconds(5 * 60); }}>5m</button>
    </div>
  );
}

// ---------- Weekly Habit Tracker Block ----------
const DAYS = ["M", "T", "W", "T", "F", "S", "S"];
function HabitBlock(props: {
  block: Block;
  elRef: (el: HTMLDivElement | null) => void;
  onText: (t: string, el: HTMLDivElement) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onMeta: (meta: string) => void;
}) {
  const days: boolean[] = useMemo(() => {
    try {
      const p = JSON.parse(props.block.meta || "[]");
      if (Array.isArray(p) && p.length === 7) return p.map(Boolean);
    } catch {}
    return [false, false, false, false, false, false, false];
  }, [props.block.meta]);

  const toggleDay = (idx: number) => {
    const next = days.map((d, i) => (i === idx ? !d : d));
    props.onMeta(JSON.stringify(next));
  };

  return (
    <div className="power-row habit-row">
      <span className="marker"><IconFlame /></span>
      <Editable
        className="content"
        text={props.block.text}
        placeholder={PLACEHOLDER.habit}
        elRef={props.elRef}
        onText={props.onText}
        onKeyDown={props.onKeyDown}
      />
      <div className="habit-days">
        {DAYS.map((d, idx) => (
          <button
            key={idx}
            className={`habit-day ${days[idx] ? "done" : ""}`}
            onClick={() => toggleDay(idx)}
          >
            {d}
          </button>
        ))}
      </div>
      <span className="habit-score">{days.filter(Boolean).length}/7</span>
    </div>
  );
}
