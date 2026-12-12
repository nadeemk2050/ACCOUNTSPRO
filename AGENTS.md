# ACCPRO — Agent Notes

Offline-first accounting & inventory app. React 19 + Vite 7 UI, RxDB/Dexie local
storage over IndexedDB, optional Electron desktop shell with a SQLite mirror,
Firebase (Firestore/Auth/Functions) for sync and licensing. Plain JS/JSX — no
TypeScript.

## Commands

- `npm run dev` — Vite dev server on http://localhost:5173 (opens external browser, PWA disabled)
- `npm run build` — production build to `dist/`
- `npm run lint` — ESLint flat config
- `npm run electron:start` — Electron shell against the dev server
- `npm run electron:build` — build + package portable exe to `dist_electron_v2/`

No test suite exists. Validate changes with `npm run build` and `npm run lint`.

## Architecture

- **`src/App.jsx` is ~43,000 lines** (~70 components) and holds most of the UI.
  Never read it whole. Grep for a component name or visible UI text, then read a
  narrow line window.
- **`vite.config.js` aliases the Firebase SDK to the local store**:
  `firebase/firestore` → `src/rxfs.js`, `/database` → `rxrtdb.js`,
  `/functions` → `rxfunctions.js`, `/storage` → `rxstorage.js`.
  So feature code imports `firebase/firestore` and gets offline local storage.
  Real cloud access goes through `src/realFirebase.js` directly (as `liveSync.js`
  does with `@firebase/firestore`).
- **`localDB.js`** — RxDB/Dexie setup. One master DB plus per-company DBs;
  `genericSchema` documents are `{ id, collectionName, data, timestamp, lastSync }`.
- **`sqliteBridge.js`** — Electron-only IPC to the main-process SQLite mirror
  (`electron-sqlite.cjs`). `isSqliteAvailable()` is false in the browser; every
  caller must fall back to RxDB.
- **`liveSync.js`** — pulls/pushes company data to/from Firestore.
  **`syncScheduler.js`** — background/periodic sync with a localStorage lock.
- **`licenseFirebase.js` + `LicenseGate.jsx`** — licensing wrapper around `<App/>`
  in `main.jsx`.
- Heavy libs (`xlsx`, `jspdf`, `jspreadsheet`, `html2canvas`) must stay
  dynamic imports; `vite.config.js` keeps them out of the service-worker pre-cache.

Data collections in use: `accounts`, `asset_accounts`, `capital_accounts`,
`direct_expenses`, `expenses`, `income_accounts`, `parties`, `products`,
`staff`, `tax_rates`, `units`, `locations`, `lots`.

## Conventions

- Function components + hooks, Tailwind utility classes in JSX, `lucide-react` icons.
- Every renderer-only feature must also work in the plain browser (no Electron).
- Version lives in three places, kept in step — `package.json`,
  `src/appVersion.js`, `public/version.json`.
- Prefer surgical edits; `App.jsx` changes should stay small and localized.

## Don't

- Don't read or attach `node_modules/`, `dist/`, `dist_electron_v2/`, `dev-dist/`,
  `*.log`, `*.json` backups, `temp_*.txt`, `extracted_content_*.txt`, or
  `*_backup.jsx` / `*_Line***.jsx` snapshots — they are huge and stale.
- Don't add dependencies without asking.
- Don't edit `firestore.rules` / `database.rules.json` unless the task is explicitly about security rules.
- Don't commit or create branches unless asked.
