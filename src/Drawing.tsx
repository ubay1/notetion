import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CopyImageButton } from "./copyImage";
import { IconPencil } from "./Icons";
import { Theme, useDocumentTheme } from "./theme";

type Lib = typeof import("@excalidraw/excalidraw");
interface Scene { elements: ExcalidrawElement[]; files: BinaryFiles; background: string }

// Large, so loaded only when a note contains a drawing. Its fonts are served with the app
// (see vite.config.ts) instead of from a CDN, so drawing works offline.
let loading: Promise<Lib> | null = null;
function loadLib(): Promise<Lib> {
  (window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = new URL("excalidraw/", document.baseURI).href;
  loading ??= Promise.all([import("@excalidraw/excalidraw"), import("@excalidraw/excalidraw/index.css")]).then(([m]) => m);
  loading.catch(() => { loading = null; });
  return loading;
}

function parseScene(meta?: string): Scene {
  try {
    const raw = JSON.parse(meta || "{}");
    return {
      elements: Array.isArray(raw.elements) ? raw.elements.filter(Boolean) : [],
      files: raw.files && typeof raw.files === "object" ? raw.files : {},
      background: typeof raw.background === "string" ? raw.background : "#ffffff",
    };
  } catch {
    return { elements: [], files: {}, background: "#ffffff" };
  }
}

const exportOptions = (lib: Lib, scene: Scene, theme: Theme, exportBackground: boolean) => ({
  // restoreElements also neutralizes unsafe links: shared drawings are not trusted.
  elements: lib.restoreElements(scene.elements, null).filter((e) => !e.isDeleted),
  files: scene.files,
  appState: { exportBackground, viewBackgroundColor: scene.background, exportWithDarkMode: theme === "dark" },
});

export default function DrawingBlock({ meta, startOpen, onOpened, onChange }: {
  meta?: string;
  startOpen: boolean;
  onOpened: () => void;
  onChange: (meta: string) => void;
}) {
  const scene = useMemo(() => parseScene(meta), [meta]);
  const theme = useDocumentTheme();
  const [open, setOpen] = useState(startOpen);
  const [error, setError] = useState("");
  const preview = useRef<HTMLDivElement | null>(null);
  const empty = scene.elements.length === 0;

  useEffect(() => { if (startOpen) onOpened(); }, []);
  useEffect(() => {
    if (open || empty) return;
    let stale = false;
    loadLib()
      .then((lib) => lib.exportToSvg(exportOptions(lib, scene, theme, scene.background !== "#ffffff")))
      .then((svg) => {
        if (stale) return;
        preview.current?.replaceChildren(svg);
        setError("");
      })
      .catch((e) => { if (!stale) setError(`Couldn't show this drawing: ${e instanceof Error ? e.message : e}`); });
    return () => { stale = true; };
  }, [scene, theme, open, empty]);

  return (
    <div className="drawing-block">
      <div className="drawing-bar">
        <button className="ghost" onClick={() => setOpen(true)}>Edit</button>
        <CopyImageButton
          className="ghost"
          disabled={empty}
          make={async () => {
            const lib = await loadLib();
            return lib.exportToBlob({ ...exportOptions(lib, scene, theme, true), mimeType: "image/png", exportPadding: 16, getDimensions: (w: number, h: number) => {
              const scale = Math.min(2, 8000 / Math.max(w, h));
              return { width: w * scale, height: h * scale, scale };
            } });
          }}
        />
      </div>
      <div className="drawing-preview" role="button" tabIndex={0} aria-label="Edit drawing" onClick={() => setOpen(true)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); setOpen(true); } }}>
        {empty ? <span className="drawing-empty"><IconPencil /> Click to draw</span> : <div ref={preview} className="drawing-svg" />}
        {error && <div className="mermaid-error">{error}</div>}
      </div>
      {open && <DrawingEditor scene={scene} theme={theme} onSave={onChange} onClose={() => setOpen(false)} />}
    </div>
  );
}

function DrawingEditor({ scene, theme, onSave, onClose }: {
  scene: Scene;
  theme: Theme;
  onSave: (meta: string) => void;
  onClose: () => void;
}) {
  const [lib, setLib] = useState<Lib | null>(null);
  const [error, setError] = useState("");
  const initial = useRef(scene);
  const save = useRef(onSave);
  save.current = onSave;
  const pending = useRef<{ timer: number; run: () => void } | null>(null);
  const seen = useRef("");

  useEffect(() => {
    loadLib().then(setLib).catch(() => setError("Couldn't load the drawing editor."));
    // Excalidraw listens on document; stop there so the app's own window shortcuts (⌘K, ⌘J, …) stay quiet.
    const stop = (e: KeyboardEvent) => e.stopPropagation();
    document.addEventListener("keydown", stop);
    return () => document.removeEventListener("keydown", stop);
  }, []);
  const flush = () => {
    if (!pending.current) return;
    clearTimeout(pending.current.timer);
    pending.current.run();
  };

  return createPortal(
    <div className="draw-modal" role="dialog" aria-label="Drawing editor">
      <div className="draw-head">
        <IconPencil /> <strong>Drawing</strong>
        <span className="muted">Saved automatically</span>
        <button className="primary" onClick={() => { flush(); onClose(); }}>Done</button>
      </div>
      <div className="draw-canvas">
        {error ? <div className="drawing-empty">{error}</div> : !lib ? <div className="drawing-empty">Loading…</div> : (
          <lib.Excalidraw
            autoFocus
            theme={theme}
            validateEmbeddable={false}
            UIOptions={{ canvasActions: { toggleTheme: false, saveToActiveFile: false } }}
            initialData={{
              elements: lib.restoreElements(initial.current.elements, null),
              files: initial.current.files,
              appState: { viewBackgroundColor: initial.current.background },
              scrollToContent: true,
            }}
            onChange={(all, app, files) => {
              // Fires on every pointer move and selection; only real changes are worth saving.
              const version = `${lib.hashElementsVersion(all)}|${all.length}|${app.viewBackgroundColor}|${Object.keys(files).length}`;
              if (version === seen.current) return;
              const first = seen.current === "";
              seen.current = version;
              if (first) return;
              if (pending.current) clearTimeout(pending.current.timer);
              const run = () => {
                pending.current = null;
                const elements = all.filter((e) => !e.isDeleted);
                const used = new Set(elements.map((e) => (e.type === "image" ? e.fileId : null)));
                const kept = Object.fromEntries(Object.entries(files).filter(([id]) => used.has(id as never)));
                save.current(JSON.stringify({ elements, files: kept, background: app.viewBackgroundColor }));
              };
              pending.current = { run, timer: window.setTimeout(run, 600) };
            }}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}
