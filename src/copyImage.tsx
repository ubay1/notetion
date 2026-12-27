import { useState } from "react";

/** Draw an SVG string onto a canvas at 2x and return it as PNG. */
export async function svgToPng(svg: string, background: string): Promise<Blob> {
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement as unknown as SVGSVGElement;
  const box = root.getAttribute("viewBox")?.split(/[\s,]+/).map(Number);
  if (!box || box.length !== 4 || !(box[2] > 0) || !(box[3] > 0)) throw new Error("The diagram has no size");
  const [, , w, h] = box;
  root.setAttribute("width", String(w));
  root.setAttribute("height", String(h));
  root.style.maxWidth = "none";
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;
  await img.decode();
  const pad = 16;
  // Browsers cap canvas size, so very large diagrams get less than 2x.
  const scale = Math.min(2, 8000 / (Math.max(w, h) + pad * 2));
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil((w + pad * 2) * scale);
  canvas.height = Math.ceil((h + pad * 2) * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, pad * scale, pad * scale, w * scale, h * scale);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't create the image"))), "image/png"),
  );
}

/** Copies the PNG that `make` produces. */
export function CopyImageButton({ make, className, disabled }: { make: () => Promise<Blob>; className?: string; disabled?: boolean }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">("idle");
  const [reason, setReason] = useState("");
  const copy = async () => {
    setState("busy");
    try {
      // The promise goes into the ClipboardItem: Safari only allows clipboard access started directly by the click.
      const png = make();
      png.catch(() => {});
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      setState("done");
    } catch (e) {
      setReason(e instanceof Error ? e.message : String(e));
      setState("failed");
    }
    setTimeout(() => setState("idle"), 1800);
  };
  return (
    <button
      className={className}
      disabled={disabled || state === "busy"}
      title={state === "failed" ? reason : "Copy as PNG image"}
      onClick={copy}
    >
      {{ idle: "Copy image", busy: "Copying…", done: "Copied!", failed: "Couldn't copy" }[state]}
    </button>
  );
}
