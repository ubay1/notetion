import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { isTauri } from "./api";

export type Theme = "light" | "dark";
const KEY = "notetion.theme"; // also read by the inline script in index.html, before first paint

const system = matchMedia("(prefers-color-scheme: dark)");
const saved = (): Theme | null => {
  const t = localStorage.getItem(KEY);
  return t === "light" || t === "dark" ? t : null;
};
// Keeps the native title bar in step with the page.
const syncWindow = (t: Theme) => {
  if (isTauri) getCurrentWindow().setTheme(t).catch(() => {});
};

/** Follows the system until the user picks a theme. */
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => saved() ?? (system.matches ? "dark" : "light"));
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    const choice = saved();
    if (choice) syncWindow(choice);
    const onSystem = () => { if (!saved()) setTheme(system.matches ? "dark" : "light"); };
    system.addEventListener("change", onSystem);
    return () => system.removeEventListener("change", onSystem);
  }, []);
  const toggle = () => {
    const next = theme === "dark" ? "light" : "dark";
    localStorage.setItem(KEY, next);
    setTheme(next);
    syncWindow(next);
  };
  return [theme, toggle];
}

/** The theme on screen, for components that draw with their own colors. */
export function useDocumentTheme(): Theme {
  const read = (): Theme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  const [theme, set] = useState(read);
  useEffect(() => {
    const watch = new MutationObserver(() => set(read()));
    watch.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    return () => watch.disconnect();
  }, []);
  return theme;
}

/** Shortcut prefix as printed on the user's keyboard. */
export const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";
