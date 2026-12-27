import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

/**
 * Serves Excalidraw's fonts from the app at excalidraw/fonts/, so drawings work offline.
 * Xiaolai (Chinese, Japanese and Korean handwriting) is left out: it is 12 MB, and is fetched online when needed.
 */
function excalidrawFonts(): Plugin {
  const root = "node_modules/@excalidraw/excalidraw/dist/prod/fonts";
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((f) => f.replace(/\\/g, "/"))
    .filter((f) => f.endsWith(".woff2") && !f.startsWith("Xiaolai/"));
  return {
    name: "excalidraw-fonts",
    configureServer(server) {
      server.middlewares.use("/excalidraw/fonts/", (req, res, next) => {
        const name = decodeURIComponent((req.url ?? "").split("?")[0]).replace(/^\//, "");
        if (!files.includes(name)) return next();
        res.setHeader("Content-Type", "font/woff2");
        res.end(readFileSync(join(root, name)));
      });
    },
    generateBundle() {
      for (const f of files) {
        this.emitFile({ type: "asset", fileName: `excalidraw/fonts/${f}`, source: readFileSync(join(root, f)) });
      }
    },
  };
}

export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Excalidraw's font worker loads these. Left to Rollup they are merged into the app's main file,
          // and the worker fails trying to start the app.
          if (id.includes("vite/preload-helper")) return "preload";
          if (/excalidraw\/dist\/prod\/chunk-(EIO257PC|ZUYEQ4TG|SRAX5OIU)\.js/.test(id)) return "excalidraw-fonts";
        },
      },
    },
  },
  plugins: [react(), excalidrawFonts()],
  optimizeDeps: { esbuildOptions: { target: "es2022" } }, // needed by Excalidraw
  base: "./", // lets the web build be served from any folder
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
});

