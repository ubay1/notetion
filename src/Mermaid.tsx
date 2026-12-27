import { useEffect, useId, useState } from "react";
import { svgToPng } from "./copyImage";
import { Theme, useDocumentTheme } from "./theme";

export const MERMAID_SAMPLE = `flowchart LR
  A[Start] --> B{Ready?}
  B -->|Yes| C[Ship it]
  B -->|No| D[Fix it]
  D --> B`;

/** Accepts code pasted together with its Markdown fence. */
const unfence = (code: string) => code.replace(/^\s*```[^\n]*\n/, "").replace(/\n?```\s*$/, "").trim();

// Mermaid's settings are global, so one diagram at a time.
let queue: Promise<unknown> = Promise.resolve();
function draw(id: string, source: string, theme: Theme): Promise<string> {
  const job = queue.then(async () => {
    const { default: mermaid } = await import("mermaid");
    mermaid.initialize({
      startOnLoad: false,
      // "strict" sanitizes labels and disables click handlers: shared notes are not trusted.
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: theme === "dark" ? "dark" : "default",
    });
    return (await mermaid.render(id, source)).svg;
  });
  queue = job.catch(() => {});
  return job;
}

export async function mermaidToPng(code: string): Promise<Blob> {
  const dark = document.documentElement.dataset.theme === "dark";
  const svg = await draw(`mmd-img-${crypto.randomUUID().slice(0, 8)}`, unfence(code), dark ? "dark" : "light");
  return svgToPng(svg, dark ? "#191919" : "#ffffff");
}

/** Renders Mermaid code. The library is large, so it is loaded with the first diagram. */
export default function Mermaid({ code }: { code: string }) {
  const id = `mmd-${useId().replace(/[^a-z0-9]/gi, "")}`;
  const [svg, setSvg] = useState("");
  const [error, setError] = useState("");
  const theme = useDocumentTheme();
  const source = unfence(code);

  useEffect(() => {
    if (!source) {
      setSvg("");
      setError("");
      return;
    }
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const out = await draw(id, source, theme);
        if (stale) return;
        setSvg(out);
        setError("");
      } catch (e) {
        // Keep the last good diagram on screen while the code is being edited.
        if (!stale) setError(e instanceof Error ? e.message : String(e));
      }
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [source, theme, id]);

  return (
    <div className="mermaid-view">
      {svg && <div className={`mermaid-svg ${error ? "outdated" : ""}`} dangerouslySetInnerHTML={{ __html: svg }} />}
      {!source && <div className="mermaid-hint">Write Mermaid code to see the diagram</div>}
      {source && !svg && !error && <div className="mermaid-hint">Drawing…</div>}
      {error && <pre className="mermaid-error">{error}</pre>}
    </div>
  );
}
