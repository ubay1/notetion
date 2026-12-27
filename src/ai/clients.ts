import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_MODELS, Connection, providerOf } from "./providers";
import { TOOL_PARAMS } from "./tools";

// The conversation is kept in Anthropic's message format. Each client translates it to its own.
export type Msg = Anthropic.Beta.BetaMessageParam;
export type ToolUse = Anthropic.Beta.BetaToolUseBlockParam;
type Content = Anthropic.Beta.BetaContentBlockParam[];

export interface Reply {
  content: Content;
  stop: "tool_use" | "end" | "refusal" | "max_tokens" | (string & {});
  /** The reply exactly as received. Reasoning data in it has to be returned to the same provider unchanged. */
  raw?: unknown;
  tokens: number;
  /** Undefined when the price isn't known. */
  usd?: number;
}
export interface Request {
  conn: Connection;
  system: string;
  messages: Msg[];
  /** Raw form of an assistant message, if this connection produced it. */
  rawOf: (m: Msg) => unknown;
  signal: AbortSignal;
  /** Limits for providers with a small quota (Chat Completions only). */
  tools?: string[];
  maxTokens?: number;
  /** Streams text for display; `fresh` starts a new paragraph item. */
  write: (kind: "text" | "note", delta: string) => void;
  fresh: () => void;
}

export class ProviderError extends Error {
  constructor(public status: number, message: string, public retryAfter = 0) { super(message); }
}

const baseOf = (c: Connection) => (c.baseUrl || providerOf(c.provider).baseUrl).trim().replace(/\/+$/, "");
const claudeInfo = (c: Connection) => (c.baseUrl ? undefined : CLAUDE_MODELS.find((m) => m.id === c.model));

/** Reasoning data is only valid for the connection that produced it. */
export function connectionId(c: Connection): string {
  const variant = c.provider === "openai" ? c.model : c.provider === "anthropic" ? String(!claudeInfo(c)) : "";
  return [c.provider, baseOf(c), c.apiKey, variant].join("|");
}

export function request(r: Request): Promise<Reply> {
  const { api } = providerOf(r.conn.provider);
  return api === "anthropic" ? claude(r) : api === "responses" ? responses(r) : chat(r);
}

// ---------- Anthropic ----------
const anthropic = (c: Connection) =>
  // The key is the user's own and stays on their device, so calling from the webview is intended.
  new Anthropic({
    apiKey: c.apiKey,
    baseURL: baseOf(c).replace(/\/v1$/, ""),
    dangerouslyAllowBrowser: true,
    // The SDK sends the key as a Bearer token; many proxies only look for the older header.
    defaultHeaders: c.baseUrl ? { "X-Api-Key": c.apiKey } : undefined,
  });

const PRIVATE_BLOCKS = new Set(["thinking", "redacted_thinking", "fallback"]);

/** After a mid-reply switch to a fallback model, calls and thinking from before the switch must not be sent back. */
function echoable(content: Anthropic.Beta.BetaContentBlock[]): Anthropic.Beta.BetaContentBlock[] {
  const last = content.map((b) => b.type).lastIndexOf("fallback");
  return content.filter((b, i) => i >= last || b.type === "text" || b.type === "fallback");
}

