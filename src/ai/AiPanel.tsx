import { useEffect, useRef, useState } from "react";
import { IconSpark } from "../Icons";
import { inlineMdToHtml, sanitizeHtml } from "../richtext";
import { MOD } from "../theme";
import { Agent, ChatItem, Decision, describeError, Mode } from "./agent";
import AiSettings from "./AiSettings";
import { getApiKey } from "./key";
import { isLean } from "./lean";
import { CLAUDE_MODELS, Connection, loadProvider, loadSettings, providerOf, saveSettings } from "./providers";
import { Attachment, describeAttachments, describePage, Workspace } from "./tools";

export interface AskRequest { n: number; attach?: Attachment }

const stored = (key: string, fallback: string) => localStorage.getItem(`notetion.ai.${key}`) ?? fallback;
const store = (key: string, value: string) => localStorage.setItem(`notetion.ai.${key}`, value);

export default function AiPanel(props: {
  open: boolean;
  request: AskRequest;
  workspace: Workspace;
  currentPage: { id: string; title: string } | null;
  onOpenPage: (id: string) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [input, setInput] = useState("");
  const [attached, setAttached] = useState<Attachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<Mode>(() => (stored("mode", "act") === "plan" ? "plan" : "act"));
  const [auto, setAuto] = useState(() => stored("autoApprove", "0") === "1");
  const [spent, setSpent] = useState({ usd: 0, tokens: 0, priced: true });
  const [conn, setConn] = useState<Connection | null>(null);
  const [settings, setSettings] = useState(false);

  const live = useRef({ mode, auto, workspace: props.workspace });
  live.current = { mode, auto, workspace: props.workspace };
  const pending = useRef(new Map<string, (d: Decision) => void>());
  const abort = useRef<AbortController | null>(null);
  const agent = useRef<Agent | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const newAgent = () =>
    new Agent({
      workspace: {
        listPages: () => live.current.workspace.listPages(),
        getPage: (id) => live.current.workspace.getPage(id),
        editPage: (id, change) => live.current.workspace.editPage(id, change),
        createPage: (...args) => live.current.workspace.createPage(...args),
      },
      mode: () => live.current.mode,
      autoApprove: () => live.current.auto,
      add: (item) => setItems((xs) => [...xs, item]),
      patch: (id, patch) => setItems((xs) => xs.map((x) => (x.id === id ? ({ ...x, ...patch } as ChatItem) : x))),
      remove: (id) => setItems((xs) => xs.filter((x) => x.id !== id)),
      spend: (tokens, usd) =>
        setSpent((s) => ({ usd: s.usd + (usd ?? 0), tokens: s.tokens + tokens, priced: s.priced && usd !== undefined })),
      approve: (id, signal) =>
        new Promise((resolve) => {
          const done = (d: Decision) => {
            pending.current.delete(id);
            signal.removeEventListener("abort", onAbort);
            resolve(d);
          };
          const onAbort = () => done({ ok: false, feedback: "" });
          if (signal.aborted) return resolve({ ok: false, feedback: "" });
          signal.addEventListener("abort", onAbort);
          pending.current.set(id, done);
        }),
    });

  useEffect(() => {
    const provider = loadProvider();
    const { model, baseUrl } = loadSettings(provider);
    const connect = (apiKey: string) => setConn({ provider, model, baseUrl, apiKey });
    (providerOf(provider).key === "none" ? Promise.resolve("") : getApiKey(provider))
      .then(connect)
      .catch((e) => {
        connect("");
        setItems((xs) => [...xs, { kind: "error", id: crypto.randomUUID(), text: `Couldn't read the API key: ${describeError(e)}` }]);
      });
    return () => abort.current?.abort();
  }, []);
  const ready = !!conn && !!conn.model && (!!conn.apiKey || providerOf(conn.provider).key !== "required");
  useEffect(() => {
    if (!props.open) return;
    inputRef.current?.focus(); // `ready`: it is disabled until the key has loaded
  }, [props.request.n, props.open, ready]);
  useEffect(() => {
    const add = props.request.attach;
    if (!add) return;
    // Selecting the same blocks again replaces the earlier chip.
    setAttached((xs) => [...xs.filter((x) => x.blockIds.join() !== add.blockIds.join()), add]);
  }, [props.request.n]);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items, busy]);

  const pickModel = (model: string) => {
    if (!conn) return;
    saveSettings(conn.provider, { model, baseUrl: conn.baseUrl });
    setConn({ ...conn, model });
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy || !ready) return;
    const page = props.currentPage;
    setInput("");
    setAttached([]);
    setBusy(true);
    const ctl = new AbortController();
    abort.current = ctl;
    const selection = await describeAttachments(attached, props.workspace).catch(() => "");
    const wholePage = isLean(conn.provider) && !selection && page
      ? await describePage(page.id, props.workspace).catch(() => "")
      : "";
    const context = [
      "<context>",
      `mode: ${mode}`,
      `today: ${new Date().toDateString()}`,
      page ? `open page: ${page.id} (${JSON.stringify(page.title || "Untitled")})` : "open page: none",
      ...(selection || wholePage ? [selection || wholePage] : []),
      "</context>",
    ].join("\n");
    if (ctl.signal.aborted) {
      if (abort.current === ctl) setBusy(false);
      return;
    }
    agent.current ??= newAgent();
    try {
      await agent.current.send(text, context, conn, ctl.signal, attached.map(chipLabel));
    } finally {
      if (abort.current === ctl) setBusy(false);
    }
  };
  const reset = () => {
    abort.current?.abort();
    abort.current = null;
    agent.current = null;
    setItems([]);
    setSpent({ usd: 0, tokens: 0, priced: true });
    setBusy(false);
    setAttached([]);
  };

  const setup = !!conn && (settings || !ready);
  const modelChoices = conn && [...new Set([
    ...(conn.provider === "anthropic" && !conn.baseUrl ? CLAUDE_MODELS.map((m) => m.id) : []),
    conn.model,
    ...loadSettings(conn.provider).recent,
  ])];
  const waiting = items.some((x) => x.kind === "tool" && x.status === "pending");

  return (
    <aside className="ai-panel" style={props.open ? undefined : { display: "none" }} aria-label="AI assistant">
      <div className="ai-head">
        <IconSpark /> <strong>AI assistant</strong>
        <span className="ai-cost" title={spent.priced ? "Estimated API cost of this chat" : "Tokens used in this chat (price unknown)"}>
          {spent.priced ? `≈ $${spent.usd.toFixed(spent.usd < 0.1 ? 4 : 2)}` : `${spent.tokens.toLocaleString()} tokens`}
        </span>
        <button className="ghost" onClick={reset} title="Start a new chat">New</button>
        <button className="ghost" onClick={() => setSettings((s) => !s)} title="Provider, key and model" aria-pressed={setup}>Settings</button>
        <button className="ghost" onClick={props.onClose} title={`Close (${MOD}J)`}>×</button>
      </div>

      {setup && (
        <AiSettings
          initial={conn.provider}
          onSaved={(c) => { setConn(c); setSettings(false); }}
          onCancel={ready ? () => setSettings(false) : undefined}
        />
      )}

      <div className="ai-list" ref={listRef} hidden={setup && !items.length}>
        {!items.length && (
          <div className="ai-empty">
            <p>Ask about your notes, or have them written and organised for you.</p>
            {["Summarize this page", "Turn this page into a Kanban board", "Draft a weekly plan as a new page"].map((s) => (
              <button key={s} className="ghost" onClick={() => { setInput(s); inputRef.current?.focus(); }}>{s}</button>
            ))}
          </div>
        )}
        {items.map((x) =>
          x.kind === "tool" ? (
            <ToolCard key={x.id} item={x} onDecide={(d) => pending.current.get(x.id)?.(d)} onOpen={props.onOpenPage} />
          ) : x.kind === "text" ? (
            <Reply key={x.id} text={x.text} />
          ) : (
            <div key={x.id} className={`ai-${x.kind}`}>
              {x.kind === "user" && x.attached?.map((label, i) => <div key={i} className="ai-attached">{label}</div>)}
              {x.text}
            </div>
          ),
        )}
        {busy && !waiting && <div className="ai-note ai-working">Working…</div>}
      </div>

      <div className="ai-compose" hidden={setup}>
        {attached.length > 0 && (
          <div className="ai-chips">
            {attached.map((a) => (
              <span key={a.blockIds.join()} className="ai-chip" title={a.preview}>
                <span>{chipLabel(a)}</span>
                <button className="ghost" aria-label="Remove" title="Remove" onClick={() => setAttached((xs) => xs.filter((x) => x !== a))}>×</button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={inputRef}
          rows={3}
          value={input}
          disabled={!ready}
          placeholder={mode === "plan" ? "Discuss a plan (nothing gets edited)" : attached.length ? "What should the AI do with the selection?" : "Ask or tell the AI what to change"}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
          }}
        />
        <div className="ai-controls">
          <div className="ai-mode" role="group" aria-label="Mode">
            {(["plan", "act"] as const).map((m) => (
              <button key={m} aria-pressed={mode === m} onClick={() => { setMode(m); store("mode", m); }}>
                {m === "plan" ? "Plan" : "Act"}
              </button>
            ))}
          </div>
          <select
            value={conn?.model ?? ""}
            aria-label="Model"
            title={conn ? `${providerOf(conn.provider).name}: ${conn.model}` : undefined}
            onChange={(e) => (e.target.value ? pickModel(e.target.value) : setSettings(true))}
          >
            {modelChoices?.map((m) => <option key={m} value={m}>{CLAUDE_MODELS.find((c) => c.id === m)?.label ?? m}</option>)}
            <option value="">More models…</option>
          </select>
          {busy ? (
            <button className="ai-send stop" onClick={() => abort.current?.abort()}>Stop</button>
          ) : (
            <button className="primary ai-send" disabled={!input.trim() || !ready} onClick={send}>Send</button>
          )}
        </div>
        <label className="ai-auto">
          <input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); store("autoApprove", e.target.checked ? "1" : "0"); }} />
          Auto-approve edits
        </label>
      </div>
    </aside>
  );
}

