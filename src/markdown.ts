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

const splitRow = (line: string) =>
  line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/)
    .map((c) => inlineMdToHtml(c.trim().replace(/\\\|/g, "|")));

export function markdownToBlocks(md: string): Block[] {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  const add = (type: BlockType, text = "", extra: Partial<Block> = {}) =>
    out.push({ ...newBlock(type, inlineMdToHtml(text)), ...extra });

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    let m: RegExpMatchArray | null;

    if ((m = line.match(/^\s*(`{3,}|~{3,})\s*([\w+#-]*)/))) {
      const fence = m[1];
      const body: string[] = [];
      while (++i < lines.length && !(lines[i].trim().startsWith(fence) && !lines[i].trim().slice(fence.length).trim())) {
        body.push(lines[i]);
      }
      const lang = m[2].toLowerCase();
      if (lang === "kanban") add("kanban", "", { meta: JSON.stringify(boardFromMarkdown(body.join("\n"))) });
      else {
        const block = newBlock("code", body.join("\n"));
        out.push({ ...block, meta: JSON.stringify({ lang: lang || "plaintext", theme: "dark" }) });
      }
      continue;
    }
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
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) { add("divider"); continue; }
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      add(`h${Math.min(3, m[1].length)}` as BlockType, m[2]);
      continue;
    }
    if ((m = line.match(/^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/))) {
      const indent = Math.min(8, Math.floor(m[1].replace(/\t/g, "  ").length / 2)) || undefined;
      const todo = m[2] ? null : m[3].match(/^\[([ xX]?)\]\s+(.*)$/);
      const pos = indent ? { indent } : {};
      if (todo) add("todo", todo[2], { checked: todo[1].toLowerCase() === "x", ...pos });
      else add(m[2] ? "number" : "bullet", m[3], pos);
      continue;
    }
    if ((m = line.match(/^>\s*\[!(\w+)\]\s*(.*)$/))) {
      let text = m[2];
      while (!text && /^>/.test(lines[i + 1] ?? "")) text = lines[++i].replace(/^>\s?/, "");
      add(/WARNING|CAUTION|IMPORTANT/i.test(m[1]) ? "warning" : "callout", text);
      continue;
    }
    if ((m = line.match(/^>\s?(.*)$/))) { add("quote", m[1]); continue; }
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
    add("p", line.trim());
  }
  return out;
}
