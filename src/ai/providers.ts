export type ProviderId =
  | "anthropic" | "openai" | "google" | "openrouter" | "deepseek" | "groq" | "mistral" | "xai" | "ollama" | "compatible";

interface Provider {
  id: ProviderId;
  name: string;
  /** Wire format. "chat" is OpenAI's older Chat Completions, which everyone else copied. */
  api: "anthropic" | "responses" | "chat";
  baseUrl: string;
  docs?: string;
  keyPlaceholder?: string;
  key: "required" | "optional" | "none";
  hint?: string;
}

export const PROVIDERS: Provider[] = [
  { id: "anthropic", name: "Anthropic", api: "anthropic", baseUrl: "https://api.anthropic.com", docs: "https://platform.claude.com/docs", keyPlaceholder: "sk-ant-…", key: "required" },
  { id: "openai", name: "OpenAI", api: "responses", baseUrl: "https://api.openai.com/v1", docs: "https://developers.openai.com/api/docs", keyPlaceholder: "sk-…", key: "required" },
  { id: "google", name: "Google Gemini", api: "chat", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", docs: "https://ai.google.dev/gemini-api/docs", key: "required" },
  { id: "openrouter", name: "OpenRouter", api: "chat", baseUrl: "https://openrouter.ai/api/v1", docs: "https://openrouter.ai/docs", keyPlaceholder: "sk-or-…", key: "required" },
  { id: "deepseek", name: "DeepSeek", api: "chat", baseUrl: "https://api.deepseek.com", docs: "https://api-docs.deepseek.com", key: "required" },
  { id: "groq", name: "Groq", api: "chat", baseUrl: "https://api.groq.com/openai/v1", docs: "https://console.groq.com/docs", key: "required" },
  { id: "mistral", name: "Mistral", api: "chat", baseUrl: "https://api.mistral.ai/v1", docs: "https://docs.mistral.ai", key: "required" },
  { id: "xai", name: "xAI", api: "chat", baseUrl: "https://api.x.ai/v1", docs: "https://docs.x.ai", key: "required" },
  {
    id: "ollama", name: "Ollama (local)", api: "chat", baseUrl: "http://localhost:11434/v1", docs: "https://docs.ollama.com", key: "none",
    hint: "Pick a model that supports tools. If it forgets what it read, raise Ollama's context length (OLLAMA_CONTEXT_LENGTH).",
  },
  {
    id: "compatible", name: "OpenAI Compatible", api: "chat", baseUrl: "", key: "optional",
    hint: "Any server with a /chat/completions endpoint, such as LM Studio, vLLM or LiteLLM. It must allow requests from this app (CORS) and the model must support tools.",
  },
];
export const providerOf = (id: ProviderId) => PROVIDERS.find((p) => p.id === id)!;

/** Everything needed to make a request. */
export interface Connection { provider: ProviderId; baseUrl: string; apiKey: string; model: string }

// USD per million tokens. Cache writes cost 1.25x input.
export const CLAUDE_MODELS = [
  { id: "claude-opus-5-6", label: "Opus 5.6", input: 4, output: 20, cacheRead: 0.2 },
  { id: "claude-sonnet-5-6", label: "Sonnet 5.6", input: 2, output: 10, cacheRead: 0.1 },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", input: 0.1, output: 0.5, cacheRead: 0.01 },
];

// ---------- saved choices (keys are stored separately, see key.ts) ----------
/** `baseUrl` is set only when it differs from the provider's own. */
export interface ProviderSettings { model: string; baseUrl: string; recent: string[] }
const store = "notetion.ai.providers";

function readAll(): Record<string, unknown> {
  try {
    const v = JSON.parse(localStorage.getItem(store) || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
export function loadProvider(): ProviderId {
  const id = readAll().current;
  return PROVIDERS.find((p) => p.id === id)?.id ?? "anthropic";
}
export function loadSettings(id: ProviderId): ProviderSettings {
  const s = (readAll()[id] ?? {}) as Partial<ProviderSettings>;
  // Before there were several providers, the Claude model had its own entry.
  const fallback = id === "anthropic" ? localStorage.getItem("notetion.ai.model") || CLAUDE_MODELS[0].id : "";
  return {
    model: typeof s.model === "string" && s.model ? s.model : fallback,
    baseUrl: typeof s.baseUrl === "string" ? s.baseUrl : "",
    recent: Array.isArray(s.recent) ? s.recent.filter((m) => typeof m === "string") : [],
  };
}
export function saveSettings(id: ProviderId, s: Pick<ProviderSettings, "model" | "baseUrl">) {
  const recent = [s.model, ...loadSettings(id).recent.filter((m) => m !== s.model)].slice(0, 6);
  localStorage.setItem(store, JSON.stringify({ ...readAll(), current: id, [id]: { ...s, recent } }));
}
