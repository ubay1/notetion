/** Turn an image file into a data: URL, scaled down so notes stay small. Rejects files that aren't readable images. */
export async function imageFileToSrc(file: Blob): Promise<string> {
  const raw = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("This file can't be opened as an image."));
    img.src = raw;
  });
  // A canvas would freeze animations and rasterize vectors.
  if (file.type === "image/gif" || file.type === "image/svg+xml") return raw;
  const scale = Math.min(1, 1200 / img.width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return raw;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  // WebKit can't write WebP and would fall back to a huge PNG, so photos stay JPEG.
  return canvas.toDataURL(file.type === "image/jpeg" ? "image/jpeg" : "image/webp", 0.86);
}

export function imageFiles(data: DataTransfer): File[] {
  const files = Array.from(data.files).filter((f) => f.type.startsWith("image/"));
  if (files.length) return files;
  return Array.from(data.items)
    .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
    .map((it) => it.getAsFile())
    .filter((f): f is File => !!f);
}

/** Images on the clipboard, or [] if it holds text (spreadsheets also attach a picture of the copied cells). */
export function pastedImages(data: DataTransfer): (File | string)[] {
  const html = new DOMParser().parseFromString(data.getData("text/html"), "text/html").body;
  if (html.textContent?.trim()) return [];
  const files = imageFiles(data);
  if (files.length) return files;
  return Array.from(html.querySelectorAll("img"), (i) => i.getAttribute("src") ?? "").filter(Boolean);
}

/** Source to store in the note, or "" when the image can't be read. */
export async function resolveImage(image: File | string): Promise<string> {
  try {
    if (typeof image !== "string") return await imageFileToSrc(image);
    if (/^https?:/i.test(image)) return image;
    // data: and the temporary blob: links browsers create while pasting
    return await imageFileToSrc(await (await fetch(image)).blob());
  } catch {
    return "";
  }
}
