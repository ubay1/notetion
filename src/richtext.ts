// Block text is stored as an HTML fragment (except code blocks, which are plain text).
// These helpers convert between the two. All parsing uses DOMParser documents, which are
// inert: unlike `div.innerHTML = …`, they never run handlers or load images.

const parse = (html: string) => new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function htmlToText(html: string): string {
  if (!/[<&\u00a0]/.test(html)) return html;
  let out = "";
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) out += n.textContent ?? "";
    else if (n.nodeName === "BR") out += "\n";
    else {
      if ((n.nodeName === "DIV" || n.nodeName === "P") && out && !out.endsWith("\n")) out += "\n";
      n.childNodes.forEach(walk);
    }
  };
  parse(html).childNodes.forEach(walk);
  return out.replace(/\u00a0/g, " ");
}

/** Remove the first `count` characters, keeping the formatting of the rest. */
export function dropLeadingText(html: string, count: number): string {
  const body = parse(html);
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let left = count;
  while (left > 0 && walker.nextNode()) {
    const node = walker.currentNode as Text;
    const cut = Math.min(left, node.length);
    node.deleteData(0, cut);
    left -= cut;
  }
  return body.textContent ? body.innerHTML : "";
}

const TAGS = new Set(
  "B STRONG I EM U S STRIKE DEL CODE MARK SUB SUP SPAN FONT BR DIV P HR".split(" "),
);
const ATTRS = new Set(["class", "color", "face", "data-checked"]);
const STYLES = [
  "color", "background-color", "font-family", "font-weight", "font-style",
  "text-decoration", "text-decoration-line",
];
// Dropped together with their contents; any other unknown tag is unwrapped.
const DROP = new Set("SCRIPT STYLE IFRAME OBJECT EMBED TEMPLATE NOSCRIPT SVG MATH TITLE TEXTAREA".split(" "));

/** Allow-list sanitizer: shared (P2P) notes and pasted text are not trusted HTML. */
export function sanitizeHtml(html: string): string {
  if (!html.includes("<")) return html;
  const body = parse(html);
  for (const el of Array.from(body.querySelectorAll<HTMLElement>("*"))) {
    const tag = el.nodeName.toUpperCase();
    if (DROP.has(tag)) {
      el.remove();
      continue;
    }
    if (!TAGS.has(tag)) {
      el.replaceWith(...Array.from(el.childNodes));
      continue;
    }
    const styles = STYLES.map((p) => [p, el.style.getPropertyValue(p)] as const).filter(
      ([, v]) => v && !/url\s*\(/i.test(v),
    );
    for (const a of Array.from(el.attributes)) {
      const todoLock = a.name === "contenteditable" && a.value === "false" && el.classList.contains("cell-todo");
      if (!ATTRS.has(a.name) && !todoLock) el.removeAttribute(a.name);
    }
    styles.forEach(([p, v]) => el.style.setProperty(p, v));
  }
  return body.innerHTML;
}

// ---------- inline Markdown <-> HTML ----------
export function inlineMdToHtml(md: string): string {
  const codes: string[] = [];
  return escapeHtml(md.replace(/\u0000/g, ""))
    .replace(/`([^`]+)`/g, (_, c: string) => `\u0000${codes.push(c) - 1}\u0000`)
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, "<b>$1</b>")
    .replace(/~~(\S(?:.*?\S)?)~~/g, "<s>$1</s>")
    .replace(/(^|[^\w*])\*(\S(?:[^*]*?\S)?)\*(?![\w*])/g, "$1<i>$2</i>")
    .replace(/(^|[^\w])_(\S(?:[^_]*?\S)?)_(?!\w)/g, "$1<i>$2</i>")
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => `<code>${codes[Number(i)]}</code>`);
}

const MARKS: Record<string, string> = {
  B: "**", STRONG: "**", I: "*", EM: "*", S: "~~", STRIKE: "~~", DEL: "~~", CODE: "`",
};
export function htmlToInlineMd(html: string): string {
  const walk = (n: Node): string => {
    if (n.nodeType === Node.TEXT_NODE) return n.textContent ?? "";
    if (n.nodeName === "BR" || n.nodeName === "HR") return " ";
    const inner = Array.from(n.childNodes).map(walk).join("");
    const mark = MARKS[n.nodeName];
    if (mark && inner.trim()) return `${mark}${inner.trim()}${mark}${/\s$/.test(inner) ? " " : ""}`;
    return n.nodeName === "DIV" || n.nodeName === "P" ? ` ${inner}` : inner;
  };
  return Array.from(parse(html).childNodes).map(walk).join("").replace(/\u00a0/g, " ").trim();
}
