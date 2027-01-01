// Block <-> Markdown conversion. This is the form in which the AI assistant reads and writes notes.
import { Block, BlockType, newBlock } from "./api";
import { boardFromMarkdown, boardToMarkdown, parseBoard } from "./board";
import { htmlToInlineMd, inlineMdToHtml } from "./richtext";

export const SECRET_PLACEHOLDER = "[secret block: contents hidden from AI]";

const json = (s?: string): any => {
  try { return JSON.parse(s || "null"); } catch { return null; }
};

export function blockToMarkdown(b: Block): string {
  const t = b.type === "code" ? b.text : htmlToInlineMd(b.text);
  const pad = "  ".repeat(b.indent ?? 0);
  switch (b.type) {
    case "h1": return `# ${t}`;
    case "h2": return `## ${t}`;
    case "h3": return `### ${t}`;
    case "bullet": return `${pad}- ${t}`;
    case "number": return `${pad}1. ${t}`;
    case "todo": return `${pad}- [${b.checked ? "x" : " "}] ${t}`;
    case "quote": return `> ${t}`;
    case "callout": return `> [!NOTE] ${t}`;
    case "warning": return `> [!WARNING] ${t}`;
    case "divider": return "---";
    case "code": return `\`\`\`${json(b.meta)?.lang ?? ""}\n${t}\n\`\`\``;
    case "kanban": return `\`\`\`kanban\n${boardToMarkdown(parseBoard(b.meta))}\n\`\`\``;
    case "image": return `![${json(b.meta)?.caption || "image"}](embedded)`;
    case "excalidraw": {
      const elements: any[] = json(b.meta)?.elements ?? [];
      const words = elements.filter((e) => typeof e?.text === "string").map((e) => e.text.replace(/\s+/g, " "));
      return `[drawing${words.length ? `, contains text: ${words.join(" | ")}` : ""}]`;
    }
    case "secret": return SECRET_PLACEHOLDER;
    case "toggle": return [`[toggle] ${t}`, ...(b.meta ? b.meta.split("\n").map((l) => `  ${l}`) : [])].join("\n");
    case "calc": return `[calc] ${t}`;
    case "pomodoro": return `[pomodoro] ${t}`;
    case "habit": return `[habit] ${t}`;
    case "progress": return `[progress ${b.meta ?? 50}%] ${t}`;
    case "table": {
      const raw = json(b.meta);
      const rows: string[][] = Array.isArray(raw) ? raw : (raw?.rows ?? []);
      const row = (r: string[]) => `| ${r.map((c) => htmlToInlineMd(c).replace(/\|/g, "\\|")).join(" | ")} |`;
      return rows.length
        ? [row(rows[0]), `|${rows[0].map(() => " --- |").join("")}`, ...rows.slice(1).map(row)].join("\n")
        : "";
    }
    default: return t;
  }
}

const LANG_ALIAS: Record<string, string> = {
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  py: "python", python3: "python",
  rs: "rust",
  golang: "go",
  htm: "html", xml: "html", svg: "html",
  scss: "css", sass: "css", less: "css",
  sh: "bash", shell: "bash", zsh: "bash", console: "bash", terminal: "bash",
  jsonc: "json", json5: "json",
  txt: "plaintext", text: "plaintext", plain: "plaintext", "": "plaintext",
};
const normLang = (raw: string) => {
  const k = raw.toLowerCase();
  return LANG_ALIAS[k] ?? k;
};

const splitRow = (line: string) =>
  line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|").split(/<br\s*\/?>/i).map(inlineMdToHtml).join("<br>"));

