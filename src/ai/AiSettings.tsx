import { useEffect, useState } from "react";
import { isTauri } from "../api";
import { describeError } from "./agent";
import { listModels } from "./clients";
import { getApiKey, setApiKey } from "./key";
import { CLAUDE_MODELS, Connection, loadSettings, ProviderId, providerOf, PROVIDERS, saveSettings } from "./providers";

const isUrl = (s: string) => /^https?:\/\/[^\s/]+/i.test(s);
const isLocal = (s: string) => /^https?:\/\/(localhost|127\.|\[::1\])/i.test(s);

/** Provider, key, address and model. Nothing changes until it is saved. */
export default function AiSettings({ initial, onSaved, onCancel }: {
  initial: ProviderId;
  onSaved: (conn: Connection) => void;
  onCancel?: () => void;
}) {
  const [id, setId] = useState(initial);
  const [savedKey, setSavedKey] = useState("");
  const [key, setKey] = useState("");
  const [custom, setCustom] = useState(false);
  const [url, setUrl] = useState("");
  const [model, setModel] = useState("");
  const [error, setError] = useState("");
  const provider = providerOf(id);

  useEffect(() => {
    const s = loadSettings(id);
    setModel(s.model);
    setUrl(s.baseUrl || (id === "ollama" ? provider.baseUrl : ""));
    setCustom(!!s.baseUrl);
    setKey("");
    setSavedKey("");
    setError("");
    let stale = false;
    if (provider.key !== "none") {
      getApiKey(id)
        .then((k) => { if (!stale) setSavedKey(k); })
        .catch((e) => { if (!stale) setError(`Couldn't read the saved key: ${describeError(e)}`); });
    }
    return () => { stale = true; };
  }, [id]);

  const askUrl = id === "ollama" || id === "compatible"; // these have no fixed address
  const typedUrl = askUrl || custom ? url.trim().replace(/\/+$/, "") : "";
  const conn: Connection = {
    provider: id,
    apiKey: key.trim() || savedKey,
    baseUrl: typedUrl === provider.baseUrl ? "" : typedUrl,
    model: model.trim(),
  };
  const missing =
    provider.key === "required" && !conn.apiKey ? "an API key"
      : (askUrl || custom) && !isUrl(typedUrl) ? "a base URL starting with http:// or https://"
        : !conn.model ? "a model" : "";

  const save = async () => {
    if (missing) return;
    try {
      if (key.trim()) await setApiKey(id, key.trim());
      saveSettings(id, conn);
      onSaved(conn);
    } catch (e) {
      setError(`Couldn't save: ${describeError(e)}`);
    }
  };
  const removeKey = async () => {
    try {
      await setApiKey(id, "");
      setSavedKey("");
      setKey("");
    } catch (e) {
      setError(`Couldn't remove the key: ${describeError(e)}`);
    }
  };

  return (
    <form className="ai-key" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="ai-field">
        <div className="ai-field-head">
          <label htmlFor="ai-provider">API provider</label>
          {provider.docs && <a href={provider.docs} target="_blank" rel="noreferrer">Provider docs ↗</a>}
        </div>
        <select id="ai-provider" value={id} onChange={(e) => setId(e.target.value as ProviderId)}>
          {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {provider.hint && <p className="muted">{provider.hint}</p>}
      </div>

      {provider.key !== "none" && (
        <div className="ai-field">
          <div className="ai-field-head">
            <label htmlFor="ai-apikey">{id === "compatible" ? "API key (if needed)" : `${provider.name} API key`}</label>
            {savedKey && <button type="button" className="ghost danger" onClick={removeKey}>Remove key</button>}
          </div>
          <input
            id="ai-apikey" type="password" autoComplete="off" value={key}
            placeholder={savedKey ? "•••••••••••••••• (saved)" : provider.keyPlaceholder}
            onChange={(e) => setKey(e.target.value)}
          />
          <p className="muted">{isTauri ? "Kept in your system keychain." : "In the browser it is kept only until you close this tab."}</p>
        </div>
      )}

      <div className="ai-field">
        {!askUrl && (
          <label className="ai-check">
            <input type="checkbox" checked={custom} onChange={(e) => setCustom(e.target.checked)} /> Use custom base URL
          </label>
        )}
        {askUrl && <label htmlFor="ai-url">Base URL</label>}
        {(askUrl || custom) && (
          <input id="ai-url" aria-label="Base URL" value={url} spellCheck={false} placeholder={provider.baseUrl || "http://localhost:1234/v1"} onChange={(e) => setUrl(e.target.value)} />
        )}
        {/^http:/i.test(typedUrl) && !isLocal(typedUrl) && (
          <p className="ai-error">This address isn't encrypted: your key and notes could be read on the network.</p>
        )}
      </div>

      <ModelPicker conn={conn} value={model} onChange={setModel} ready={(provider.key !== "required" || !!conn.apiKey) && (!(askUrl || custom) || isUrl(typedUrl))} />

      <p className="muted">Notes the AI reads are sent to {askUrl || custom ? "this server" : provider.name} to answer you; secret blocks never are.</p>
      {error && <div className="ai-error">{error}</div>}
      <div className="ai-actions">
        <button className="primary" disabled={!!missing} title={missing && `Enter ${missing} first`}>Save</button>
        {onCancel && <button type="button" className="ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

function ModelPicker({ conn, value, onChange, ready }: {
  conn: Connection; value: string; onChange: (model: string) => void; ready: boolean;
}) {
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    const known = conn.provider === "anthropic" && !conn.baseUrl ? CLAUDE_MODELS.map((m) => m.id) : [];
    setModels(known);
    setStatus("");
    if (!ready) return;
    const ctl = new AbortController();
    const timer = setTimeout(async () => {
      setStatus("Loading models…");
      try {
        const found = await listModels(conn, ctl.signal);
        if (ctl.signal.aborted) return;
        setModels([...new Set([...known, ...found])]);
        setStatus("");
      } catch (e) {
        if (!ctl.signal.aborted) setStatus(`Couldn't load the model list (${describeError(e)}) You can still type a model name.`);
      }
    }, 500);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [conn.provider, conn.baseUrl, conn.apiKey, ready]);

  const shown = models.filter((m) => m.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <div className="ai-field ai-models" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <label htmlFor="ai-model">Model</label>
      <input
        id="ai-model" role="combobox" aria-expanded={open} autoComplete="off" spellCheck={false} value={value}
        placeholder={ready ? "Choose or type a model" : "Fill in the fields above first"}
        onFocus={() => { setFilter(""); setOpen(true); }}
        onChange={(e) => { onChange(e.target.value); setFilter(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); }
          if (e.key === "Enter" && open && filter && shown.length) { e.preventDefault(); onChange(shown[0]); setOpen(false); }
        }}
      />
      {open && shown.length > 0 && (
        <div className="ai-model-list" role="listbox">
          {shown.slice(0, 100).map((m) => (
            // mousedown is held back so the input keeps focus until the click lands (Safari doesn't focus buttons)
            <button key={m} type="button" role="option" aria-selected={m === value} onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(m); setOpen(false); }}>{m}</button>
          ))}
          {shown.length > 100 && <div className="muted">{shown.length - 100} more: type to search</div>}
        </div>
      )}
      {status && <p className="muted">{status}</p>}
    </div>
  );
}
