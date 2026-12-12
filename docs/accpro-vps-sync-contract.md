# ACCPRO → WHATANAGENT VPS sync contract

Status: **client implemented, server not yet**. This document is the spec for
`accpro.mjs` on the WHATANAGENT server (`C:\app2026\WHATANAGENT`, deployed to
`whatanagent.duckdns.org`). Build the server against this file; the client
(`src/vpsSync.js`) already speaks it.

## 1. Model

- A company has exactly **one** cloud home. `settings.syncBackend` on the local
  registry doc is `'firebase'` (default) or `'vps'`. It is set when the company
  is made live and never toggled afterwards.
- Local RxDB remains the source of truth. The VPS is a mirror + delta feed.
- Firebase keeps **auth and licensing** for both kinds of company. The VPS only
  stores company records. This is deliberate: it keeps the licence gate intact.
- There is no dual-write. A company never appears in both registries.

## 2. Base URL and configuration

- Server prefix: `/api/accpro`
- Client base URL resolution (first match wins):
  1. `localStorage['accpro_vps_base']`
  2. build-time `VITE_ACCPRO_VPS_URL`
- Example: `https://whatanagent.duckdns.org`
- When no base URL is configured, every VPS action is hidden in the UI and all
  routing falls back to Firebase.

## 3. Authentication and authorization

- Every request sends `Authorization: Bearer <Firebase ID token>`.
- The server verifies the token with `firebase-admin` (already a dependency of
  WHATANAGENT): `admin.auth().verifyIdToken(token)`.
- `uid` and `email` come from the verified token — never from the request body.
- A company is owned by the UID that registered it (`ownerUid`). Requests for a
  company the caller does not own return `403`. Developer overrides, if any,
  live server-side only.
- Reject `401` for a missing/invalid token. Never trust `companyId` alone.

## 4. Record shape (identical to the RxDB document)

```json
{
  "id": "uuid",
  "collectionName": "invoices",
  "data": { "...": "the voucher / master" },
  "timestamp": 1765000000000,
  "lastSync": 1765000001000,
  "deleted": false
}
```

- `timestamp` is the client's last-write time (ms). It drives conflict resolution.
- `lastSync` is client bookkeeping; the server ignores it for ordering.
- `deleted` is an optional tombstone. Absent = live record.

## 5. Endpoints

### `GET /api/accpro/health`
```json
{ "ok": true, "version": "1.0.0", "time": 1765000000000 }
```

### `GET /api/accpro/registry`
Companies owned by the caller (both `ownerUid` and `ownerEmail` matching).
```json
{
  "companies": [
    {
      "id": "company-uuid",
      "name": "FIGO 1",
      "ownerUid": "firebase-uid",
      "ownerEmail": "user@example.com",
      "createdBy": "user@example.com",
      "stats": { "ledgers": 12, "vouchers": 40, "logs": 3, "records": 55, "lastSyncedAt": 1765000000000 },
      "recordCount": 55,
      "lastSyncedAt": 1765000000000,
      "createdAt": 1764000000000,
      "updatedAt": 1765000000000
    }
  ]
}
```

### `POST /api/accpro/registry`
Creates or updates the registry entry (idempotent by `companyId`).
```json
// request
{ "companyId": "company-uuid", "name": "FIGO 1", "stats": { "...": 0 }, "createdBy": "user@example.com" }
// response
{ "ok": true, "company": { "id": "company-uuid", "...": "as above" } }
```

### `PATCH /api/accpro/registry/:companyId`
Partial update of `name` and/or `stats`.
```json
{ "ok": true }
```

### `DELETE /api/accpro/registry/:companyId`
Removes the company and all of its records.
```json
{ "ok": true }
```

### `GET /api/accpro/company/:companyId/records?since=<ms>&limit=<n>`
Delta read. Returns records whose server `updated_at > since`, ordered by
`updated_at`, capped at `limit` (default 500, max 1000).

```json
{
  "records": [ { "id": "uuid", "collectionName": "invoices", "data": {}, "timestamp": 1765000000000, "deleted": false } ],
  "cursor": 1765000000123,
  "hasMore": false
}
```
- `cursor` is the highest `updated_at` in the page (or `since` when empty).
- The client treats response `updated_at` as the next `since`, so this field is
  the only ordering contract that matters.

