# ACCPRO sync architecture — Firebase vs WHATANAGENT VPS

_Prepared for review/discussion. Facts below were measured on the live systems._

---

## 1. The shape of the system

ACCPRO is **local-first**. Every company lives in its own RxDB/Dexie database in the
browser (IndexedDB). The cloud is a **mirror**, never the source of truth, so the app
keeps working with no connection.

```
                 ┌─────────────────────────┐
                 │  Browser / Electron      │
                 │  RxDB (per company)      │  ← source of truth, offline
                 └───────────┬─────────────┘
                             │  settings.syncBackend  (chosen per company)
                 ┌───────────┴─────────────┐
                 │                          │
         'firebase' │                      │ 'vps'
                 ▼                          ▼
    liveSync.js → Firestore        vpsSync.js → HTTPS
    companies_live/{id}/records    /api/accpro/company/{id}/records
    nadtally_live_registry         SQLite data/accpro/accpro.db
```

The choice is made **once**, at “Make Live”, and stored on the company registry
document. A company is only ever in one cloud (no dual-write, no split brain).

---

## 2. How the Firebase path works

- `vite.config.js` aliases `firebase/firestore` → `src/rxfs.js`, so the app's
  “Firestore” calls hit the **local RxDB shim**. Writing a voucher never touches the
  network directly.
- `liveSync.js` moves the local data in the background:
  - **Make Live** — reads the company DB, uploads every record to
    `companies_live/{companyId}/records` in `writeBatch` groups, then writes a
    registry doc to `nadtally_live_registry/{companyId}` with owner email, licence
    key and counts.
  - **Live sync** — `onSnapshot` listeners pull remote changes, and an RxDB change
    subscription pushes local edits.
  - **Download** — creates the local company with the same id, then pages the remote
    records in.
  - Delta push rule: `lastSync < timestamp`.
- Identity: anonymous Firebase Auth + licence email/serial stored on the registry
  document. Firestore security rules enforce access.

**Strengths:** persistent streaming connection, local cache/optimistic writes,
managed uptime, global edge nodes, rules-as-code, recycle bin, per-document merge.
**Costs/limits:** billed per read/write; 1 MiB per document; listener/read quotas can
be exhausted by full mirrors; no cheap place to park large media.

---

## 3. How the VPS path works

**Client** — three small modules, all VPS-only:

| File | Job |
|---|---|
| `src/syncBackend.js` | decides the backend: `localStorage` → `VITE_ACCPRO_VPS_URL` → built-in default; caches per company |
| `src/vpsSync.js` | the HTTP transport (make live, delta push, pull, download, stream) |
| `src/sync/index.js` | façade: re-exports `liveSync.js`, routes per company; merges both live registries |

**Server** — `accpro.mjs` on WHATANAGENT (Express), mounted at `/api/accpro`:

- **Storage**: SQLite (`node:sqlite`) at `data/accpro/accpro.db`, JSON-file fallback
  for older Node. Two tables: `accpro_company` (registry) and `accpro_record`
  (company_id, id, collection, body, doc_ts, updated_at, deleted).
- **Endpoints**: health, registry CRUD, record push/pull, delete, admin dashboard
  (`/accpro/` page with backup JSON + delete).
- **Auth**: Firebase ID token verified server-side, **plus** licence headers
  (`x-accpro-license-email` / `-key`) so the same licence sees the same companies on
  every PC. The dashboard uses the workshop `ADMIN_TOKEN`.
- **Sync model**: delta pull uses an `updated_at` cursor; pushes are idempotent
  upserts; company row is created on the first push batch.

**Strengths:** cheap (disk only), unlimited storage, self-hosted, no per-operation
billing, data stays on infrastructure you control, 5,800 records/s measured.
**Costs/risks:** one box (SPOF), you own backups/TLS/uptime, no Firestore-style rules,
Node process also runs WhatsApp/AI workloads, region is fixed once purchased.

---

## 4. Measured performance (live systems)

| Measurement | Result |
|---|---|
| Browser → VPS round trip (Singapore) | ~100 ms connect, ~370 ms cold request |
| Browser → Firebase edge | ~20–45 ms connect, 60–290 ms |
| VPS → Google token check (pre-fix, per request) | ~260 ms |
| **After token cache** | warm requests **≈90 ms** |
| **13,000 records (4.5 MB) upload, server+network only** | **2.24 s** (5,806 rec/s) |
| Pull 1,000 records | ~110 ms |
| 3,000 records | 1.6 s |
| Batch size / concurrency | 2,000 records / 3 in flight |

**Where the app's extra time went:** not the network. Two client-side costs —
materialising 13k RxDocuments, and writing `lastSync` on **every record** after a
bulk upload (13,000 individual IndexedDB writes). The latter is now replaced by one
per-company watermark.

---

## 5. Daily use vs bulk upload

| Operation | Path | Current latency |
|---|---|---|
| Save one voucher | local write → 45 s poll | up to 45 s (being fixed: instant push) |
| Other PC sees it | 45 s poll | up to 45 s (being fixed: live stream) |
| First Make Live (13k rows) | 7 batches × 3 parallel | ~2–3 s network + client read |
| Download company | paged pull | ~seconds |

---

## 6. Security model

| | Firebase | VPS |
|---|---|---|
| Who can read | Firestore rules | Firebase token + licence, checked per request |
| Transport | Google TLS | Caddy TLS (Let’s Encrypt) |
| Admin surface | console | `/accpro/` + fail-closed `ADMIN_TOKEN` |
| Secrets | managed | `.env` on the server |
| Audit | Firebase logs | journald |

---

## 7. Open risks (worth discussing)

1. **Single point of failure.** One Tencent box; disk/instance loss = data loss unless
   backed up. Nightly SQLite backup + off-site copy is still missing.
2. **Shared process.** The same Node process runs WhatsApp, schedulers and AI queues;
   a busy sync competes with real-time messaging.
3. **No rate limiting / quotas** on the public API.
4. **Region** fixed at purchase (Singapore); no Middle-East region at Tencent.
5. **Token in URL** would be needed for `EventSource` — avoided by using a streaming
   `fetch` with headers instead.

---

## 8. Questions for your friends / for yourself

1. Do we want **two** clouds long-term, or should new companies default to one?
2. What is the acceptable **RTO/RPO** for a VPS-hosted company? (backups, restore drill)
3. Should heavy/BLOB data (logos, PDFs, images) move to the VPS to cut Firebase costs?
4. Is per-company **one home forever** correct, or do you need a “move cloud” flow?
5. Who watches uptime/disk/tokens — any monitoring at all today?
6. If WhatsApp and ACCPRO compete for CPU, is a second small instance justified?

---

## 9. Roadmap

- [x] Per-company backend, merged registry, licence-scoped access
- [x] Dashboard with backup/delete
- [x] Token cache, 2,000-record batches, 3 parallel uploads, per-batch resume
- [x] Watermark instead of per-record bookkeeping
- [ ] **Instant push on save** (in progress)
- [ ] **Live stream (SSE) instead of 45 s polling** (in progress)
- [ ] Paged reads for very large companies
- [ ] Nightly SQLite backup + off-site copy, uptime monitoring
- [ ] Region decision (Singapore vs Mumbai) once the above is measured
