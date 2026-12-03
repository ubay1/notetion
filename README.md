# Notetion

<img width="1440" height="824" alt="notetion" src="https://github.com/user-attachments/assets/08042c3a-669b-40b0-b295-02d7d38ae057" />

<img width="1440" height="824" alt="notetion-collab" src="https://github.com/user-attachments/assets/b4df7f77-1a2a-453d-af4a-c01fae32977e" />


A **local-first** Notion-style notes app built with Tauri 2 + React + TypeScript + Yjs + Trystero.
All data is stored in a local SQLite database (`notetion.db` in your OS app-data folder) with CRDT state (`Y.Doc`). Private notes stay 100% on your device; individual notes can be shared P2P via WebRTC (**zero external storage servers**).

## Features
- **Local-first CRDT (Yjs)**: offline edits auto-merge without conflicts
- **Per-Page P2P Collaboration (WebRTC / Trystero)**: share only selected notes via a Room Code; collaborators join once and sync automatically whenever online together
- Nested pages (sidebar tree), favorites, trash with restore / permanent delete
- Block editor: text, H1–H3, bulleted / numbered / to-do lists, quote, callout, code, divider
- `/` slash command menu, markdown shortcuts (`# `, `## `, `- `, `1. `, `[] `, `> `, `! `, ```` ``` ````, `---`)
- Drag handle to reorder blocks (double-click handle to delete a block)
- Page emoji icons, breadcrumbs, full-text search (`⌘K`)
- Debounced autosave to local disk, light/dark mode

## Run
```bash
npm install
npm run tauri dev      # desktop app
npm run build:app      # produce macOS .app bundle
npm run tauri build    # produce installer (.app/.dmg)
```
`npm run dev` alone runs in the browser using `localStorage` as a fallback store.
