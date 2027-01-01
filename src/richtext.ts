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
  "A B STRONG I EM U S STRIKE DEL CODE MARK SUB SUP SPAN FONT BR DIV P HR".split(" "),
);
const ATTRS = new Set(["class", "color", "face", "data-checked"]);
const SAFE_HREF = /^(?:https?:\/\/|mailto:)/i;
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
    if (tag === "A") {
      const href = el.getAttribute("href")?.trim() ?? "";
      if (!SAFE_HREF.test(href)) {
        el.replaceWith(...Array.from(el.childNodes));
        continue;
      }
    }
    const styles = STYLES.map((p) => [p, el.style.getPropertyValue(p)] as const).filter(
      ([, v]) => v && !/url\s*\(/i.test(v),
    );
    for (const a of Array.from(el.attributes)) {
      const todoLock = a.name === "contenteditable" && a.value === "false" && el.classList.contains("cell-todo");
      const linkAttr = tag === "A" && a.name === "href";
      if (!ATTRS.has(a.name) && !todoLock && !linkAttr) el.removeAttribute(a.name);
    }
    if (tag === "A") {
      el.setAttribute("target", "_blank");
      el.setAttribute("rel", "noopener noreferrer");
    }
    styles.forEach(([p, v]) => el.style.setProperty(p, v));
  }
  return body.innerHTML;
}

// ---------- inline Markdown <-> HTML ----------
const formatInlineMarks = (t: string): string =>
  t
    .replace(/\*\*\*(\S(?:.*?\S)?)\*\*\*/g, "<b><i>$1</i></b>")
    .replace(/(^|[^\w])___(\S(?:.*?\S)?)___(?!\w)/g, "$1<b><i>$2</i></b>")
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^\w])__(\S(?:.*?\S)?)__(?!\w)/g, "$1<b>$2</b>")
    .replace(/~~(\S(?:.*?\S)?)~~/g, "<s>$1</s>")
    .replace(/==(\S(?:.*?\S)?)==/g, "<mark>$1</mark>")
    .replace(/(^|[^\w*])\*(\S(?:[^*]*?\S)?)\*(?![\w*])/g, "$1<i>$2</i>")
    .replace(/(^|[^\w])_(\S(?:[^_]*?\S)?)_(?!\w)/g, "$1<i>$2</i>");

export function inlineMdToHtml(md: string): string {
  const tokens: string[] = [];
  const stash = (html: string) => `\u0000${tokens.push(html) - 1}\u0000`;

  let s = escapeHtml(md.replace(/\u0000/g, ""))
    // Inline code spans (single or multi-backtick).
    .replace(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g, (_, ticks: string, code: string) => {
      const body = ticks.length > 1 && code.startsWith(" ") && code.endsWith(" ") && code.trim() ? code.slice(1, -1) : code;
      return stash(`<code>${body}</code>`);
    })
    // CommonMark backslash escapes of punctuation.
    .replace(/\\([\\`*_{}[\]()#+\-.!~|=])/g, (_, ch: string) => stash(ch))
    // Markdown links: [label](url "optional title")
    .replace(/(?<!!)\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+"[^"]*")?\)/g, (full, label: string, url: string) => {
      if (!SAFE_HREF.test(url)) return full;
      const safeHref = url.replace(/"/g, "&quot;");
      return stash(`<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${formatInlineMarks(label)}</a>`);
    })
    // Protect bare URLs so underscores/asterisks inside them aren't turned into italics.
    .replace(/\bhttps?:\/\/[^\s<>]+/g, (m) => {
      const trimmed = m.replace(/[*~]+$/, "");
      return stash(trimmed) + m.slice(trimmed.length);
    });

  s = formatInlineMarks(s);
  for (let pass = 0; pass < 3 && s.includes("\u0000"); pass++) {
    s = s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => tokens[Number(i)] ?? "");
  }
  return s;
}

const MARKS: Record<string, string> = {
  B: "**", STRONG: "**", I: "*", EM: "*", S: "~~", STRIKE: "~~", DEL: "~~", CODE: "`", MARK: "==",
};
export function htmlToInlineMd(html: string): string {
  const walk = (n: Node): string => {
    if (n.nodeType === Node.TEXT_NODE) return n.textContent ?? "";
    if (n.nodeName === "BR" || n.nodeName === "HR") return " ";
    const inner = Array.from(n.childNodes).map(walk).join("");
    if (n.nodeName === "A") {
      const href = (n as Element).getAttribute("href");
      return href && inner.trim() ? `[${inner.trim()}](${href})` : inner;
    }
    const mark = MARKS[n.nodeName];
    if (mark && inner.trim()) return `${mark}${inner.trim()}${mark}${/\s$/.test(inner) ? " " : ""}`;
    return n.nodeName === "DIV" || n.nodeName === "P" ? ` ${inner}` : inner;
  };
  return Array.from(parse(html).childNodes).map(walk).join("").replace(/\u00a0/g, " ").trim();
}