### `POST /api/accpro/company/:companyId/records`
Batch upsert (idempotent on `(companyId, id)`).
```json
// request
{ "records": [ { "id": "uuid", "collectionName": "invoices", "data": {}, "timestamp": 1765000000000 } ] }
// response
{ "ok": true, "upserted": 400, "cursor": 1765000000123 }
```
- Max 500 records per call; body ≤ 12 MB (same ceiling OTACCOUNT uses).
- Per record: `updated_at = now`. Do **not** use the client `timestamp` as
  `updated_at`, otherwise a clock-skewed device can starve other devices.
- `deleted: true` upserts the tombstone rather than removing the row, so the
  delete propagates to other devices on their next pull.

### `DELETE /api/accpro/company/:companyId`
Drops every record for the company (registry entry is removed separately).
```json
{ "ok": true }
```

## 6. Error envelope

```json
{ "error": "human readable message" }
```

| Status | Meaning |
|---|---|
| 400 | malformed JSON / missing `companyId` or `records` |
| 401 | missing or invalid Firebase ID token |
| 403 | caller does not own this company |
| 404 | unknown company |
| 413 | payload over the limit |
| 429 | rate limited |
| 503 | maintenance / storage unavailable |

Never return a 200 with an error body — the client treats non-2xx as failure and
retries the batch.

## 7. Storage on the server

Recommended: SQLite via `node:sqlite` (already used by `commissionApi.mjs` and
`contactStore.mjs`), one database per deployment under `data/accpro/accpro.db`.

```sql
CREATE TABLE IF NOT EXISTS accpro_company (
  company_id   TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  owner_uid    TEXT NOT NULL,
  owner_email  TEXT,
  created_by   TEXT,
  stats        TEXT,
  record_count INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  last_synced_at INTEGER
);

CREATE TABLE IF NOT EXISTS accpro_record (
  company_id      TEXT NOT NULL,
  id              TEXT NOT NULL,
  collection_name TEXT NOT NULL,
  body            TEXT NOT NULL,
  doc_ts          INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, id)
);

CREATE INDEX IF NOT EXISTS idx_accpro_record_updated
  ON accpro_record (company_id, updated_at);
```

- `PRAGMA journal_mode = WAL;` and a periodic `VACUUM`/backup job.
- Do not store the whole company as one JSON file: rewriting a multi-MB file on
  every voucher save is the bottleneck this design exists to avoid.
- Keep the same `MAX_BODY` guard (12 MB) as the rest of the server.

## 8. Client responsibilities (already implemented)

| Client function (`src/vpsSync.js`) | Uses |
|---|---|
| `makeCompanyLive` | push all records in 400-record batches, then `POST /registry`, then sets `isLive` + `syncBackend: 'vps'` locally |
| `syncCompanyDataDelta` | push docs where `!lastSync \|\| lastSync < timestamp` |
| `forceFullResync` | push every record, reset the pull cursor |
| `downloadLiveCompany` | page `GET /records` and upsert locally (remote wins on newer `timestamp`) |
| `startLiveSync` | 45 s loop: push delta, then pull delta |
| `registerCompanyLiveOnVps` | `POST /registry` (also used on rename) |
| `fetchLiveCompaniesFromVps` | `GET /registry` for the merged live list |

Routing lives in `src/sync/index.js`; the choice lives in
`settings.syncBackend` (`src/syncBackend.js`).

## 9. Acceptance tests

1. `GET /health` without a token → `401`.
2. `POST /registry` with a valid token → company appears in `GET /registry` for
   that user and **not** for another user.
3. Push 3 records → same 3 come back from `GET /records?since=0`.
4. Push the same `id` twice with a newer `timestamp` → one row, newest body.
5. Push `deleted: true` → other device removes it on next pull.
6. `GET /records?limit=2` on 5 records → 2 records, `hasMore: true`, next call
   with the returned `cursor` continues without gaps or repeats.
7. Kill the server → client keeps working locally, retries later, no data loss.

## 10. Known gaps (deliberately out of phase 1)

- Moving an existing live company between Firebase and the VPS (export → import
  → verify → switch). Until this exists, the backend is permanent per company.
- Media/PDF/logo storage endpoints.
- Auto-creating a brand-new local company from a VPS download (today the
  company must exist locally; `downloadLiveCompany` says so explicitly).
- Recycle bin / cloud-backup export for VPS companies (the client returns a
  clear "not available yet" error rather than doing something wrong).
- Server-Sent Events instead of the 45 s poll.
- Per-company quotas and rate limiting.
