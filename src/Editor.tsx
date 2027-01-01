import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Block, BlockType, newBlock } from "./api";
import { defaultBoard } from "./board";
import { CopyImageButton } from "./copyImage";
import DrawingBlock from "./Drawing";
import { imageFiles, imageFileToSrc, pastedImages, resolveImage } from "./images";
import KanbanBlock from "./Kanban";
import { blockToMarkdown, markdownToBlocks } from "./markdown";
import Mermaid, { MERMAID_SAMPLE, mermaidToPng } from "./Mermaid";
import { MOD } from "./theme";
import { dropLeadingText, escapeHtml, htmlToText, inlineMdToHtml, sanitizeHtml } from "./richtext";
import {
  EmojiDisplay,
  IconAlert,
  IconBoard,
  IconCalc,
  IconCheckSquare,
  IconChevron,
  IconDiagram,
  IconEye,
  IconFlame,
  IconGrip,
  IconImage,
  IconLightbulb,
  IconPencil,
  IconPlus,
  IconSearch,
  IconSmile,
  IconSpark,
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

/** Plain text of a fragment, with <br>, <hr> and block elements as line breaks. */
const fragToText = (frag: DocumentFragment): string => {
  let out = "";
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) {
      out += n.textContent ?? "";
    } else if (n.nodeName === "BR" || n.nodeName === "HR") {
      out += "\n";
    } else {
      const isBlock = n.nodeName === "DIV" || n.nodeName === "P";
      if (isBlock && out.length > 0 && !out.endsWith("\n")) out += "\n";
      n.childNodes.forEach(walk);
    }
  };
  frag.childNodes.forEach(walk);
  return out;
};

/** Caret position under a point. Firefox only has the second, standard method. */
const caretFromPoint = (x: number, y: number): Range | null => {
  if (typeof document.caretRangeFromPoint === "function") return document.caretRangeFromPoint(x, y);
  const pos = (document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  }).caretPositionFromPoint?.(x, y);
  if (!pos) return null;
  const r = document.createRange();
  r.setStart(pos.offsetNode, pos.offset);
  r.collapse(true);
  return r;
};

/** First and last rendered text line. The element's own box can be taller than its text (code blocks). */
const edgeLines = (el: HTMLElement): { first: DOMRect; last: DOMRect } => {
  const range = document.createRange();
  range.selectNodeContents(el);
  const rects = Array.from(range.getClientRects()).filter((r) => r.height > 0);
  if (!rects.length) return { first: el.getBoundingClientRect(), last: el.getBoundingClientRect() };
  return {
    first: rects.reduce((a, r) => (r.top < a.top ? r : a)),
    last: rects.reduce((a, r) => (r.bottom > a.bottom ? r : a)),
  };
};

/** HTML before and after the current selection (the selected part itself is left out). */
const splitAtSelection = (el: HTMLElement): { head: string; tail: string } => {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !el.contains(sel.anchorNode)) return { head: readHtml(el), tail: "" };
  const r = sel.getRangeAt(0);
  const part = (fromStart: boolean) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    if (fromStart) range.setEnd(r.startContainer, r.startOffset);
    else range.setStart(r.endContainer, r.endOffset);
    const d = document.createElement("div");
    d.appendChild(range.cloneContents());
    return (d.textContent ?? "").trim() === "" ? "" : d.innerHTML;
  };
  return { head: part(true), tail: part(false) };
};

/** Code blocks hold plain text, every other block holds HTML. */
const convertText = (text: string, from: BlockType, to: BlockType) =>
  from === "code" && to !== "code" ? escapeHtml(text) : from !== "code" && to === "code" ? htmlToText(text) : text;

// ---------- uncontrolled contentEditable that syncs from props ----------
interface EditableProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "onInput"> {
  text: string;
  onText: (t: string, el: HTMLDivElement) => void;
  placeholder?: string;
  elRef?: (el: HTMLDivElement | null) => void;
  plain?: boolean;
}
function Editable({ text, onText, placeholder, elRef, className, plain, onClick, ...rest }: EditableProps) {
  const ref = useRef<HTMLDivElement>(null);
  const applied = useRef<{ text: string; html: string } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (plain) {
      if (readText(el) !== text) el.innerText = text;
    } else {
      const cur = readHtml(el);
      // Sanitizing can change the markup; don't re-apply (and lose the caret) when that is the only difference.
      if (applied.current?.text === text && applied.current.html === cur && cur) return;
      if (cur !== text || (!text && el.innerHTML === "")) {
        el.innerHTML = sanitizeHtml(text) || "<br>";
        applied.current = { text, html: readHtml(el) };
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
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented) return;
        if (e.metaKey || e.ctrlKey) {
          const link = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[href]");
          if (link?.href) {
            e.preventDefault();
            window.open(link.href, "_blank", "noopener,noreferrer");
          }
        }
      }}
      onInput={(e) => onText(plain ? readText(e.currentTarget) : readHtml(e.currentTarget), e.currentTarget)}
    />
  );
}

// ---------- block menu ----------
type MenuId = BlockType | "now" | "ai" | "mermaid";

const BLOCK_TYPES: { id: MenuId; group: "Basic" | "Power"; label: string; hint: string; icon: React.ReactNode; keywords?: string }[] = [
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
  { id: "ai", group: "Power", label: "Ask AI", hint: `${MOD}J`, icon: <IconSpark />, keywords: "assistant claude agent cline chat" },
  { id: "kanban", group: "Power", label: "Kanban Board", hint: "Lists & cards", icon: <IconBoard />, keywords: "trello board cards tasks" },
  { id: "mermaid", group: "Power", label: "Mermaid Diagram", hint: "Code → diagram", icon: <IconDiagram />, keywords: "flowchart sequence chart graph erd gantt uml" },
  { id: "excalidraw", group: "Power", label: "Excalidraw Drawing", hint: "Whiteboard", icon: <IconPencil />, keywords: "sketch draw canvas diagram" },
  { id: "calc", group: "Power", label: "Live Calculator", hint: "= math", icon: <IconCalc /> },
  { id: "pomodoro", group: "Power", label: "Pomodoro Timer", hint: "25m focus", icon: <IconTimer /> },
  { id: "habit", group: "Power", label: "Weekly Habit Tracker", hint: "7-day streak", icon: <IconFlame /> },
  { id: "progress", group: "Power", label: "Progress Bar", hint: "0–100%", icon: "%" },
  { id: "secret", group: "Power", label: "Secret / Blurred Text", hint: "Click to reveal", icon: <IconEye /> },
  { id: "now", group: "Power", label: "Insert Timestamp", hint: "Date & time", icon: <IconTimer /> },
];

