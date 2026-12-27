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
- `/kanban` (or `/trello`): board with lists, draggable cards, labels, due dates, descriptions and checklists
- `/mermaid`: live diagram from Mermaid code (flowchart, sequence, ERD, Gantt…) with Code / Split / Preview views and copy as PNG
- `/excalidraw`: hand-drawn style whiteboard, shown as a preview in the note and copyable as PNG
- `/ai` or `⌘J`: AI assistant (Claude, GPT, Gemini, local models and more) that reads, creates and edits notes. Plan / Act modes, a preview to approve before each edit, `⌘Z` to revert edits to the open page
- `/` slash command menu, markdown shortcuts (`# `, `## `, `- `, `1. `, `[] `, `> `, `! `, ```` ``` ````, `---`)
- Drag handle to reorder blocks (double-click handle to delete a block)
- Page emoji icons, breadcrumbs, full-text search (`⌘K`)
- Debounced autosave to local disk, light/dark theme toggle (follows the system until you choose)

## AI assistant
Works with Anthropic, OpenAI, Google Gemini, OpenRouter, DeepSeek, Groq, Mistral, xAI, a local Ollama, or any OpenAI-compatible server. Pick one under **Settings** in the AI panel and enter your own API key; keys are stored in the OS keychain. The model must support tool calling.

With Groq the assistant saves quota: each message stands alone (no chat history), a finished edit gets no closing reply, and another Groq model steps in when one reaches its limit.

Notes the assistant reads are sent to the provider you choose; secret blocks are not. Nothing is sent unless you use it.

## Run
```bash
npm install
npm run tauri dev      # desktop app
npm run build:app      # produce macOS .app bundle
npm run tauri build    # produce installer (.app/.dmg)
```

## Web version
```bash
npm run dev            # http://localhost:1420
npm run build          # static site in dist/
npm run preview        # try the built site
```
Upload `dist/` to any static host (Netlify, Vercel, Cloudflare Pages, GitHub Pages, nginx…); no server code is needed. Serve it over **HTTPS**: browsers only allow the features it relies on there or on `localhost`.

Notes are kept in that browser (IndexedDB), so they are separate from the desktop app and are lost if the site data is cleared. The AI key is kept only until the tab closes.