async function claude(r: Request): Promise<Reply> {
  const { conn, signal } = r;
  const known = claudeInfo(conn);
  const haiku = conn.model === "claude-haiku-5-5"; // has neither progress updates nor server-side fallbacks
  const messages = r.messages.flatMap((m): Msg[] => {
    if (m.role !== "assistant" || typeof m.content === "string" || r.rawOf(m)) return [m];
    const content = m.content.filter((b) => !PRIVATE_BLOCKS.has(b.type));
    return content.length ? [{ ...m, content }] : [];
  });
  const stream = anthropic(conn).beta.messages.stream(
    known
      ? {
          model: conn.model,
          max_tokens: 64000,
          system: r.system,
          tools: TOOL_PARAMS,
          messages,
          cache_control: { type: "ephemeral" },
          output_config: { effort: "medium" },
          ...(haiku
            ? {}
            : {
                betas: ["server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18"],
                fallbacks: "default" as const,
                thinking: { type: "adaptive" as const, display: "updates" as const },
              }),
        }
      : {
          // Older models and proxies may reject newer options, so send only the basics.
          model: conn.model,
          max_tokens: 32000,
          system: [{ type: "text", text: r.system, cache_control: { type: "ephemeral" } }],
          tools: TOOL_PARAMS.map(({ eager_input_streaming: _, ...t }) => t),
          messages,
        },
    { signal },
  );
  stream.on("streamEvent", (ev) => {
    if (ev.type === "content_block_start") r.fresh();
    else if (ev.type === "content_block_delta") {
      if (ev.delta.type === "text_delta") r.write("text", ev.delta.text);
      else if (ev.delta.type === "thinking_delta" && known) r.write("note", ev.delta.thinking);
    }
  });
  const msg = await stream.finalMessage();
  const u = msg.usage;
  const written = u.cache_creation_input_tokens ?? 0;
  const read = u.cache_read_input_tokens ?? 0;
  return {
    content: echoable(msg.content) as Content,
    stop: msg.stop_reason === "end_turn" || msg.stop_reason === "stop_sequence" ? "end" : (msg.stop_reason ?? "unknown"),
    raw: true, // `content` is already the raw form
    tokens: u.input_tokens + written + read + u.output_tokens,
    usd: known &&
      (u.input_tokens * known.input + written * known.input * 1.25 + read * known.cacheRead + u.output_tokens * known.output) / 1e6,
  };
}