const SHORTCUTS: [RegExp, BlockType][] = [
  [/^#\s/, "h1"], [/^##\s/, "h2"], [/^###\s/, "h3"],
  [/^[-*]\s/, "bullet"], [/^1\.\s/, "number"], [/^\[\s?\]\s/, "todo"],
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
const NON_TEXT_TYPES: BlockType[] = ["divider", "table", "image", "kanban", "excalidraw"];
/** Blocks with nowhere to put the caret, including diagrams whose code is hidden. */
const hasNoCaret = (b: Block) => {
  if (b.type !== "code") return NON_TEXT_TYPES.includes(b.type);
  const { lang, view } = parseCodeMeta(b.meta);
  return lang === "mermaid" && view === "preview";
};
const HEADING_TYPES: BlockType[] = ["h1", "h2", "h3"];
// Blocks whose text is free-form input ("- 5 + 3", "# token"), so Markdown shortcuts must not fire.
const NO_SHORTCUT_TYPES: BlockType[] = ["code", "calc", "pomodoro", "habit", "progress", "secret"];
const NEW_TABLE = JSON.stringify([["Column 1", "Column 2", "Column 3"], ["", "", ""], ["", "", ""]]);

// ---------- Editor ----------
interface Props {
  initialTitle: string;
  initialIcon: string;
  initialBlocks: Block[];
  remoteRev: number;
  /** The latest remoteRev came from the AI assistant, so ⌘Z should be able to revert it. */
  remoteUndoable: boolean;
  onAskAi: (selection?: { blockIds: string[]; text?: string; preview: string }) => void;
  onSave: (title: string, icon: string, blocks: Block[]) => void;
}

export default function Editor({ initialTitle, initialIcon, initialBlocks, remoteRev, remoteUndoable, onAskAi, onSave }: Props) {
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
    tablePos?: { row: number; col: number };
    color?: string;
    bg?: string;
    font?: string;
  } | null>(null);
  const [selSub, setSelSub] = useState<"color" | "font" | null>(null);
  const [customFonts, setCustomFonts] = useState<{ name: string; url?: string }[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("notetion.customFonts") || "[]");
      if (!Array.isArray(saved)) return [];
      return saved
        .map((x) => (typeof x === "string" ? { name: x } : x))
        .filter((x): x is { name: string; url?: string } => Boolean(x && typeof x.name === "string" && x.name.trim()));
    } catch {
      return [];
    }
  });
  const [newFontInput, setNewFontInput] = useState("");
  const savedRangeRef = useRef<Range | null>(null);
  const selTargetRef = useRef<HTMLElement | null>(null);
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
  const openDrawing = useRef<string | null>(null);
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
          return b.type === "code" ? b.text : htmlToText(b.text);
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
      if (document.querySelector(".draw-modal")) return; // the drawing editor has its own shortcuts and undo
      // Inputs outside the note (search, AI chat, card details) keep their own keys and undo stack.
      const field = document.activeElement as HTMLElement | null;
      if (field?.matches("input, textarea, select") && (!field.closest(".editor") || field.closest("[data-native-undo]"))) return;
      if (selectedIdsRef.current.size > 0) {
        if ((e.metaKey || e.ctrlKey) && e.key === "j") {
          e.preventDefault();
          e.stopPropagation(); // otherwise the shortcut would also toggle the panel
          return askAboutSelection();
        }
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
      if (target?.closest(".multi-toolbar")) return; // its buttons act on the selection
      if (!target || target.closest(".handles, button, input, select, textarea, .sel-toolbar, .slash-menu, .emoji-pop, .img-resizer, .image-placeholder, .table-block, .kanban-block, .drawing-block, .draw-modal, .overlay, .ai-panel, .code-toolbar")) {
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

    // ---- images pasted or dropped anywhere on the page become image blocks ----
    const insertImages = async (images: (File | string)[], targetId: string | null, replace = false) => {
      // An unreadable image still gets a block, which then offers upload.
      const metas = (await Promise.all(images.map(resolveImage))).map((src) => ({ src }));
      const cur = prevSnap.current;
      const bs = cur.blocks;
      const at = targetId === "title" ? -1 : bs.findIndex((b) => b.id === targetId);
      const target = bs[at];
      let before = bs.slice(0, at + 1);
      let after = bs.slice(at + 1);
      if (at < 0 && targetId !== "title") [before, after] = [bs, []];
      const made = metas.map((m) => ({ ...newBlock("image"), meta: JSON.stringify(m) }));
      if (target?.type === "image" && (replace || !imageMeta(target.meta).src)) {
        if (metas[0].src) made[0] = { ...target, meta: JSON.stringify({ ...imageMeta(target.meta), ...metas[0] }) };
        else made.shift();
        if (metas[0].src) before = before.slice(0, -1);
      } else if (target?.type === "p" && !htmlToText(target.text).trim()) {
        before = before.slice(0, -1);
      }
      if (!made.length) return;
      pushHistory(cur, true);
      skipHistoryOnce.current = true;
      if (!after.length) {
        after = [newBlock()];
        focus(after[0].id, 0);
      }
      setBlocks([...before, ...made, ...after]);
    };
    /** The block an image should land on, or undefined if this spot isn't part of the note. */
    const imageTarget = (e: Event): string | null | undefined => {
      if (document.querySelector(".draw-modal")) return undefined;
      const node = e.target as Node | null;
      const el = node instanceof Element ? node : node?.parentElement;
      if (!el || el.closest("input, textarea, .overlay, .ai-panel, .sidebar")) return undefined;
      if (el.closest(".page-header") || titleRef.current?.contains(el)) return "title";
      return el.closest<HTMLElement>("[data-block-id]")?.dataset.blockId ?? null;
    };
    const insertMarkdownBlocks = (made: Block[], targetId: string | null) => {
      if (!made.length) return;
      const cur = prevSnap.current;
      const bs = cur.blocks;
      let before: Block[];
      let after: Block[];
      if (selectedIdsRef.current.size > 0) {
        const ids = selectedIdsRef.current;
        const firstIdx = bs.findIndex((b) => ids.has(b.id));
        const remaining = bs.filter((b) => !ids.has(b.id));
        const at = firstIdx < 0 ? remaining.length : Math.min(firstIdx, remaining.length);
        before = remaining.slice(0, at);
        after = remaining.slice(at);
        setSelectedIds(new Set());
      } else {
        const at = targetId === "title" ? -1 : bs.findIndex((b) => b.id === targetId);
        const target = bs[at];
        before = bs.slice(0, at + 1);
        after = bs.slice(at + 1);
        if (at < 0 && targetId !== "title") {
          const tail = bs[bs.length - 1];
          before = tail?.type === "p" && !htmlToText(tail.text).trim() ? bs.slice(0, -1) : bs;
          after = [];
        } else if (target?.type === "p" && !htmlToText(target.text).trim()) {
          before = before.slice(0, -1);
        }
      }
      const last = made[made.length - 1];
      let focusId: string | null = null;
      let focusOffset = 0;
      if (!after.length && hasNoCaret(last)) {
        const tail = newBlock();
        after = [tail];
        focusId = tail.id;
      } else if (!hasNoCaret(last)) {
        focusId = last.id;
        focusOffset = last.type === "code" ? last.text.length : htmlToText(last.text).length;
      } else {
        const lastEditable = [...made].reverse().find((x) => !hasNoCaret(x));
        if (lastEditable) {
          focusId = lastEditable.id;
          focusOffset = lastEditable.type === "code" ? lastEditable.text.length : htmlToText(lastEditable.text).length;
        }
      }
      pushHistory(cur, true);
      skipHistoryOnce.current = true;
      setBlocks([...before, ...made, ...after]);
      if (focusId) focus(focusId, focusOffset);
    };
    const onPasteImage = (e: ClipboardEvent) => {
      const found = e.clipboardData && imageTarget(e);
      if (found === undefined || !e.clipboardData) return;
      const el = e.target instanceof Element ? e.target : (e.target as Node).parentElement;
      const targetId = found ?? [...selectedIdsRef.current].pop() ?? lastBlockId;
      const images = pastedImages(e.clipboardData);
      if (images.length) {
        e.preventDefault();
        e.stopPropagation();
        insertImages(images, targetId, !!el?.closest(".image-placeholder"));
        return;
      }
      // Pasting Markdown when blocks are selected or when focus is on the canvas (not inside an editable).
      const editable = el?.closest<HTMLElement>("[contenteditable]:not([contenteditable=false])");
      if (
        selectedIdsRef.current.size > 0 ||
        (!editable && found !== "title" && !el?.closest(".table-block, .kanban-block, .drawing-block"))
      ) {
        const plain = e.clipboardData.getData("text/plain");
        if (plain) {
          const made = markdownToBlocks(plain);
          if (made.length) {
            e.preventDefault();
            e.stopPropagation();
            insertMarkdownBlocks(made, targetId);
            return;
          }
        }
      }
      // Some webviews don't expose the picture and insert a bare <img> into the text, which would
      // be stripped on save. Move those into blocks of their own.
      if (!editable) return;
      setTimeout(() => {
        const stray = Array.from(editable.querySelectorAll("img"));
        if (!stray.length) return;
        const sources = stray.map((img) => img.src);
        stray.forEach((img) => img.remove());
        editable.dispatchEvent(new Event("input", { bubbles: true }));
        insertImages(sources, targetId);
      });
    };
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files") && !document.querySelector(".draw-modal");
    const onDragOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onDropImage = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // otherwise the browser leaves the app to open the file
      const found = imageTarget(e);
      if (found === undefined) return;
      const targetId = found ?? blockIdAtY(e.clientY);
      const images = imageFiles(e.dataTransfer!);
      if (images.length) {
        insertImages(images, targetId, !!(e.target as Element).closest?.(".image-placeholder"));
        return;
      }
      const mdFiles = Array.from(e.dataTransfer?.files ?? []).filter(
        (f) => /\.(md|markdown)$/i.test(f.name) || f.type === "text/markdown",
      );
      if (mdFiles.length) {
        void Promise.all(mdFiles.map((f) => f.text())).then((texts) => {
          const made = markdownToBlocks(texts.join("\n\n"));
          if (made.length) insertMarkdownBlocks(made, targetId);
        });
      }
    };

    window.addEventListener("paste", onPasteImage, true);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDropImage, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    return () => {
      window.removeEventListener("paste", onPasteImage, true);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDropImage, true);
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
        if (!document.activeElement?.closest(".sel-toolbar")) {
          setSelMenu(null);
          setSelSub(null);
          setTurnMenu((t) => (t === "sel" ? null : t));
        }
        return;
      }
      const range = sel.getRangeAt(0);
      const selectedText = sel.toString();
      if (!selectedText.trim()) {
        setSelMenu(null);
        setSelSub(null);
        return;
      }
      const startEl = (range.startContainer.nodeType === Node.TEXT_NODE
        ? range.startContainer.parentElement
        : (range.startContainer as HTMLElement | null))?.closest<HTMLElement>(
        ".block .editable.content, .block .editable.table-input",
      );
      const endEl = (range.endContainer.nodeType === Node.TEXT_NODE
        ? range.endContainer.parentElement
        : (range.endContainer as HTMLElement | null))?.closest<HTMLElement>(
        ".block .editable.content, .block .editable.table-input",
      );
      if (!startEl || startEl !== endEl) {
        setSelMenu(null);
        setSelSub(null);
        return;
      }
      const blockEl = startEl.closest<HTMLElement>("[data-block-id]");
      const blockId = blockEl?.dataset.blockId;
      if (!blockId) {
        setSelMenu(null);
        setSelSub(null);
        return;
      }
      const start = nodeLengthUpTo(startEl, range.startContainer, range.startOffset);
      const end = nodeLengthUpTo(startEl, range.endContainer, range.endOffset);
      if (start === end) {
        setSelMenu(null);
        setSelSub(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) {
        setSelMenu(null);
        setSelSub(null);
        return;
      }
      savedRangeRef.current = range.cloneRange();
      selTargetRef.current = startEl;
      const rowAttr = startEl.dataset.row;
      const colAttr = startEl.dataset.col;
      const tablePos =
        rowAttr !== undefined && colAttr !== undefined
          ? { row: Number(rowAttr), col: Number(colAttr) }
          : undefined;
      const x = Math.min(window.innerWidth - 220, Math.max(220, rect.left + rect.width / 2));
      const y = Math.max(12, rect.top - 48);
      let foundColor = "";
      let foundBg = "";
      let foundFont = "";
      let cur: HTMLElement | null =
        range.startContainer.nodeType === Node.TEXT_NODE
          ? range.startContainer.parentElement
          : (range.startContainer as HTMLElement | null);
      while (cur && cur !== startEl) {
        if (!foundColor && cur.style?.color) foundColor = cur.style.color;
        if (!foundBg && cur.style?.backgroundColor) foundBg = cur.style.backgroundColor;
        if (!foundFont) foundFont = cur.style?.fontFamily || cur.getAttribute?.("face") || "";
        cur = cur.parentElement;
      }
      setSelMenu({
        x,
        y,
        blockId,
        start: Math.min(start, end),
        end: Math.max(start, end),
        text: selectedText,
        tablePos,
        color: foundColor,
        bg: foundBg,
        font: foundFont,
      });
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
    if (remoteUndoable) pushHistory(prevSnap.current, true);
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

  /** Hand the selected blocks to the AI panel. */
  const askAboutSelection = () => {
    const picked = prevSnap.current.blocks.filter((b) => selectedIdsRef.current.has(b.id));
    if (!picked.length) return;
    onAskAi({ blockIds: picked.map((b) => b.id), preview: picked.map(blockToMarkdown).join("\n").slice(0, 600) });
    setSelectedIds(new Set());
  };

  const update = (id: string, patch: Partial<Block>) =>
    setBlocks((bs) => bs.map((b) => (b.id === id ? { ...b, ...patch } : b)));

  const insertAfter = (index: number, block: Block) => {
    setBlocks((bs) => [...bs.slice(0, index + 1), block, ...bs.slice(index + 1)]);
    focus(block.id, 0);
  };

  const setType = (b: Block, index: number, type: MenuId, text = "") => {
    const isCommand = b.type !== "code" && htmlToText(b.text).startsWith("/");
    pushHistory({ title, icon, blocks: blocks.map((x) => (x.id === b.id && isCommand ? { ...x, text: "" } : x)) }, true);
    skipHistoryOnce.current = true;
    if (type === "ai") {
      update(b.id, { text });
      onAskAi();
      return;
    }
    if (type === "now") {
      const stamp = new Date().toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
      update(b.id, { type: "p", text: stamp, checked: undefined, meta: undefined });
      focus(b.id, stamp.length);
      return;
    }
    if (type === "mermaid") {
      update(b.id, {
        type: "code",
        text: convertText(text, b.type, "code") || MERMAID_SAMPLE,
        checked: undefined,
        meta: JSON.stringify({ lang: "mermaid", theme: "dark", view: "split" }),
      });
      focus(b.id, 0);
      return;
    }
    if (NON_TEXT_TYPES.includes(type)) {
      const meta =
        type === "table" ? NEW_TABLE : type === "kanban" ? JSON.stringify(defaultBoard()) : undefined;
      // These blocks can't show text, so existing text stays in its own block above.
      const hasText = text.trim() !== "";
      const made: Block = hasText
        ? { ...newBlock(type), meta }
        : { ...b, type, text: "", checked: undefined, meta };
      if (type === "excalidraw") openDrawing.current = made.id; // start drawing right away
      const next = type === "divider" || index === blocks.length - 1 ? newBlock() : null;
      setBlocks((bs) => {
        const at = bs.findIndex((x) => x.id === b.id);
        if (at < 0) return bs;
        return [...bs.slice(0, at), ...(hasText ? [bs[at]] : []), made, ...(next ? [next] : []), ...bs.slice(at + 1)];
      });
      if (type === "divider" && next) focus(next.id, 0);
      return;
    }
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
      text: convertText(text, b.type, type),
      checked: type === "todo" ? false : type === "toggle" ? true : undefined,
      meta: defaultMeta,
    });
    focus(b.id, 0);
  };

  // ---- slash menu ----
  const lastMenuKeyNavRef = useRef(0);
  const [menuPos, setMenuPos] = useState<{ flipUp: boolean; maxH: number }>({ flipUp: false, maxH: 320 });
  const menuBlock = menu ? blocks.find((b) => b.id === menu.id) : undefined;
  const menuItems = useMemo(() => {
    if (!menuBlock) return [];
    const q = htmlToText(menuBlock.text).slice(1).trim().toLowerCase();
    return BLOCK_TYPES.filter((t) => `${t.label} ${t.id} ${t.group} ${t.keywords ?? ""}`.toLowerCase().includes(q));
  }, [menuBlock?.text]);
  useEffect(() => {
    if (menu && (!menuBlock || !htmlToText(menuBlock.text).startsWith("/"))) setMenu(null);
    else if (menu && menu.index >= menuItems.length && menuItems.length > 0) {
      setMenu({ ...menu, index: 0 });
    }
  }, [menuBlock?.text, menuItems.length]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>("[data-block-id]");
      if (el?.dataset.blockId !== menu.id) setMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menu?.id]);

  useLayoutEffect(() => {
    if (!menu) return;
    const updatePos = () => {
      const el = refs.current.get(menu.id);
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom - 8;
      const spaceAbove = rect.top - 8;
      const flipUp = spaceBelow < 320 && spaceAbove > spaceBelow;
      const avail = flipUp ? spaceAbove : spaceBelow;
      const nextMaxH = Math.min(320, Math.max(160, avail));
      setMenuPos((prev) =>
        prev.flipUp === flipUp && prev.maxH === nextMaxH ? prev : { flipUp, maxH: nextMaxH }
      );
    };
    updatePos();
    window.addEventListener("scroll", updatePos, { capture: true, passive: true });
    window.addEventListener("resize", updatePos, { passive: true });
    return () => {
      window.removeEventListener("scroll", updatePos, { capture: true });
      window.removeEventListener("resize", updatePos);
    };
  }, [menu?.id]);

  const pickMenu = (id: MenuId) => {
    if (!menuBlock) return;
    setType(menuBlock, blocks.indexOf(menuBlock), id);
    setMenu(null);
  };

  // ---- input handling ----
  const onText = (b: Block, index: number, text: string, el?: HTMLDivElement) => {
    const plainText = el ? readText(el) : text;
    const before = b.type === "code" ? b.text : htmlToText(b.text);
    if (!NO_SHORTCUT_TYPES.includes(b.type)) {
      if (plainText === "---") return setType(b, index, "divider");
      for (const [re, type] of SHORTCUTS) {
        const m = plainText.match(re);
        // Fire only when the prefix was just typed, so "1. Intro" can be a heading and "- x" can stay a quote.
        if (!m || re.test(before) || b.type === type) continue;
        if (HEADING_TYPES.includes(b.type) && !HEADING_TYPES.includes(type)) continue;
        return setType(b, index, type, dropLeadingText(text, m[0].length));
      }
    }
    update(b.id, { text });
    // Not in code ("// comment"), and not again after Escape until the slash is retyped.
    if (b.type !== "code" && plainText.startsWith("/") && !before.startsWith("/")) setMenu({ id: b.id, index: 0 });
  };

  const parseFontInput = (raw: string): { name: string; url?: string } | null => {
    const val = raw.trim();
    if (!val) return null;
    if (/^https?:\/\//i.test(val)) {
      try {
        const u = new URL(val);
        // Google Fonts CSS URL: ?family=Plus+Jakarta+Sans:wght@...
        const fam = u.searchParams.get("family");
        if (fam) {
          const name = decodeURIComponent(fam.split(":")[0].replace(/\+/g, " ")).trim();
          return { name, url: val };
        }
        // Fontshare / CDN CSS: ?f[]=satoshi@400,700
        const fsFam = u.searchParams.get("f[]");
        if (fsFam) {
          const name = fsFam.split("@")[0].replace(/[-_]+/g, " ").trim();
          return { name, url: val };
        }
        // Direct font file (.woff2, .woff, .ttf, .otf) or CSS file
        const seg = u.pathname.split("/").filter(Boolean).pop() || "CustomFont";
        const name = decodeURIComponent(seg.replace(/\.(woff2?|ttf|otf|css)$/i, "")).replace(/[-_]+/g, " ").trim() || "CustomFont";
        return { name, url: val };
      } catch {
        return null;
      }
    }
    return { name: val };
  };

  const loadFontEntry = (entry: { name: string; url?: string }) => {
    const clean = entry.name.replace(/['"]/g, "").split(",")[0].trim();
    if (!clean || ["default", "serif", "mono", "sans", "ui-monospace", "georgia"].includes(clean.toLowerCase())) return;
    const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const url = entry.url;
    if (url && /\.(woff2?|ttf|otf)(\?|$)/i.test(url)) {
      const id = `ff-${slug}`;
      if (document.getElementById(id)) return;
      const style = document.createElement("style");
      style.id = id;
      style.textContent = `@font-face { font-family: "${clean}"; src: url("${url}"); font-display: swap; }`;
      document.head.appendChild(style);
      return;
    }
    const id = `gf-${slug}`;
    if (document.getElementById(id)) return;
    const link = document.createElement("link");
    link.id = id;
    link.rel = "stylesheet";
    link.href = url || `https://fonts.googleapis.com/css2?family=${encodeURIComponent(clean)}:wght@400;500;600;700&display=swap`;
    document.head.appendChild(link);
  };

  useEffect(() => {
    ["Inter", "JetBrains Mono", "Playfair Display"].forEach((name) => loadFontEntry({ name }));
    customFonts.forEach(loadFontEntry);
  }, [customFonts]);

  const PRESET_FONTS: { label: string; value: string }[] = [
    { label: "Default", value: "" },
    { label: "Sans (Inter)", value: '"Inter", -apple-system, sans-serif' },
    { label: "Serif (Georgia)", value: 'Georgia, "Times New Roman", serif' },
    { label: "Mono (Menlo)", value: "ui-monospace, SFMono-Regular, Menlo, monospace" },
    { label: "JetBrains Mono", value: '"JetBrains Mono", monospace' },
    { label: "Playfair Display", value: '"Playfair Display", Georgia, serif' },
    { label: "Casual / Comic", value: '"Chalkboard SE", "Comic Sans MS", cursive' },
  ];

  const restoreSel = (): { el: HTMLElement; sel: Selection; range: Range } | null => {
    const el = selTargetRef.current || (selMenu ? refs.current.get(selMenu.blockId) ?? null : null);
    if (!el) return null;
    const sel = window.getSelection();
    if (!sel) return null;
    if ((sel.isCollapsed || !sel.rangeCount || !el.contains(sel.anchorNode)) && savedRangeRef.current) {
      el.focus({ preventScroll: true });
      sel.removeAllRanges();
      sel.addRange(savedRangeRef.current);
    }
    if (!sel.rangeCount) return null;
    return { el, sel, range: sel.getRangeAt(0) };
  };

  const commitSelHtml = (el: HTMLElement) => {
    if (!selMenu) return;
    const html = readHtml(el);
    if (selMenu.tablePos) {
      const { row, col } = selMenu.tablePos;
      const b = blocks.find((x) => x.id === selMenu.blockId);
      if (b) {
        const td = parseTableData(b.meta);
        td.rows = td.rows.map((r, ri) => (ri === row ? r.map((c, ci) => (ci === col ? html : c)) : r));
        update(b.id, { meta: JSON.stringify(td) });
      }
    } else {
      update(selMenu.blockId, { text: html });
    }
    const sel = window.getSelection();
    if (sel && sel.rangeCount) savedRangeRef.current = sel.getRangeAt(0).cloneRange();
  };

  const applyFormat = (cmd: "bold" | "italic" | "underline" | "strikeThrough" | "code") => {
    const ctx = restoreSel();
    if (!ctx) return;
    const { el, sel, range } = ctx;
    if (cmd === "code") {
      const unwrapCode = (codeNode: Element) => {
        const parent = codeNode.parentNode!;
        while (codeNode.firstChild) parent.insertBefore(codeNode.firstChild, codeNode);
        parent.removeChild(codeNode);
      };
      const ancestorCode = (
        range.commonAncestorContainer.nodeType === Node.TEXT_NODE
          ? range.commonAncestorContainer.parentElement
          : (range.commonAncestorContainer as HTMLElement)
      )?.closest("code");
      if (ancestorCode && el.contains(ancestorCode)) {
        unwrapCode(ancestorCode);
      } else {
        const intersecting = Array.from(el.querySelectorAll("code")).filter((c) => range.intersectsNode(c));
        if (intersecting.length > 0) {
          intersecting.forEach(unwrapCode);
        } else {
          const frag = range.extractContents();
          frag.querySelectorAll("code").forEach(unwrapCode);
          const codeEl = document.createElement("code");
          codeEl.appendChild(frag);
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
    commitSelHtml(el);
  };

  const applyInlineColor = (kind: "color" | "bg", val: string) => {
    const ctx = restoreSel();
    if (!ctx) return;
    const { el, range } = ctx;
    const codeNode = (
      range.commonAncestorContainer.nodeType === Node.TEXT_NODE
        ? range.commonAncestorContainer.parentElement
        : (range.commonAncestorContainer as HTMLElement)
    )?.closest("code") as HTMLElement | null;
    if (codeNode && el.contains(codeNode)) {
      if (kind === "color") codeNode.style.color = val || "";
      else codeNode.style.backgroundColor = val || "";
    } else if (val) {
      document.execCommand("styleWithCSS", false, "true");
      document.execCommand(kind === "color" ? "foreColor" : "hiliteColor", false, val);
    } else {
      document.execCommand("removeFormat", false);
    }
    commitSelHtml(el);
    setSelMenu((m) => (m ? { ...m, [kind]: val } : m));
  };

  const normColor = (c?: string) => {
    if (!c) return "";
    const d = document.createElement("span");
    d.style.color = c;
    return d.style.color.replace(/\s+/g, "");
  };

  const applyInlineFont = (font: string) => {
    try {
      const ctx = restoreSel();
      if (!ctx) return;
      const { el, range } = ctx;
      if (!font) {
        const unwrapFont = (node: HTMLElement) => {
          node.style.fontFamily = "";
          if (node.tagName === "FONT") node.removeAttribute("face");
          if (!node.getAttribute("style")?.trim() && node.attributes.length === 0) {
            const p = node.parentNode;
            if (p) {
              while (node.firstChild) p.insertBefore(node.firstChild, node);
              p.removeChild(node);
            }
          }
        };
        const anc = (
          range.commonAncestorContainer.nodeType === Node.TEXT_NODE
            ? range.commonAncestorContainer.parentElement
            : (range.commonAncestorContainer as HTMLElement)
        )?.closest("span[style*='font-family'], font[face]") as HTMLElement | null;
        if (anc && el.contains(anc)) unwrapFont(anc);
        el.querySelectorAll<HTMLElement>("span[style*='font-family'], font[face]").forEach((n) => {
          if (range.intersectsNode(n)) unwrapFont(n);
        });
      } else {
        document.execCommand("styleWithCSS", false, "true");
        document.execCommand("fontName", false, font);
      }
      commitSelHtml(el);
      setSelMenu((m) => (m ? { ...m, font } : m));
    } catch {
      // ignore invalid range errors
    }
  };

  const onPaste = (e: React.ClipboardEvent<HTMLDivElement>, b: Block) => {
    if (b.type === "code") return;
    const el = e.currentTarget;
    const plain = e.clipboardData.getData("text/plain");
    if (!plain) return;

    // Free-form power blocks (calc, secret, pomodoro, habit, progress) keep literal plain text.
    if (NO_SHORTCUT_TYPES.includes(b.type)) {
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
      const { head: before, tail: after } = splitAtSelection(el);
      const extraBlocks = lines.slice(1).map((line, idx) =>
        newBlock("p", escapeHtml(line) + (idx === lines.length - 2 ? after : "")),
      );
      const lastBlock = extraBlocks[extraBlocks.length - 1];
      const lastOffset = lines[lines.length - 1].length;
      pushHistory(prevSnap.current, true);
      skipHistoryOnce.current = true;
      setBlocks((bs) => {
        const idx = bs.findIndex((x) => x.id === b.id);
        if (idx < 0) return bs;
        const head = { ...bs[idx], text: before + escapeHtml(lines[0]) };
        return [...bs.slice(0, idx), head, ...extraBlocks, ...bs.slice(idx + 1)];
      });
      focus(lastBlock.id, lastOffset);
      return;
    }

    const hasNewline = /[\r\n]/.test(plain);
    if (!hasNewline && !plain.trim()) {
      e.preventDefault();
      document.execCommand("insertText", false, plain);
      return;
    }

    const { head: before, tail: after } = splitAtSelection(el);
    const isEmptyBlock = !before && !after;
    const curBlocks = prevSnap.current.blocks;
    const idx = curBlocks.findIndex((x) => x.id === b.id);
    if (idx < 0) return;

    const mergeInline = (html: string) => {
      e.preventDefault();
      const merged = before + html + after;
      const offset = htmlToText(before + html).length;
      pushHistory(prevSnap.current, true);
      skipHistoryOnce.current = true;
      setBlocks((bs) => bs.map((x) => (x.id === b.id ? { ...x, text: merged } : x)));
      focus(b.id, offset);
    };

    // Single-line paste inside existing text stays inline (with inline Markdown formatting).
    if (!hasNewline && !isEmptyBlock) {
      mergeInline(inlineMdToHtml(plain));
      return;
    }

    const made = markdownToBlocks(plain);
    if (!made.length) {
      e.preventDefault();
      return;
    }

    // Single paragraph (plain text or inline Markdown): merge into current block without losing spaces.
    if (made.length === 1 && made[0].type === "p") {
      mergeInline(hasNewline ? made[0].text : inlineMdToHtml(plain));
      return;
    }

    e.preventDefault();
    const replacement: Block[] = [];
    if (isEmptyBlock) {
      if (b.type !== "p" && made[0].type === "p") {
        replacement.push({ ...b, text: made[0].text }, ...made.slice(1));
      } else {
        replacement.push(...made);
      }
    } else {
      if (before) {
        if (made[0].type === "p") replacement.push({ ...b, text: before + made[0].text }, ...made.slice(1));
        else replacement.push({ ...b, text: before }, ...made);
      } else {
        replacement.push(...made);
      }
    }

    const last = replacement[replacement.length - 1];
    let focusId: string | null = last.id;
    let focusOffset = last.type === "code" ? last.text.length : htmlToText(last.text).length;

    if (after) {
      if (!hasNoCaret(last) && last.type !== "code") {
        focusOffset = htmlToText(last.text).length;
        replacement[replacement.length - 1] = { ...last, text: last.text + after };
        focusId = last.id;
      } else {
        const tailBlock = newBlock("p", after);
        replacement.push(tailBlock);
        focusId = tailBlock.id;
        focusOffset = 0;
      }
    } else if (hasNoCaret(last)) {
      if (idx === curBlocks.length - 1) {
        const tailBlock = newBlock();
        replacement.push(tailBlock);
        focusId = tailBlock.id;
        focusOffset = 0;
      } else if (!hasNoCaret(curBlocks[idx + 1])) {
        focusId = curBlocks[idx + 1].id;
        focusOffset = 0;
      } else {
        const lastEditable = [...replacement].reverse().find((x) => !hasNoCaret(x));
        focusId = lastEditable?.id ?? null;
        focusOffset = lastEditable
          ? lastEditable.type === "code" ? lastEditable.text.length : htmlToText(lastEditable.text).length
          : 0;
      }
    }

    pushHistory(prevSnap.current, true);
    skipHistoryOnce.current = true;
    setBlocks((bs) => {
      const at = bs.findIndex((x) => x.id === b.id);
      return at < 0 ? bs : [...bs.slice(0, at), ...replacement, ...bs.slice(at + 1)];
    });
    if (focusId) focus(focusId, focusOffset);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, b: Block, index: number) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget;

    if (menu && menu.id === b.id && menuItems.length) {
      if (e.key === "ArrowDown") { e.preventDefault(); lastMenuKeyNavRef.current = Date.now(); return setMenu({ ...menu, index: (menu.index + 1) % menuItems.length }); }
      if (e.key === "ArrowUp") { e.preventDefault(); lastMenuKeyNavRef.current = Date.now(); return setMenu({ ...menu, index: (menu.index - 1 + menuItems.length) % menuItems.length }); }
      if (e.key === "Enter") { e.preventDefault(); return pickMenu((menuItems[menu.index] ?? menuItems[0]).id); }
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
      // ⌘Enter leaves a code block; everywhere else Enter splits at the caret.
      const { head: headText, tail: tailText } =
        b.type === "code" ? { head: plainText, tail: "" } : splitAtSelection(el);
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
      if (b.type !== "p") { e.preventDefault(); return update(b.id, { type: "p", text: convertText(b.text, b.type, "p"), meta: undefined, checked: undefined }); }
      if (index === 0) return;
      e.preventDefault();
      const prev = blocks[index - 1];
      if (hasNoCaret(prev)) {
        // Select it first: one stray Backspace must not wipe out a whole table or board.
        el.blur();
        return setSelectedIds(new Set([prev.id]));
      }
      const prevEl = refs.current.get(prev.id);
      const prevLen = prevEl ? readText(prevEl).length : prev.text.length;
      const curHtml = readHtml(el);
      setBlocks((bs) =>
        bs.filter((x) => x.id !== b.id).map((x) => (x.id === prev.id ? { ...x, text: x.text + convertText(curHtml, "p", x.type) } : x)),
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

    // Null where the browser reports no position: on empty lines and after a trailing line break.
    const caretRect = (): DOMRect | null => {
      const sel = window.getSelection();
      if (!sel?.rangeCount) return null;
      const r = sel.getRangeAt(0).cloneRange();
      r.collapse(true);
      return Array.from(r.getClientRects()).find((x) => x.height > 0) ?? null;
    };

    const onBoundaryLine = (target: HTMLElement, dir: -1 | 1) => {
      const sel = window.getSelection();
      if (!sel?.rangeCount || readText(target) === "") return true;
      const caret = sel.getRangeAt(0);
      const side = document.createRange();
      side.selectNodeContents(target);
      if (dir === -1) side.setEnd(caret.startContainer, caret.startOffset);
      else side.setStart(caret.endContainer, caret.endOffset);
      // The very last line break only ends the last line; there is no line to move to after it.
      const text = dir === -1 ? fragToText(side.cloneContents()) : fragToText(side.cloneContents()).replace(/\n$/, "");
      if (text.includes("\n")) return false;
      // No hard line break on that side, but the line can still be soft-wrapped.
      if (!text) return true;
      const { first, last } = edgeLines(target);
      // No position but text only on this side: the caret is at the opposite end of the block.
      const cr = caretRect() ?? (dir === -1 ? last : first);
      return dir === -1 ? cr.top - first.top < 10 : last.bottom - cr.bottom < 10;
    };

    const focusAtVisualX = (target: HTMLElement, xCoord: number, dir: -1 | 1) => {
      target.focus({ preventScroll: true });
      if (readText(target) === "") {
        setCaret(target, 0);
        return;
      }
      // Bring the line we are entering into view first; hidden text can't be hit-tested.
      const area = target.closest<HTMLElement>(".code-editor-area");
      if (area) area.scrollTop = dir === -1 ? area.scrollHeight : 0;
      const lineY = () => {
        const { first, last } = edgeLines(target);
        const line = dir === -1 ? last : first;
        return line.top + line.height / 2;
      };
      let y = lineY();
      const main = target.closest<HTMLElement>(".main");
      if (main && (y < 70 || y > window.innerHeight - 30)) {
        main.scrollTop += y - (y < 70 ? 120 : window.innerHeight - 80);
        y = lineY();
      }
      const rect = target.getBoundingClientRect();
      const x = Math.min(rect.right - 2, Math.max(rect.left + 2, xCoord));
      const r = caretFromPoint(x, y);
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
        const x = desiredCaretX.current ?? (caretRect() ?? el.getBoundingClientRect()).left;
        desiredCaretX.current = x;
        const p = editableNeighbor(-1);
        e.preventDefault();
        if (p) focusAtVisualX(refs.current.get(p.id)!, x, -1);
        else if (titleRef.current) focusAtVisualX(titleRef.current, x, -1);
      }
    }
    if (e.key === "ArrowDown" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (onBoundaryLine(el, 1)) {
        const x = desiredCaretX.current ?? (caretRect() ?? el.getBoundingClientRect()).left;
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
              const firstEditable = blocks.find((b) => !hasNoCaret(b));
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
          // Tables, boards, images and dividers have no text line of their own, so two in a row
          // (or one at the top of the page) would leave nowhere to put the caret.
          const noText = hasNoCaret(b);
          const gapAbove = noText && (i === 0 || hasNoCaret(blocks[i - 1]));
          return (
            <Fragment key={b.id}>
            {gapAbove && (
              <button className="block-gap" title="Add text here" onClick={() => insertAfter(i - 1, newBlock())}>
                <span>+ Add text</span>
              </button>
            )}
            <div
              data-block-id={b.id}
              onKeyDownCapture={(e) => {
                // ⌘Enter / Ctrl+Enter leaves a table, board or image and starts a line below it.
                if (!noText || e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
                if (!e.currentTarget.contains(e.target as Node)) return; // card dialog
                e.preventDefault();
                e.stopPropagation();
                insertAfter(i, newBlock());
              }}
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
              ) : b.type === "excalidraw" ? (
                <DrawingBlock
                  meta={b.meta}
                  startOpen={openDrawing.current === b.id}
                  onOpened={() => (openDrawing.current = null)}
                  onChange={(meta) => update(b.id, { meta })}
                />
              ) : b.type === "kanban" ? (
                <KanbanBlock meta={b.meta} onChange={(meta) => update(b.id, { meta })} />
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
                      onKeyDown={(e) => onKeyDown(e, b, i)} onPaste={(e) => onPaste(e, b)}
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
                    onKeyDown={(e) => onKeyDown(e, b, i)} onPaste={(e) => onPaste(e, b)}
                  />
                  <span
                    className="calc-result"
                    title="Click to copy result"
                    onClick={() => {
                      const r = evalMath(htmlToText(b.text));
                      if (r !== null) navigator.clipboard.writeText(String(r));
                    }}
                  >
                    {formatMathResult(htmlToText(b.text))}
                  </span>
                </div>
              ) : b.type === "pomodoro" ? (
                <PomodoroBlock
                  block={b}
                  elRef={(el) => (el ? refs.current.set(b.id, el) : refs.current.delete(b.id))}
                  onText={(t, el) => onText(b, i, t, el)}
                  onKeyDown={(e) => onKeyDown(e, b, i)}
                  onPaste={(e) => onPaste(e, b)}
                />
              ) : b.type === "habit" ? (
                <HabitBlock
                  block={b}
                  onPaste={(e) => onPaste(e, b)}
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
                    onKeyDown={(e) => onKeyDown(e, b, i)} onPaste={(e) => onPaste(e, b)}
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
                    onKeyDown={(e) => onKeyDown(e, b, i)} onPaste={(e) => onPaste(e, b)}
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
                <div
                  className="slash-menu"
                  style={
                    menuPos.flipUp
                      ? { top: "auto", bottom: "100%", marginBottom: 4, maxHeight: menuPos.maxH }
                      : { maxHeight: menuPos.maxH }
                  }
                >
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
                          onMouseMove={() => {
                            if (Date.now() - lastMenuKeyNavRef.current > 150 && menu.index !== mi) {
                              setMenu({ ...menu, index: mi });
                            }
                          }}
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
            </Fragment>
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
            {/* In a table cell this would convert, and so destroy, the whole table. */}
            {!selMenu.tablePos && (
              <>
                <button
                  className={`turn-btn ${turnMenu === "sel" ? "active" : ""}`}
                  title="Turn into"
                  onClick={() => setTurnMenu((t) => (t === "sel" ? null : "sel"))}
                >
                  <span>{curLabel}</span>
                  <span className="turn-caret">▾</span>
                </button>
                <span className="sel-sep" />
              </>
            )}
            {curBlock?.type !== "secret" && (
              <>
                <button
                  className="turn-btn"
                  title="Ask AI about the selection"
                  onClick={() => {
                    onAskAi({ blockIds: [selMenu.blockId], text: selMenu.text, preview: selMenu.text });
                    setSelMenu(null);
                  }}
                >
                  <IconSpark /> <span>Ask AI</span>
                </button>
                <span className="sel-sep" />
              </>
            )}
            <button title="Bold (⌘B)" onClick={() => applyFormat("bold")}><b>B</b></button>
            <button title="Italic (⌘I)" onClick={() => applyFormat("italic")}><i>I</i></button>
            <button title="Underline (⌘U)" onClick={() => applyFormat("underline")}><u>U</u></button>
            <button title="Strikethrough" onClick={() => applyFormat("strikeThrough")}><s>S</s></button>
            <button title="Inline code" onClick={() => applyFormat("code")}>&lt;/&gt;</button>
            <span className="sel-sep" />
            <button
              className={selSub === "color" ? "active" : ""}
              title="Text & Background Color"
              onClick={() => {
                setTurnMenu(null);
                setSelSub((s) => (s === "color" ? null : "color"));
              }}
            >
              ◐
            </button>
            <button
              className={`turn-btn ${selSub === "font" ? "active" : ""}`}
              title="Font family"
              onClick={() => {
                setTurnMenu(null);
                setSelSub((s) => (s === "font" ? null : "font"));
              }}
            >
              <span>Aa</span>
              <span className="turn-caret">▾</span>
            </button>
            <span className="sel-sep" />
            <button
              title="Copy selected text"
              onClick={() => {
                navigator.clipboard.writeText(selMenu.text);
                setSelMenu(null);
                setSelSub(null);
                setTurnMenu(null);
              }}
            >
              Copy
            </button>
            {selSub === "color" && (() => {
              const curTextNorm = normColor(selMenu.color);
              const curBgNorm = normColor(selMenu.bg);
              const isPresetText = !curTextNorm || TABLE_TEXT_COLORS.some((c) => normColor(c.value) === curTextNorm);
              const isPresetBg = !curBgNorm || TABLE_BG_COLORS.some((c) => normColor(c.value) === curBgNorm);
              return (
                <div className="sel-sub-pop" onMouseDown={(e) => e.stopPropagation()}>
                  <div className="table-pop-label">Text color</div>
                  <div className="table-swatches">
                    {TABLE_TEXT_COLORS.map((c) => {
                      const active = (!curTextNorm && !c.value) || (!!c.value && curTextNorm === normColor(c.value));
                      return (
                        <button
                          key={c.id}
                          title={c.label}
                          className={`swatch ${active ? "active" : ""}`}
                          style={{ color: c.value || "var(--text)" }}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => applyInlineColor("color", c.value)}
                        >
                          A
                        </button>
                      );
                    })}
                    <label
                      className={`swatch custom-color-swatch ${!isPresetText ? "active" : ""}`}
                      title="Custom text color"
                    >
                      <span>+</span>
                      <input
                        type="color"
                        defaultValue="#ffffff"
                        onChange={(e) => applyInlineColor("color", e.target.value)}
                      />
                    </label>
                  </div>
                  <div className="table-pop-label">Background</div>
                  <div className="table-swatches">
                    {TABLE_BG_COLORS.map((c) => {
                      const active = (!curBgNorm && !c.value) || (!!c.value && curBgNorm === normColor(c.value));
                      return (
                        <button
                          key={c.id}
                          title={c.label}
                          className={`swatch bg-swatch ${active ? "active" : ""}`}
                          style={{ backgroundColor: c.value || "transparent" }}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => applyInlineColor("bg", c.value)}
                        >
                          {!c.value ? "∅" : null}
                        </button>
                      );
                    })}
                    <label
                      className={`swatch custom-color-swatch ${!isPresetBg ? "active" : ""}`}
                      title="Custom background color"
                    >
                      <span>+</span>
                      <input
                        type="color"
                        defaultValue="#2383e2"
                        onChange={(e) => applyInlineColor("bg", e.target.value)}
                      />
                    </label>
                  </div>
                </div>
              );
            })()}
            {selSub === "font" && (() => {
              const normFont = (f?: string) => (f || "").replace(/['"\s]+/g, "").toLowerCase();
              const curFontNorm = normFont(selMenu.font);
              const isFontActive = (val: string) => {
                if (!val) return !curFontNorm;
                const first = normFont(val.split(",")[0]);
                return !!curFontNorm && (curFontNorm === normFont(val) || curFontNorm.startsWith(first));
              };
              const addAndApplyFont = () => {
                const parsed = parseFontInput(newFontInput);
                if (!parsed) return;
                loadFontEntry(parsed);
                const next = [
                  ...customFonts.filter((x) => x.name.toLowerCase() !== parsed.name.toLowerCase()),
                  parsed,
                ];
                setCustomFonts(next);
                localStorage.setItem("notetion.customFonts", JSON.stringify(next));
                applyInlineFont(`"${parsed.name}", sans-serif`);
                setNewFontInput("");
                setSelSub(null);
              };
              const removeCustomFont = (name: string) => {
                const next = customFonts.filter((x) => x.name !== name);
                setCustomFonts(next);
                localStorage.setItem("notetion.customFonts", JSON.stringify(next));
              };
              return (
                <div className="sel-sub-pop font-pop" onMouseDown={(e) => e.stopPropagation()}>
                  <div className="table-pop-label">Font family</div>
                  <div className="font-list">
                    {PRESET_FONTS.map((f) => {
                      const active = isFontActive(f.value);
                      return (
                        <button
                          key={f.label}
                          className={`font-item ${active ? "active" : ""}`}
                          style={{ fontFamily: f.value || "inherit" }}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            applyInlineFont(f.value);
                            setSelSub(null);
                          }}
                        >
                          <span>{f.label}</span>
                          {active && <span className="font-check">✓</span>}
                        </button>
                      );
                    })}
                    {customFonts.map((cf) => {
                      const cfVal = `"${cf.name}", sans-serif`;
                      const active = isFontActive(cfVal);
                      return (
                        <div key={cf.name} className="font-custom-row">
                          <button
                            className={`font-item ${active ? "active" : ""}`}
                            style={{ fontFamily: cfVal }}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              loadFontEntry(cf);
                              applyInlineFont(cfVal);
                              setSelSub(null);
                            }}
                          >
                            <span>{cf.name}</span>
                            {active && <span className="font-check">✓</span>}
                          </button>
                          <button
                            className="ghost danger font-del"
                            title="Remove font"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => removeCustomFont(cf.name)}
                          >
                            ×
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  <div className="font-add-row">
                    <input
                      className="emoji-search"
                      placeholder="Paste Google Font / CSS / .woff2 URL…"
                      value={newFontInput}
                      onChange={(e) => setNewFontInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addAndApplyFont();
                        }
                      }}
                    />
                    <button
                      className="ghost"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={addAndApplyFont}
                    >
                      Add
                    </button>
                  </div>
                </div>
              );
            })()}
            {turnMenu === "sel" && curBlock && !selMenu.tablePos && (
              <div className="slash-menu turn-dropdown">
                {BLOCK_TYPES.filter((t) => t.id !== "now" && t.id !== "ai").map((t, mi, arr) => {
                  const prevGroup = mi > 0 ? arr[mi - 1].group : null;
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
          <button className="turn-btn" title={`Add the selected blocks to the AI chat (${MOD}J)`} onClick={askAboutSelection}>
            <IconSpark /> <span>Ask AI</span>
          </button>
          <span className="sel-sep" />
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
                  return b.type === "code" ? b.text : htmlToText(b.text);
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
              {BLOCK_TYPES.filter((t) => t.id !== "now" && t.id !== "ai" && t.id !== "mermaid" && !NON_TEXT_TYPES.includes(t.id)).map((t, mi, arr) => {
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
                                  text: convertText(x.text, x.type, targetType),
                                  checked: targetType === "todo" ? false : targetType === "toggle" ? true : undefined,
                                  meta:
                                    targetType === "habit"
                                      ? JSON.stringify([false, false, false, false, false, false, false])
                                      : targetType === "progress"
                                        ? "50"
                                        : targetType === "code"
                                          ? JSON.stringify({ lang: "javascript", theme: "dark" })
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
                <label className="swatch custom-color-swatch" title="Custom text color">
                  <span>+</span>
                  <input
                    type="color"
                    defaultValue="#ffffff"
                    onChange={(e) =>
                      setBlocks((bs) =>
                        bs.map((x) => (selectedIds.has(x.id) ? { ...x, color: e.target.value } : x)),
                      )
                    }
                  />
                </label>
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
                <label className="swatch custom-color-swatch" title="Custom background color">
                  <span>+</span>
                  <input
                    type="color"
                    defaultValue="#2383e2"
                    onChange={(e) =>
                      setBlocks((bs) =>
                        bs.map((x) => (selectedIds.has(x.id) ? { ...x, bg: e.target.value } : x)),
                      )
                    }
                  />
                </label>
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
                  <label className="swatch custom-color-swatch" title="Custom text color">
                    <span>+</span>
                    <input
                      type="color"
                      value={mb.color || "#ffffff"}
                      onChange={(e) => update(mb.id, { color: e.target.value })}
                    />
                  </label>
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
                  <label className="swatch custom-color-swatch" title="Custom background color">
                    <span>+</span>
                    <input
                      type="color"
                      value={mb.bg?.startsWith("#") ? mb.bg : "#2383e2"}
                      onChange={(e) => update(mb.id, { bg: e.target.value })}
                    />
                  </label>
                </div>
              </div>
            )}
            <button className="block-menu-item" onClick={() => duplicateBlock(mb.id)}>
              <span className="bm-icon">⧉</span>
              <span>Duplicate</span>
              <span className="bm-kbd">{MOD}D</span>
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
function imageMeta(json?: string): { src: string; width?: number; caption: string } {
  try {
    const p = JSON.parse(json || "{}");
    return {
      src: typeof p.src === "string" ? p.src : "",
      width: typeof p.width === "number" ? p.width : undefined,
      caption: typeof p.caption === "string" ? p.caption : "",
    };
  } catch {
    return { src: "", caption: "" };
  }
}

// Handle name -> which way it pulls: [horizontal, vertical]
const RESIZE_HANDLES: Record<string, [number, number]> = {
  n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0], nw: [-1, -1], ne: [1, -1], sw: [-1, 1], se: [1, 1],
};

function ImageBlock({ block, onChange }: { block: Block; onChange: (meta: string) => void }) {
  const meta = useMemo(() => imageMeta(block.meta), [block.meta]);
  const [tab, setTab] = useState<"upload" | "url">("upload");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [liveW, setLiveW] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const latest = useRef({ meta, onChange });
  latest.current = { meta, onChange };

  const save = (patch: Partial<typeof meta>) =>
    latest.current.onChange(JSON.stringify({ ...latest.current.meta, ...patch }));

  // A new image arrived: by upload, link, paste or drop. (Watching src would miss the same image again.)
  useEffect(() => {
    setReplacing(false);
    setError("");
  }, [block]);

  const upload = async (file: File) => {
    setError("");
    try {
      save({ src: await imageFileToSrc(file) });
      setReplacing(false);
    } catch {
      setError(`Couldn't open "${file.name}" as an image.`);
    }
  };
  const embed = () => {
    if (!url.trim()) return;
    save({ src: url.trim() });
    setReplacing(false);
  };

  // Every side and corner resizes; the proportions stay the same, so images never look stretched.
  const startResize = (e: React.PointerEvent<HTMLElement>, [sx, sy]: [number, number]) => {
    if (e.button !== 0 || !imgRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const { width: w, height: h } = imgRef.current.getBoundingClientRect();
    if (!w || !h) return;
    const maxW = imgRef.current.closest(".image-block")!.clientWidth;
    const minW = Math.min(60, w);
    const { clientX, clientY } = e;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    let width: number | null = null;
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - clientX) * sx;
      const dy = (ev.clientY - clientY) * sy;
      const grow = sx && sy ? (w * (dx * w + dy * h)) / (w * w + h * h) : sx ? dx : (dy * w) / h;
      width = Math.round(Math.max(minW, Math.min(maxW, w + grow)));
      setLiveW(width);
    };
    const onEnd = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("lostpointercapture", onEnd);
      setLiveW(null);
      if (width !== null) save({ width });
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("lostpointercapture", onEnd);
  };

  if (!meta.src || replacing) {
    return (
      <div className="image-placeholder" tabIndex={0}>
        <div className="image-ph-tabs">
          <button className={tab === "upload" ? "active" : ""} onClick={() => setTab("upload")}>Upload</button>
          <button className={tab === "url" ? "active" : ""} onClick={() => setTab("url")}>Embed link</button>
          {replacing && <button className="image-ph-cancel" onClick={() => setReplacing(false)}>Cancel</button>}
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
                e.target.value = ""; // so the same file can be chosen again
                if (f) upload(f);
              }}
            />
            <button className="primary" onClick={() => fileRef.current?.click()}>Choose an image</button>
            <span className="muted">or paste ({MOD}V) or drop an image here</span>
          </div>
        ) : (
          <div className="image-ph-url">
            <input
              className="emoji-search"
              placeholder="Paste the image link (https://...)"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") embed(); }}
            />
            <button className="primary" onClick={embed}>Embed</button>
          </div>
        )}
        {error && <div className="image-ph-error">{error}</div>}
      </div>
    );
  }

  const displayW = liveW ?? meta.width;
  return (
    <div className="image-block">
      <div className={`image-frame ${liveW ? "resizing" : ""}`} style={displayW ? { width: `${displayW}px` } : undefined}>
        <img ref={imgRef} src={meta.src} alt={meta.caption || "Image"} draggable={false} />
        {Object.entries(RESIZE_HANDLES).map(([name, dir]) => (
          <span key={name} className={`img-resizer ${name}`} title="Drag to resize" onPointerDown={(e) => startResize(e, dir)} />
        ))}
        <button className="img-replace" title="Replace image" onClick={() => setReplacing(true)}>Replace</button>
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
  const cleaned = expr.replace(/,/g, "").replace(/(\d+(?:\.\d+)?|\.\d+)\s*%/g, "($1/100)").replace(/%/g, "*0.01 ").trim();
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
  const cellMenuRef = useRef<HTMLDivElement | null>(null);
  const lastCellKeyNavRef = useRef(0);
  const colRefs = useRef<(HTMLTableCellElement | null)[]>([]);
  const cellRefs = useRef<(HTMLDivElement | null)[][]>([]);
  const [cellMenu, setCellMenu] = useState<{
    ri: number;
    ci: number;
    query: string;
    index: number;
    x: number;
    y: number;
    flipUp?: boolean;
  } | null>(null);

  const CELL_COMMANDS = BLOCK_TYPES.filter(
    (t) => t.group === "Basic" ? !["table", "image", "toggle"].includes(t.id) : t.id === "now"
  );
  const cellMenuItems = cellMenu
    ? CELL_COMMANDS.filter(
        (t) =>
          t.label.toLowerCase().includes(cellMenu.query) ||
          t.id.includes(cellMenu.query) ||
          t.group.toLowerCase().includes(cellMenu.query)
      )
    : [];

  useEffect(() => {
    if (!cellMenu) return;
    const onDown = (e: MouseEvent) => {
      if (cellMenuRef.current && !cellMenuRef.current.contains(e.target as Node)) {
        setCellMenu(null);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [cellMenu]);

  useLayoutEffect(() => {
    if (!cellMenu) return;
    const updateCellMenuPos = (e?: Event) => {
      if (e && e.target === cellMenuRef.current) return;
      const el = cellRefs.current[cellMenu.ri]?.[cellMenu.ci];
      if (!el) return;
      const sel = window.getSelection();
      let rect = el.getBoundingClientRect();
      if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
        const r = sel.getRangeAt(0).cloneRange();
        r.collapse(true);
        rect = r.getClientRects()[0] ?? rect;
      }
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const spaceAbove = rect.top - 12;
      const flipUp = spaceBelow < 320 && spaceAbove > spaceBelow;
      const nextX = Math.min(rect.left, window.innerWidth - 290);
      const nextY = flipUp ? Math.max(12, rect.top - 6) : rect.bottom + 6;
      setCellMenu((prev) =>
        prev && prev.x === nextX && prev.y === nextY && prev.flipUp === flipUp
          ? prev
          : prev
            ? { ...prev, x: nextX, y: nextY, flipUp }
            : prev
      );
    };
    window.addEventListener("scroll", updateCellMenuPos, { capture: true, passive: true });
    window.addEventListener("resize", updateCellMenuPos, { passive: true });
    return () => {
      window.removeEventListener("scroll", updateCellMenuPos, { capture: true });
      window.removeEventListener("resize", updateCellMenuPos);
    };
  }, [cellMenu?.ri, cellMenu?.ci]);

  const applyCellCommand = (cmdId: MenuId) => {
    if (!cellMenu) return;
    const { ri, ci, query } = cellMenu;
    const el = cellRefs.current[ri]?.[ci];
    setCellMenu(null);
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    let range = sel.getRangeAt(0).cloneRange();
    if (!el.contains(range.startContainer)) {
      range.selectNodeContents(el);
      range.collapse(false);
    }
    const delLen = query.length + 1;
    if (range.startContainer.nodeType === Node.TEXT_NODE && range.startOffset >= delLen) {
      range.setStart(range.startContainer, range.startOffset - delLen);
      range.deleteContents();
    }

    const placeAfter = (node: Node) => {
      const r = document.createRange();
      r.setStartAfter(node);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    };
    const placeInsideEnd = (node: HTMLElement) => {
      const r = document.createRange();
      r.selectNodeContents(node);
      r.collapse(false);
      sel.removeAllRanges();
      sel.addRange(r);
    };

    const createTodoBox = () => {
      const span = document.createElement("span");
      span.className = "cell-todo";
      span.contentEditable = "false";
      span.dataset.checked = "0";
      span.textContent = "☐";
      return span;
    };

    if (cmdId === "p") {
      // Just remove /query
    } else if (cmdId === "todo") {
      const box = createTodoBox();
      const space = document.createTextNode(" ");
      range.insertNode(space);
      range.insertNode(box);
      placeAfter(space);
    } else if (cmdId === "bullet" || cmdId === "number" || cmdId === "now") {
      const prefix =
        cmdId === "bullet"
          ? "• "
          : cmdId === "number"
            ? "1. "
            : new Date().toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
      const tn = document.createTextNode(prefix);
      range.insertNode(tn);
      placeAfter(tn);
    } else if (cmdId === "code") {
      const code = document.createElement("code");
      code.className = "inline-code";
      code.textContent = "code";
      range.insertNode(code);
      const r = document.createRange();
      r.selectNodeContents(code);
      sel.removeAllRanges();
      sel.addRange(r);
    } else if (cmdId === "divider") {
      const hr = document.createElement("hr");
      hr.className = "cell-divider";
      range.insertNode(hr);
      placeAfter(hr);
    } else if (cmdId === "h1" || cmdId === "h2" || cmdId === "h3" || cmdId === "quote" || cmdId === "callout" || cmdId === "warning") {
      const box = document.createElement("div");
      box.className = `cell-${cmdId}`;
      box.textContent =
        cmdId === "h1"
          ? "Heading 1"
          : cmdId === "h2"
            ? "Heading 2"
            : cmdId === "h3"
              ? "Heading 3"
              : cmdId === "quote"
                ? "Quote"
                : cmdId === "callout"
                  ? "💡 Callout"
                  : "⚠️ Warning";
      range.insertNode(box);
      placeInsideEnd(box);
    }

    setCell(ri, ci, readHtml(el));
  };

  const textBeforeCaret = (el: HTMLElement, r: Range): string => {
    const before = document.createRange();
    before.selectNodeContents(el);
    before.setEnd(r.startContainer, r.startOffset);
    return fragToText(before.cloneContents());
  };

  const textAfterCaret = (el: HTMLElement, r: Range): string => {
    const after = document.createRange();
    after.selectNodeContents(el);
    after.setStart(r.endContainer, r.endOffset);
    return fragToText(after.cloneContents()).replace(/\n$/, "");
  };

  const onCellInput = (ri: number, ci: number, val: string, el: HTMLDivElement) => {
    setCell(ri, ci, val);
    if (ri === 0) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
      const r = sel.getRangeAt(0).cloneRange();
      r.collapse(true);
      const beforeText = textBeforeCaret(el, r);
      const lastLine = beforeText.split("\n").pop() ?? "";
      const m = lastLine.match(/(?:^|\s)\/([a-z0-9]*)$/i);
      if (m) {
        const rect = r.getClientRects()[0] ?? el.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom - 12;
        const spaceAbove = rect.top - 12;
        const flipUp = spaceBelow < 320 && spaceAbove > spaceBelow;
        setCellMenu({
          ri,
          ci,
          query: m[1].toLowerCase(),
          index: 0,
          x: Math.min(rect.left, window.innerWidth - 290),
          y: flipUp ? Math.max(12, rect.top - 6) : rect.bottom + 6,
          flipUp,
        });
        return;
      }
    }
    if (cellMenu && cellMenu.ri === ri && cellMenu.ci === ci) {
      setCellMenu(null);
    }
  };

  const isCaretAtStart = (el: HTMLElement): boolean => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const r = sel.getRangeAt(0);
    if (!el.contains(r.startContainer)) return false;
    const before = document.createRange();
    before.selectNodeContents(el);
    before.setEnd(r.startContainer, r.startOffset);
    return (
      before.toString().replace(/\u200B/g, "").length === 0 &&
      before.cloneContents().querySelectorAll("br, hr, img").length === 0
    );
  };

  const isCaretAtEnd = (el: HTMLElement): boolean => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const r = sel.getRangeAt(0);
    if (!el.contains(r.endContainer)) return false;
    const after = document.createRange();
    after.selectNodeContents(el);
    after.setStart(r.endContainer, r.endOffset);
    if (after.toString().replace(/\u200B/g, "").length > 0) return false;
    const frag = after.cloneContents();
    if (frag.querySelectorAll("br").length > 1) return false;
    if (frag.querySelectorAll("hr, img").length > 0) return false;
    return true;
  };

  const onCellKeyDown = (
    e: React.KeyboardEvent<HTMLDivElement>,
    ri: number,
    ci: number
  ) => {
    if (cellMenu && cellMenu.ri === ri && cellMenu.ci === ci) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        lastCellKeyNavRef.current = Date.now();
        if (cellMenuItems.length > 0) {
          setCellMenu({ ...cellMenu, index: (cellMenu.index + 1) % cellMenuItems.length });
        }
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        lastCellKeyNavRef.current = Date.now();
        if (cellMenuItems.length > 0) {
          setCellMenu({
            ...cellMenu,
            index: (cellMenu.index - 1 + cellMenuItems.length) % cellMenuItems.length,
          });
        }
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        const picked = cellMenuItems[cellMenu.index];
        if (picked) applyCellCommand(picked.id);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setCellMenu(null);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey && ri > 0) {
      const sel = window.getSelection();
      const anchorEl =
        sel && sel.rangeCount > 0
          ? sel.anchorNode instanceof HTMLElement
            ? sel.anchorNode
            : sel.anchorNode?.parentElement
          : null;
      const styledBox = anchorEl?.closest(
        ".cell-h1, .cell-h2, .cell-h3, .cell-quote, .cell-callout, .cell-warning"
      ) as HTMLElement | null;
      if (styledBox && e.currentTarget.contains(styledBox)) {
        e.preventDefault();
        e.stopPropagation();
        const nextDiv = document.createElement("div");
        nextDiv.innerHTML = "<br>";
        styledBox.after(nextDiv);
        const r = document.createRange();
        r.setStart(nextDiv, 0);
        r.collapse(true);
        sel!.removeAllRanges();
        sel!.addRange(r);
        setCell(ri, ci, readHtml(e.currentTarget));
        return;
      }

      if (sel && sel.rangeCount > 0 && e.currentTarget.contains(sel.anchorNode)) {
        const r = sel.getRangeAt(0).cloneRange();
        r.collapse(true);
        const beforeText = textBeforeCaret(e.currentTarget, r);
        const currentLine = beforeText.split("\n").pop() ?? "";
        const bulletMatch = currentLine.match(/^([•-])\s(.*)$/);
        const numMatch = currentLine.match(/^(\d+)\.\s(.*)$/);
        const todoMatch = currentLine.match(/^([☐☑])\s(.*)$/);
        const match = bulletMatch || numMatch || todoMatch;
        if (match) {
          e.preventDefault();
          e.stopPropagation();
          const rest = match[2];
          const prefixLen = currentLine.length - rest.length;
          if (rest.trim() === "") {
            const lineEl =
              r.startContainer instanceof HTMLElement
                ? r.startContainer
                : r.startContainer.parentElement;
            const todoEl = lineEl?.querySelector(".cell-todo:last-of-type");
            if (todoMatch && todoEl && e.currentTarget.contains(todoEl)) {
              const afterTodo = todoEl.nextSibling;
              if (afterTodo?.nodeType === Node.TEXT_NODE && afterTodo.textContent === " ") {
                afterTodo.remove();
              }
              todoEl.remove();
            } else if (
              r.startContainer.nodeType === Node.TEXT_NODE &&
              r.startOffset >= prefixLen
            ) {
              const delRange = document.createRange();
              delRange.setStart(r.startContainer, r.startOffset - prefixLen);
              delRange.setEnd(r.startContainer, r.startOffset);
              delRange.deleteContents();
            }
          } else if (todoMatch) {
            document.execCommand("insertParagraph");
            const curSel = window.getSelection();
            if (curSel && curSel.rangeCount > 0) {
              const nr = curSel.getRangeAt(0);
              const box = document.createElement("span");
              box.className = "cell-todo";
              box.contentEditable = "false";
              box.dataset.checked = "0";
              box.textContent = "☐";
              const space = document.createTextNode(" ");
              nr.insertNode(space);
              nr.insertNode(box);
              const after = document.createRange();
              after.setStartAfter(space);
              after.collapse(true);
              curSel.removeAllRanges();
              curSel.addRange(after);
            }
          } else {
            const nextPrefix = bulletMatch
              ? `${bulletMatch[1]} `
              : `${Number(numMatch![1]) + 1}. `;
            document.execCommand("insertParagraph");
            document.execCommand("insertText", false, nextPrefix);
          }
          setCell(ri, ci, readHtml(e.currentTarget));
          return;
        }
      }
    }

    if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
    const el = e.currentTarget;
    const text = readText(el);
    const offset = caretOffset(el);
    const colCount = data.rows[0]?.length ?? 0;

    if (e.key === "ArrowLeft") {
      if (isCaretAtStart(el) && ci > 0) {
        e.preventDefault();
        e.stopPropagation();
        const target = cellRefs.current[ri]?.[ci - 1];
        if (target) setCaret(target, readText(target).length);
      }
      return;
    }

    if (e.key === "ArrowRight") {
      if (isCaretAtEnd(el) && ci < colCount - 1) {
        e.preventDefault();
        e.stopPropagation();
        const target = cellRefs.current[ri]?.[ci + 1];
        if (target) setCaret(target, 0);
      }
      return;
    }

    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const sel = window.getSelection();
      let atBoundary = text.length === 0;
      if (!atBoundary && sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0).cloneRange();
        range.collapse(true);
        const hasLineOnSide =
          e.key === "ArrowUp"
            ? textBeforeCaret(el, range).includes("\n")
            : textAfterCaret(el, range).includes("\n");
        if (!hasLineOnSide) {
          const rects = range.getClientRects();
          const rect = rects[0] ?? range.getBoundingClientRect();
          const elRect = el.getBoundingClientRect();
          const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 20;
          if (rect.height === 0 && rect.top === 0) {
            atBoundary =
              e.key === "ArrowUp" ? isCaretAtStart(el) : isCaretAtEnd(el);
          } else if (e.key === "ArrowUp") {
            atBoundary = rect.top <= elRect.top + lineHeight * 0.75;
          } else {
            atBoundary = rect.bottom >= elRect.bottom - lineHeight * 0.75;
          }
        }
      }
      if (!atBoundary) return;

      e.preventDefault();
      e.stopPropagation();
      const targetRow = e.key === "ArrowUp" ? ri - 1 : ri + 1;
      const target = cellRefs.current[targetRow]?.[ci];
      if (!target) return;

      let caretX = el.getBoundingClientRect().left + 6;
      if (sel && sel.rangeCount > 0) {
        const cr = sel.getRangeAt(0).cloneRange();
        cr.collapse(true);
        const r0 = cr.getClientRects()[0] ?? cr.getBoundingClientRect();
        if (r0.height > 0 || r0.left > 0) caretX = r0.left;
      }

      target.focus({ preventScroll: true });
      const tRect = target.getBoundingClientRect();
      const hitX = Math.max(tRect.left + 2, Math.min(caretX, tRect.right - 2));
      const hitY = e.key === "ArrowUp" ? tRect.bottom - 8 : tRect.top + 8;

      let placed = false;
      const hit = caretFromPoint(hitX, hitY);
      if (hit && target.contains(hit.startContainer) && sel) {
        sel.removeAllRanges();
        sel.addRange(hit);
        placed = true;
      }
      if (!placed) {
        setCaret(target, e.key === "ArrowUp" ? readText(target).length : 0, true);
      }
    }
  };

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
                        <Editable
                          elRef={(el) => {
                            if (!cellRefs.current[ri]) cellRefs.current[ri] = [];
                            cellRefs.current[ri][ci] = el;
                          }}
                          className="table-input"
                          data-row={ri}
                          data-col={ci}
                          text={cell}
                          placeholder={ri === 0 ? "Header" : "Type '/' for commands"}
                          onText={(val, el) => onCellInput(ri, ci, val, el)}
                          onKeyDown={(e) => onCellKeyDown(e, ri, ci)}
                          onClick={(e) => {
                            const todo = (e.target as HTMLElement).closest(".cell-todo") as HTMLElement | null;
                            if (todo) {
                              e.preventDefault();
                              e.stopPropagation();
                              const next = todo.dataset.checked !== "1";
                              todo.dataset.checked = next ? "1" : "0";
                              todo.textContent = next ? "☑" : "☐";
                              todo.classList.toggle("checked", next);
                              setCell(ri, ci, readHtml(e.currentTarget));
                            }
                          }}
                        />
                        {ri === 0 && (
                          <button
                            className="table-menu-btn col-menu-btn"
                            title="Column options"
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
          {menuPop.kind !== "col" && (
            <>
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
                      menuPop.kind === "row"
                        ? setRowStyle(menuPop.index, { color: c.value })
                        : setCellStyle(menuPop.index, menuPop.col ?? 0, { color: c.value })
                    }
                  >
                    A
                  </button>
                ))}
                <label className="swatch custom-color-swatch" title="Custom text color">
                  <span>+</span>
                  <input
                    type="color"
                    value={activeStyle?.color || "#ffffff"}
                    onChange={(e) =>
                      menuPop.kind === "row"
                        ? setRowStyle(menuPop.index, { color: e.target.value })
                        : setCellStyle(menuPop.index, menuPop.col ?? 0, { color: e.target.value })
                    }
                  />
                </label>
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
                      menuPop.kind === "row"
                        ? setRowStyle(menuPop.index, { bg: c.value })
                        : setCellStyle(menuPop.index, menuPop.col ?? 0, { bg: c.value })
                    }
                  />
                ))}
                <label className="swatch custom-color-swatch" title="Custom background color">
                  <span>+</span>
                  <input
                    type="color"
                    value={activeStyle?.bg?.startsWith("#") ? activeStyle.bg : "#2383e2"}
                    onChange={(e) =>
                      menuPop.kind === "row"
                        ? setRowStyle(menuPop.index, { bg: e.target.value })
                        : setCellStyle(menuPop.index, menuPop.col ?? 0, { bg: e.target.value })
                    }
                  />
                </label>
              </div>
            </>
          )}
          {menuPop.kind === "row" && data.rows.length > 1 && (
            <button
              className="ghost danger table-pop-del"
              onClick={() => removeRow(menuPop.index)}
            >
              Delete row
            </button>
          )}
        </div>
      )}
      {cellMenu && cellMenuItems.length > 0 && (
        <div
          ref={cellMenuRef}
          className="slash-menu table-cell-slash"
          style={{
            position: "fixed",
            left: cellMenu.x,
            ...(cellMenu.flipUp
              ? {
                  top: "auto",
                  bottom: window.innerHeight - cellMenu.y,
                  maxHeight: Math.min(320, Math.max(160, cellMenu.y - 12)),
                }
              : {
                  top: cellMenu.y,
                  maxHeight: Math.min(320, Math.max(160, window.innerHeight - cellMenu.y - 12)),
                }),
          }}
        >
          <div className="menu-title">Cell commands</div>
          {cellMenuItems.map((t, mi) => (
            <div
              key={t.id}
              ref={(el) => {
                if (el && mi === cellMenu.index) {
                  el.scrollIntoView({ block: "nearest" });
                }
              }}
              className={`menu-item ${mi === cellMenu.index ? "active" : ""}`}
              onMouseMove={() => {
                if (Date.now() - lastCellKeyNavRef.current > 150 && cellMenu.index !== mi) {
                  setCellMenu({ ...cellMenu, index: mi });
                }
              }}
              onMouseDown={(e) => {
                e.preventDefault();
                applyCellCommand(t.id);
              }}
            >
              <span className="menu-icon">{t.icon}</span>
              <span>{t.label}</span>
              <span className="menu-hint">{t.hint}</span>
            </div>
          ))}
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
  "mermaid",
  "plaintext",
] as const;

type CodeView = "code" | "split" | "preview";
function parseCodeMeta(meta?: string): { lang: string; theme: string; view: CodeView } {
  let raw: Record<string, unknown> = {};
  try { raw = JSON.parse(meta || "{}") ?? {}; } catch {}
  return {
    lang: typeof raw.lang === "string" && raw.lang ? raw.lang : "javascript",
    theme: typeof raw.theme === "string" && raw.theme ? raw.theme : "dark",
    view: raw.view === "code" || raw.view === "preview" ? raw.view : "split",
  };
}

const CODE_THEMES = [
  { id: "dark", label: "Dark" },
  { id: "dracula", label: "Dracula" },
  { id: "github", label: "GitHub Light" },
  { id: "nord", label: "Nord" },
  { id: "monokai", label: "Monokai" },
  { id: "tokyo-night", label: "Tokyo Night" },
  { id: "one-dark", label: "One Dark Pro" },
  { id: "catppuccin", label: "Catppuccin Mocha" },
  { id: "solarized-dark", label: "Solarized Dark" },
  { id: "gruvbox", label: "Gruvbox Dark" },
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
  const [expanded, setExpanded] = useState(false);
  const { lang, theme, view } = useMemo(() => parseCodeMeta(props.block.meta), [props.block.meta]);
  const diagram = lang === "mermaid";
  const showCode = !diagram || view !== "preview";

  const setConfig = (patch: { lang?: string; theme?: string; view?: CodeView }) => {
    props.onMeta(JSON.stringify({ lang, theme, view, ...patch }));
  };

  return (
    <div className={`code-wrap theme-${theme} ${showCode ? "" : "preview-only"}`}>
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
        {diagram && (
          <div className="code-views" role="group" aria-label="View">
            {(["code", "split", "preview"] as const).map((v) => (
              <button key={v} className="code-copy" aria-pressed={view === v} onClick={() => setConfig({ view: v })}>
                {v === "code" ? "Code" : v === "split" ? "Split" : "Preview"}
              </button>
            ))}
          </div>
        )}
        {showCode && (
          <button
            className="code-copy"
            onClick={() => setExpanded((e) => !e)}
            title={expanded ? "Collapse code height" : "Expand full code"}
          >
            {expanded ? "Show less" : "Show full"}
          </button>
        )}
        {diagram && (
          <CopyImageButton className="code-copy" disabled={!props.block.text.trim()} make={() => mermaidToPng(props.block.text)} />
        )}
        <button
          className="code-copy code-copy-btn"
          onClick={() => {
            navigator.clipboard.writeText(props.block.text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
        >
          {copied ? "Copied!" : diagram ? "Copy code" : "Copy"}
        </button>
      </div>
      {showCode && (
      <div className={`code-editor-area ${expanded ? "" : "collapsed"}`}>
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
      )}
      {diagram && view !== "code" && <Mermaid code={props.block.text} />}
    </div>
  );
}

// ---------- Pomodoro Block ----------
function PomodoroBlock(props: {
  block: Block;
  elRef: (el: HTMLDivElement | null) => void;
  onText: (t: string, el: HTMLDivElement) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onPaste: (e: React.ClipboardEvent<HTMLDivElement>) => void;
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
        onPaste={props.onPaste}
      />
      <code className="pomo-time">{mm}:{ss}</code>
      <button className="ghost" onClick={() => { if (!running && seconds === 0) setSeconds(25 * 60); setRunning(!running); }}>{running ? "Pause" : "Start"}</button>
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
  onPaste: (e: React.ClipboardEvent<HTMLDivElement>) => void;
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
        onPaste={props.onPaste}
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