export function markdownToBlocks(md: string): Block[] {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let listIndents: number[] = [];
  const add = (type: BlockType, text = "", extra: Partial<Block> = {}) => {
    listIndents = [];
    out.push({ ...newBlock(type, inlineMdToHtml(text)), ...extra });
  };
  const addHtml = (type: BlockType, html: string, extra: Partial<Block> = {}) => {
    listIndents = [];
    out.push({ ...newBlock(type, html), ...extra });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    let m: RegExpMatchArray | null;

    // Fenced code blocks (``` or ~~~); ignore single-line inline code like ```foo```.
    if ((m = line.match(/^(\s*)(`{3,}|~{3,})\s*([^\s`]*)(.*)$/)) && !(m[2][0] === "`" && (m[3] + m[4]).includes("`"))) {
      listIndents = [];
      const pad = m[1];
      const fence = m[2];
      const closeRe = new RegExp(`^\\s*${fence[0]}{${fence.length},}\\s*$`);
      const body: string[] = [];
      while (++i < lines.length && !closeRe.test(lines[i])) {
        const cur = lines[i];
        body.push(pad && cur.startsWith(pad) ? cur.slice(pad.length) : cur);
      }
      const rawLang = m[3].toLowerCase();
      if (rawLang === "kanban") add("kanban", "", { meta: JSON.stringify(boardFromMarkdown(body.join("\n"))) });
      else {
        const block = newBlock("code", body.join("\n"));
        out.push({ ...block, meta: JSON.stringify({ lang: normLang(rawLang), theme: "dark" }) });
      }
      continue;
    }

    // Markdown tables.
    if (line.includes("|") && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "") && lines[i + 1].includes("|")) {
      const head = splitRow(line);
      const rows = [head];
      i++;
      while (i + 1 < lines.length && lines[i + 1].includes("|") && lines[i + 1].trim()) {
        const r = splitRow(lines[++i]);
        rows.push(head.map((_, c) => r[c] ?? ""));
      }
      add("table", "", { meta: JSON.stringify(rows) });
      continue;
    }

    // Horizontal dividers (---, ***, ___).
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { add("divider"); continue; }

    // ATX headings (# .. ######).
    if ((m = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/))) {
      const heading = m[2].replace(/\s+#+\s*$/, "").trim();
      add(`h${Math.min(3, m[1].length)}` as BlockType, heading);
      continue;
    }

    // Standalone Markdown image: ![caption](https://... or data:image/...)
    if ((m = line.match(/^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/)) && /^(?:https?:\/\/|data:image\/)/i.test(m[2])) {
      add("image", "", { meta: JSON.stringify({ src: m[2], caption: m[1].trim() }) });
      continue;
    }

    // Bulleted, numbered, and task lists (supports both 2-space and 4-space nesting).
    if ((m = line.match(/^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/))) {
      const spaces = m[1].replace(/\t/g, "  ").length;
      if (!listIndents.length && spaces > 0) {
        const lvl = Math.min(8, Math.floor(spaces / 2));
        listIndents = Array.from({ length: lvl + 1 }, (_, k) => (k === lvl ? spaces : k * 2));
      } else {
        while (listIndents.length && listIndents[listIndents.length - 1] > spaces) listIndents.pop();
        if (!listIndents.length || listIndents[listIndents.length - 1] < spaces) listIndents.push(spaces);
      }
      const indent = Math.min(8, listIndents.length - 1) || undefined;
      const todo = m[2] ? null : m[3].match(/^\[([ xX]?)\](?:\s+(.*)|$)/);
      const pos = indent ? { indent } : {};
      if (todo) out.push({ ...newBlock("todo", inlineMdToHtml(todo[2] ?? "")), checked: todo[1].toLowerCase() === "x", ...pos });
      else out.push({ ...newBlock(m[2] ? "number" : "bullet", inlineMdToHtml(m[3])), ...pos });
      continue;
    }

    // GitHub / Obsidian callouts: > [!NOTE], > [!WARNING], etc. (single or multi-line).
    if ((m = line.match(/^\s*>\s*\[!(\w+)\]\s*(.*)$/))) {
      const parts: string[] = [];
      if (m[2].trim()) parts.push(m[2].trim());
      while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1]) && !/^\s*>\s*\[!\w+\]/.test(lines[i + 1])) {
        parts.push(lines[++i].replace(/^\s*>\s?/, ""));
      }
      while (parts.length && !parts[0].trim()) parts.shift();
      while (parts.length && !parts[parts.length - 1].trim()) parts.pop();
      addHtml(/WARNING|CAUTION|IMPORTANT/i.test(m[1]) ? "warning" : "callout", parts.map(inlineMdToHtml).join("<br>"));
      continue;
    }

    // Blockquotes (joins consecutive > lines into one quote block).
    if ((m = line.match(/^\s*>\s?(.*)$/))) {
      const parts: string[] = [m[1]];
      while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1]) && !/^\s*>\s*\[!\w+\]/.test(lines[i + 1])) {
        parts.push(lines[++i].replace(/^\s*>\s?/, ""));
      }
      while (parts.length && !parts[0].trim()) parts.shift();
      while (parts.length && !parts[parts.length - 1].trim()) parts.pop();
      addHtml("quote", parts.map(inlineMdToHtml).join("<br>"));
      continue;
    }

    // Notetion custom blocks ([toggle], [calc], [pomodoro], [habit], [progress]).
    if ((m = line.match(/^\[(toggle|calc|pomodoro|habit|progress)(?:\s+(\d+)%)?\]\s*(.*)$/i))) {
      const type = m[1].toLowerCase() as BlockType;
      const extra: Partial<Block> = {};
      if (type === "toggle") {
        const body: string[] = [];
        while (/^ {2,}\S/.test(lines[i + 1] ?? "")) body.push(lines[++i].slice(2));
        extra.checked = true;
        extra.meta = body.join("\n");
      } else if (type === "progress") extra.meta = String(Math.min(100, Number(m[2] ?? 0)));
      else if (type === "habit") extra.meta = JSON.stringify(Array(7).fill(false));
      add(type, m[3], extra);
      continue;
    }

    // HTML <details><summary>...</summary>...</details> -> toggle block.
    if (/^\s*<details(?:\s[^>]*)?>/i.test(line)) {
      let end = i;
      while (end < lines.length && !/<\/details>/i.test(lines[end])) end++;
      if (end < lines.length) {
        const raw = lines.slice(i, end + 1).join("\n");
        const sum = raw.match(/<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i);
        const title = sum ? sum[1].replace(/<[^>]+>/g, "").trim() : "Details";
        const body = raw
          .replace(/^\s*<details(?:\s[^>]*)?>/i, "")
          .replace(/<\/details>\s*$/i, "")
          .replace(/<summary(?:\s[^>]*)?>[\s\S]*?<\/summary>/i, "")
          .trim();
        add("toggle", title, { checked: true, meta: body });
        i = end;
        continue;
      }
    }

    // Setext H1 (Title followed by ===).
    if (/^\s*={3,}\s*$/.test(lines[i + 1] ?? "")) {
      add("h1", line.trim());
      i++;
      continue;
    }

    add("p", line.trim());
  }
  return out;
}