// ---------- shared by the other providers ----------
async function call(conn: Connection, path: string, body: object | null, signal?: AbortSignal): Promise<Response> {
  const base = baseOf(conn);
  let res: Response;
  try {
    res = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(conn.apiKey ? { Authorization: `Bearer ${conn.apiKey}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ProviderError(0, `Couldn't reach ${base}. Check the address and your connection${
      conn.provider === "ollama" ? ", and that Ollama is running" : ""}.`);
  }
  if (res.ok) return res;
  const text = await res.text().catch(() => "");
  throw new ProviderError(res.status, errorText(text) || res.statusText, Number(res.headers.get("retry-after")) || 0);
}

function errorText(body: string): string {
  try {
    let v = JSON.parse(body);
    if (Array.isArray(v)) v = v[0]; // Google
    const e = v.error ?? v;
    return String(typeof e === "string" ? e : (e.metadata?.raw ?? e.message ?? v.message ?? v.detail ?? "")).slice(0, 500);
  } catch {
    return body.replace(/<[^>]*>/g, " ").trim().slice(0, 300);
  }
}

async function* events(res: Response): AsyncGenerator<any> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? "\n" : decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data) yield data === "[DONE]" ? data : JSON.parse(data);
      }
      if (done) return;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

function parseArgs(json: string): Record<string, unknown> {
  const v = JSON.parse(json.trim() || "{}"); // a SyntaxError here makes the agent ask again
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new SyntaxError("The model sent invalid tool input");
  return v;
}
const schemas = TOOL_PARAMS.map((t) => {
  const { additionalProperties: _, ...parameters } = t.input_schema as Record<string, unknown>;
  return { name: t.name, description: t.description, parameters };
});
const textOf = (content: Content) => content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n\n");
const callsIn = (content: Content) => content.filter((b): b is ToolUse => b.type === "tool_use");
/** Tool results and text of a user message, in order. */
function userParts(m: Msg) {
  if (typeof m.content === "string") return [{ text: m.content, callId: "" }];
  return (m.content ?? []).flatMap((b) =>
    b.type === "tool_result"
      ? [{ text: `${b.is_error ? "Error: " : ""}${typeof b.content === "string" ? b.content : ""}`, callId: b.tool_use_id }]
      : b.type === "text" ? [{ text: b.text, callId: "" }] : [],
  );
}

// ---------- OpenAI: its newest models only allow tools on the Responses API ----------
async function responses(r: Request): Promise<Reply> {
  const input = r.messages.flatMap((m): any[] => {
    if (m.role !== "assistant") {
      return userParts(m).map((p) =>
        p.callId ? { type: "function_call_output", call_id: p.callId, output: p.text } : { role: "user", content: p.text });
    }
    const raw = r.rawOf(m);
    if (raw) return raw as any[];
    const content = m.content as Content;
    const text = textOf(content);
    return [
      ...(text ? [{ role: "assistant", content: text }] : []),
      ...callsIn(content).map((c) => ({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.input) })),
    ];
  });
  const res = await call(r.conn, "/responses", {
    model: r.conn.model,
    instructions: r.system,
    input,
    tools: schemas.map((t) => ({ type: "function", ...t, strict: false })),
    store: false, // nothing is kept for later retrieval; reasoning comes back encrypted instead
    stream: true,
  }, r.signal);

  let final: any;
  for await (const ev of events(res)) {
    if (ev.type === "response.output_item.added") r.fresh();
    else if (ev.type === "response.output_text.delta") r.write("text", ev.delta);
    else if (ev.type === "response.completed" || ev.type === "response.incomplete") final = ev.response;
    else if (ev.type === "response.failed") throw new ProviderError(0, ev.response?.error?.message ?? "The request failed.");
    else if (ev.type === "error") throw new ProviderError(0, ev.message ?? ev.error?.message ?? "The request failed.");
  }
  if (!final) throw new Error("The connection dropped before the reply finished.");
  const output: any[] = final.output ?? [];
  const reason = final.incomplete_details?.reason;
  const stop = reason === "max_output_tokens" ? "max_tokens" : reason === "content_filter" ? "refusal" : reason;
  const content: Content = [];
  let refused = false;
  for (const item of output) {
    if (item.type === "message") {
      for (const part of item.content ?? []) {
        if (part.type === "refusal") refused = true;
        else if (part.type === "output_text" && part.text.trim()) content.push({ type: "text", text: part.text });
      }
    } else if (item.type === "function_call" && !stop) {
      content.push({ type: "tool_use", id: item.call_id, name: item.name, input: parseArgs(item.arguments) });
    }
  }
  return {
    content,
    raw: output,
    stop: stop ?? (refused ? "refusal" : callsIn(content).length ? "tool_use" : "end"),
    tokens: final.usage?.total_tokens ?? 0,
  };
}

// ---------- everyone else: Chat Completions ----------
interface PartialCall { source: string; index?: number; name: string; args: string; extra?: unknown }

/** Reasoning arrives in fragments that must be put back together before it is returned. */
function mergeDetails(all: any[], parts: any[]) {
  for (const part of parts) {
    const last = all[all.length - 1];
    if (!last || last.type !== part.type || last.index !== part.index) {
      all.push({ ...part });
      continue;
    }
    for (const [k, v] of Object.entries(part)) {
      if (v === null || v === undefined) continue;
      last[k] = ["text", "summary", "data"].includes(k) && typeof last[k] === "string" ? last[k] + v : v;
    }
  }
}

// Ids must be unique per chat, valid for every provider, and exactly 9 letters or digits for Mistral.
const newCallId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 9);

async function chat(r: Request): Promise<Reply> {
  const { provider } = r.conn;
  const idFor = (id: string) => (provider === "mistral" ? id.replace(/[^a-z0-9]/gi, "").slice(-9).padStart(9, "0") : id);
  const messages = r.messages.flatMap((m): any[] => {
    if (m.role !== "assistant") {
      return userParts(m).map((p) =>
        p.callId ? { role: "tool", tool_call_id: idFor(p.callId), content: p.text } : { role: "user", content: p.text });
    }
    const raw = r.rawOf(m);
    if (raw) return [raw];
    const content = m.content as Content;
    const calls = callsIn(content);
    if (!calls.length && !textOf(content)) return [];
    return [{
      role: "assistant",
      content: textOf(content),
      ...(provider === "deepseek" ? { reasoning_content: "" } : {}),
      ...(calls.length
        ? { tool_calls: calls.map((c) => ({ id: idFor(c.id), type: "function", function: { name: c.name, arguments: JSON.stringify(c.input) } })) }
        : {}),
    }];
  });
  const res = await call(r.conn, "/chat/completions", {
    model: r.conn.model,
    messages: [{ role: "system", content: r.system }, ...messages],
    tools: schemas.filter((t) => !r.tools || r.tools.includes(t.name)).map((t) => ({ type: "function", function: t })),
    ...(r.maxTokens ? { max_tokens: r.maxTokens } : {}),
    // Thinking uses up the small quota without helping much with note edits.
    ...(provider === "groq" && r.conn.model.includes("qwen3") ? { reasoning_effort: "none" } : {}),
    ...(provider === "groq" && r.conn.model.includes("gpt-oss") ? { reasoning_effort: "low" } : {}),
    stream: true,
    // OpenRouter always sends usage, and Mistral does too but rejects unknown options.
    ...(provider === "openrouter" || provider === "mistral" ? {} : { stream_options: { include_usage: true } }),
  }, r.signal);

  let text = "";
  let reasoning = provider === "deepseek" ? "" : undefined; // it wants the field back even when empty
  let extra: unknown;
  let finish = "";
  let usage: any;
  const details: any[] = [];
  const partial: PartialCall[] = [];
  for await (const ev of events(res)) {
    if (ev === "[DONE]") { finish ||= "stop"; continue; }
    if (ev.error) throw new ProviderError(Number(ev.error.code) || 400, ev.error.message ?? "The request failed.");
    usage = ev.usage ?? ev.x_groq?.usage ?? usage;
    const choice = ev.choices?.[0];
    if (!choice) continue;
    finish = choice.finish_reason || finish;
    const delta = choice.delta ?? {};
    const said: string = Array.isArray(delta.content)
      ? delta.content.map((p: any) => (p.type === "text" ? p.text : "")).join("")
      : (delta.content ?? "");
    text += said;
    r.write("text", said);
    if (typeof delta.reasoning_content === "string") reasoning = (reasoning ?? "") + delta.reasoning_content;
    if (Array.isArray(delta.reasoning_details)) mergeDetails(details, delta.reasoning_details);
    if (delta.extra_content) extra = delta.extra_content;
    for (const tc of delta.tool_calls ?? []) {
      // Some providers leave out the index, or give parallel calls the same one; the id then tells them apart.
      let c = tc.id
        ? partial.find((x) => x.source === tc.id)
        : partial.filter((x) => tc.index === undefined || x.index === tc.index).pop();
      if (!c) partial.push((c = { source: tc.id ?? "", index: tc.index, name: "", args: "" }));
      if (tc.function?.name && !c.name) c.name = tc.function.name;
      const args = tc.function?.arguments;
      if (args) c.args += typeof args === "string" ? args : JSON.stringify(args);
      if (tc.extra_content) c.extra = tc.extra_content;
    }
  }
  if (!finish) throw new Error("The connection dropped before the reply finished.");
  const stop = finish === "length" ? "max_tokens" : finish === "content_filter" ? "refusal" : finish === "error" ? "error" : "";
  const calls = stop ? [] : partial.map((c) => ({ ...c, id: newCallId(), input: parseArgs(c.args) }));
  return {
    content: [
      ...(text.trim() ? [{ type: "text" as const, text }] : []),
      ...calls.map((c) => ({ type: "tool_use" as const, id: c.id, name: c.name, input: c.input })),
    ],
    raw: {
      role: "assistant",
      content: text,
      ...(reasoning !== undefined ? { reasoning_content: reasoning } : {}),
      ...(details.length ? { reasoning_details: details } : {}),
      ...(extra ? { extra_content: extra } : {}),
      ...(calls.length
        ? {
            tool_calls: calls.map((c) => ({
              id: c.id, type: "function", function: { name: c.name, arguments: c.args.trim() || "{}" },
              ...(c.extra ? { extra_content: c.extra } : {}),
            })),
          }
        : {}),
    },
    stop: stop || (calls.length ? "tool_use" : "end"),
    tokens: usage?.total_tokens ?? 0,
    usd: typeof usage?.cost === "number" ? usage.cost : undefined,
  };
}

// ---------- model lists ----------
const NOT_CHAT = /embed|tts|whisper|transcri|audio|realtime|image|dall-e|sora|moderation|imagen|veo|aqa|guard|ocr|babbage|davinci|lyria|orpheus|speech|safeguard/i;

/** Models this key can use, newest first where the provider says. */
export async function listModels(conn: Connection, signal: AbortSignal): Promise<string[]> {
  if (conn.provider === "anthropic") {
    const page = await anthropic(conn).models.list({ limit: 100 }, { signal });
    return page.data.map((m) => m.id);
  }
  const body = await (await call(conn, "/models", null, signal)).json();
  const models: any[] = Array.isArray(body) ? body : (body.data ?? []);
  return models
    .filter((m) => typeof m?.id === "string" && !NOT_CHAT.test(m.id))
    .filter((m) => !Array.isArray(m.supported_parameters) || m.supported_parameters.includes("tools"))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id))
    .map((m) => m.id.replace(/^models\//, ""));
}
