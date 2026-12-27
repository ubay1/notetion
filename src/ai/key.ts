import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../api";
import type { ProviderId } from "./providers";

// One key per provider. Desktop: OS keychain (via Rust). Browser: this tab only.
const slot = (p: ProviderId) => (p === "anthropic" ? "notetion.aiKey" : `notetion.aiKey.${p}`);

export const getApiKey = async (provider: ProviderId): Promise<string> =>
  isTauri ? ((await invoke<string | null>("get_ai_key", { provider })) ?? "") : (sessionStorage.getItem(slot(provider)) ?? "");

export async function setApiKey(provider: ProviderId, key: string): Promise<void> {
  if (isTauri) await invoke("set_ai_key", { provider, key });
  else if (key) sessionStorage.setItem(slot(provider), key);
  else sessionStorage.removeItem(slot(provider));
}