const chipLabel = (a: Attachment) => {
  const from = a.title || "Untitled";
  if (a.text) return `“${a.text.replace(/\s+/g, " ").slice(0, 40)}${a.text.length > 40 ? "…" : ""}” · ${from}`;
  return `${a.blockIds.length} block${a.blockIds.length > 1 ? "s" : ""} · ${from}`;
};

function ToolCard({ item, onDecide, onOpen }: {
  item: Extract<ChatItem, { kind: "tool" }>;
  onDecide: (d: Decision) => void;
  onOpen: (id: string) => void;
}) {
  const [feedback, setFeedback] = useState("");
  const status = { pending: "Needs approval", running: "Running…", done: "Done", rejected: "Rejected", error: "Failed" }[item.status];
  const diff = (item.before || item.after) && (
    <>
      {item.before && <pre className="ai-before">{item.before}</pre>}
      {item.after && <pre className="ai-after">{item.after}</pre>}
    </>
  );
  return (
    <div className={`ai-tool is-${item.status}`}>
      <div className="ai-tool-head">
        <span>{item.title}</span>
        {item.pageId && <button className="ghost" onClick={() => onOpen(item.pageId!)}>Open</button>}
        <span className="ai-status">{status}</span>
      </div>
      {item.detail && <div className="muted">{item.detail}</div>}
      {diff && (item.status === "pending" ? diff : <details><summary>Show change</summary>{diff}</details>)}
      {item.status === "pending" && (
        <>
          <input
            value={feedback}
            placeholder="Feedback if you reject (optional)"
            onChange={(e) => setFeedback(e.target.value)}
          />
          <div className="ai-actions">
            <button className="primary" onClick={() => onDecide({ ok: true })}>Approve</button>
            <button className="ghost danger" onClick={() => onDecide({ ok: false, feedback: feedback.trim() })}>Reject</button>
          </div>
        </>
      )}
    </div>
  );
}

/** Light Markdown for chat replies: fenced code, headings, lists and inline marks. */
function Reply({ text }: { text: string }) {
  return (
    <div className="ai-text">
      {text.split(/(```[\s\S]*?(?:```|$))/).map((part, i) => {
        if (part.startsWith("```")) return <pre key={i}>{part.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "")}</pre>;
        return part.split("\n").filter((l) => l.trim()).map((line, j) => {
          const heading = line.match(/^#{1,6}\s+(.*)$/);
          const bullet = line.match(/^(\s*)[-*]\s+(.*)$/);
          const html = sanitizeHtml(inlineMdToHtml(heading?.[1] ?? bullet?.[2] ?? line));
          return (
            <div
              key={`${i}-${j}`}
              className={heading ? "ai-h" : bullet ? "ai-li" : undefined}
              style={bullet ? { marginLeft: bullet[1].length * 6 } : undefined}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
        });
      })}
    </div>
  );
}
