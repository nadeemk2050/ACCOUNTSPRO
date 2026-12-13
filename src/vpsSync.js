import { auth } from './realFirebase.js';
import { onAuthStateChanged, signInAnonymously } from 'firebase/auth';
import { getMasterDB, getCompanyDB } from './localDB.js';
import { getVpsBaseUrl, rememberSyncBackend } from './syncBackend.js';
import { sqlite as sqliteBridge } from './sqliteBridge';

/**
 * ACCPRO → WHATANAGENT VPS ("ACCPRO DATA CENTRE") transport.
 *
 * Mirrors the public surface of liveSync.js (makeCompanyLive, syncCompanyDataDelta,
 * downloadLiveCompany, startLiveSync, …) against the HTTP API described in
 * docs/accpro-vps-sync-contract.md. Local RxDB stays the source of truth; this module
 * only moves records between the company DB and the VPS.
 *
 * Identity: the Firebase UID from the user's ID token. The VPS verifies that token
 * with firebase-admin and enforces the same company ownership rules Firebase does.
 * Licensing therefore keeps living in Firebase for VPS companies too.
 */

const MAX_BATCH = 2000;          // records per request (server accepts up to 2000)
const PUSH_CONCURRENCY = 3;      // uploads in flight at once
const PULL_PAGE = 500;
const REQUEST_TIMEOUT_MS = 30000;
const POLL_INTERVAL_MS = 15000;   // fallback poll (the live stream is the primary path)
const PUSH_DEBOUNCE_MS = 80;      // saved vouchers are uploaded almost immediately
const STREAM_RETRY_MS = 1500;     // reconnect quickly after a network interruption
const LAST_PULL_KEY = (companyId) => `accpro_vps_lastpull_${companyId}`;

/** Stable per-browser id, so the stream can skip notifications we caused ourselves. */
const DEVICE_ID = (() => {
    try {
        let id = localStorage.getItem('accpro_device_id');
        if (!id) {
            id = (typeof crypto !== 'undefined' && crypto.randomUUID)
                ? crypto.randomUUID()
                : `dev-${Date.now()}-${Math.random().toString(36).slice(2)}`;
            localStorage.setItem('accpro_device_id', id);
        }
        return id;
    } catch {
        return 'unknown-device';
    }
})();

const sqliteEnabled = (() => { try { return sqliteBridge.isAvailable(); } catch { return false; } })();
const timers = new Map();
const sessions = new Map();      // companyId -> live-sync session (watcher + stream)
const pullInFlight = new Set();  // companies pulling right now (suppresses echo pushes)

// ──────────────────────────────────────────────────────────────── transport

let authPromise = null;

const ensureAuth = async () => {
    if (!authPromise) {
        authPromise = (async () => {
            if (auth.currentUser) return auth.currentUser;
            return await new Promise((resolve, reject) => {
                const unsub = onAuthStateChanged(auth, (user) => {
                    if (user) { unsub(); resolve(user); }
                });
                signInAnonymously(auth).catch((err) => { unsub(); reject(err); });
            });
        })().catch((err) => { authPromise = null; throw err; });
    }
    return authPromise;
};

/** gzip a JSON body when it is large enough to be worth it (~64 KB). */
const gzipBody = async (text) => {
    if (typeof CompressionStream === 'undefined') return null;
    try {
        const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
        return await new Response(stream).arrayBuffer();
    } catch {
        return null;
    }
};

const request = async (path, { method = 'GET', body, query } = {}) => {
    const base = getVpsBaseUrl();
    if (!base) throw new Error('ACCPRO VPS is not configured (set accpro_vps_base or VITE_ACCPRO_VPS_URL).');

    const user = await ensureAuth();
    let token = '';
    try { token = await user.getIdToken(); } catch { token = ''; }

    const url = new URL(base + path);
    if (query) {
        Object.entries(query).forEach(([key, value]) => {
            if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
        });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
        // Accounting JSON compresses ~6-10x, so big batches are sent gzipped.
        let requestBody = null;
        let useGzip = false;
        if (body !== undefined) {
            const json = JSON.stringify(body);
            if (json.length > 65536) {
                const gzipped = await gzipBody(json);
                if (gzipped) { requestBody = gzipped; useGzip = true; }
            }
            if (!useGzip) requestBody = json;
        }

        const res = await fetch(url.toString(), {
            method,
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                // Stable identity across PCs: the ACCPRO licence, not the per-device auth UID.
                ...(typeof window !== 'undefined' && window.accproLicense?.email
                    ? { 'X-Accpro-License-Email': String(window.accproLicense.email) }
                    : {}),
                ...(typeof window !== 'undefined' && window.accproLicense?.serialKey
                    ? { 'X-Accpro-License-Key': String(window.accproLicense.serialKey) }
                    : {}),
                'X-Accpro-Device': DEVICE_ID,
                ...(useGzip ? { 'Content-Encoding': 'gzip' } : {})
            },
            body: requestBody === null ? undefined : requestBody,
            signal: controller.signal
        });
        const text = await res.text();
        let payload = null;
        try { payload = text ? JSON.parse(text) : null; } catch { payload = { raw: text }; }
        if (!res.ok) {
            const message = payload?.error || `${method} ${path} failed (${res.status})`;
            throw new Error(message);
        }
        return payload;
    } finally {
        clearTimeout(timer);
    }
};

export const isVpsReachable = async () => {
    try { await request('/api/accpro/health'); return true; } catch { return false; }
};

// ──────────────────────────────────────────────────────────────── registry

export const registerCompanyLiveOnVps = async ({ companyId, companyName, stats, createdBy }) => {
    return request('/api/accpro/registry', {
        method: 'POST',
        body: { companyId, name: companyName, stats: stats || null, createdBy: createdBy || '' }
    });
};

export const fetchLiveCompaniesFromVps = async () => {
    try {
        const res = await request('/api/accpro/registry');
        return (res?.companies || []).map((company) => ({ ...company, syncBackend: 'vps', cloudVisible: true }));
    } catch (e) {
        console.warn('[VPS] Could not read registry:', e?.message || e);
        return [];
    }
};

export const updateLiveCompanyStats = async (companyId, stats) => {
    try {
        return await request(`/api/accpro/registry/${encodeURIComponent(companyId)}`, { method: 'PATCH', body: { stats } });
    } catch (e) {
        return { success: false, error: e?.message || String(e) };
    }
};

export const removeCompanyFromFirebase = async (companyId) => {
    try {
        await request(`/api/accpro/company/${encodeURIComponent(companyId)}`, { method: 'DELETE' });
        return { success: true };
    } catch (e) {
        return { success: false, error: e?.message || String(e) };
    }
};

// ──────────────────────────────────────────────────────────────── records

const toWire = (rxdoc) => {
    const doc = rxdoc.toJSON ? rxdoc.toJSON() : rxdoc;
    return {
        id: doc.id,
        collectionName: doc.collectionName || '',
        data: doc.data !== undefined ? doc.data : {},
        timestamp: Number(doc.timestamp) || 0,
        lastSync: Number(doc.lastSync) || 0
    };
};

const PUSHED_KEY = (companyId) => `accpro_vps_pushed_${companyId}`;

/**
 * Everything with timestamp <= this watermark is already on the VPS. Using one
 * per-company number instead of writing lastSync on every record keeps a 13k
 * record upload from doing 13,000 individual IndexedDB writes.
 */
const readPushedWatermark = (companyId) => {
    try { return Number(localStorage.getItem(PUSHED_KEY(companyId)) || 0) || 0; } catch { return 0; }
};

const writePushedWatermark = (companyId, value) => {
    try { localStorage.setItem(PUSHED_KEY(companyId), String(Math.max(0, Number(value) || 0))); } catch { /* ignore */ }
};

const maxTimestamp = (docs) => docs.reduce((max, doc) => {
    const value = Number(doc?.timestamp) || 0;
    return value > max ? value : max;
}, 0);

/**
 * Upload docs in 2000-record chunks, three at a time. Each chunk is marked as
 * synced as soon as it lands, so an interrupted upload resumes from where it
 * stopped instead of starting over.
 */
const pushRecords = async (companyId, docs, onProgress, companyName = '', onChunkDone = null) => {
    const chunks = [];
    for (let i = 0; i < docs.length; i += MAX_BATCH) chunks.push(docs.slice(i, i + MAX_BATCH));

    let uploaded = 0;
    let nextIndex = 0;

    const worker = async () => {
        for (;;) {
            const index = nextIndex++;
            if (index >= chunks.length) return;

            const chunkDocs = chunks[index];
            await request(`/api/accpro/company/${encodeURIComponent(companyId)}/records`, {
                method: 'POST',
                // companyName lets the server create the registry row on the first batch
                // (records are pushed before the company is registered).
                body: { records: chunkDocs.map(toWire), ...(companyName ? { companyName } : {}) }
            });

            if (onChunkDone) {
                try { await onChunkDone(chunkDocs); } catch { /* resume mark is best-effort */ }
            }
            uploaded += chunkDocs.length;
            if (onProgress) onProgress(Math.min(uploaded, docs.length), docs.length);
        }
    };

    const workers = Math.max(1, Math.min(PUSH_CONCURRENCY, chunks.length));
    await Promise.all(Array.from({ length: workers }, () => worker()));
    return uploaded;
};

const readLastPull = (companyId) => {
    try { return Number(localStorage.getItem(LAST_PULL_KEY(companyId)) || 0) || 0; } catch { return 0; }
};

const writeLastPull = (companyId, value) => {
    try { localStorage.setItem(LAST_PULL_KEY(companyId), String(value)); } catch { /* ignore */ }
};

const applyPulledRecords = async (companyId, records) => {
    if (!Array.isArray(records) || records.length === 0) return 0;
    const companyDb = await getCompanyDB(companyId);
    if (!companyDb?.offline_records) throw new Error('Could not access company database.');

    const ids = records.map((record) => record.id);
    const existing = await companyDb.offline_records.findByIds(ids);
    const getExisting = (id) => (existing && typeof existing.get === 'function' ? existing.get(id) : existing?.[id]);

    const now = Date.now();
    const toInsert = [];
    const toUpdate = [];
    let applied = 0;
    const mirrored = [];

    for (const record of records) {
        if (!record?.id) continue;
        const local = getExisting(record.id);

        if (record.deleted) {
            if (local) { try { await local.remove(); } catch { /* already gone */ } }
            continue;
        }

        if (!local) {
            toInsert.push({
                id: record.id,
                collectionName: record.collectionName || 'unknown',
                data: record.data || {},
                timestamp: Number(record.timestamp) || now,
                // Marked as synced so the next push does not bounce it straight back.
                lastSync: now
            });
            continue;
        }

        const localJson = local.toJSON ? local.toJSON() : local;
        if ((Number(record.timestamp) || 0) > (Number(localJson.timestamp) || 0)) {
            toUpdate.push({
                id: record.id,
                collectionName: record.collectionName || localJson.collectionName,
                data: record.data || {},
                timestamp: Number(record.timestamp) || now,
                lastSync: now
            });
        }
    }

    // One bulk write (single IndexedDB transaction) instead of one per document.
    if (toUpdate.length) {
        const collection = companyDb.offline_records;
        try {
            if (typeof collection.bulkUpsert === 'function') {
                await collection.bulkUpsert(toUpdate);
                applied += toUpdate.length;
                mirrored.push(...toUpdate);
            } else {
                for (const doc of toUpdate) {
                    const local = getExisting(doc.id);
                    if (!local) continue;
                    await local.incrementalPatch(doc);
                    applied++;
                    mirrored.push(doc);
                }
            }
        } catch (e) {
            console.warn('[VPS] Bulk update failed, applying records one by one:', e?.message || e);
            for (const doc of toUpdate) {
                const local = getExisting(doc.id);
                if (!local) continue;
                try { await local.incrementalPatch(doc); applied++; mirrored.push(doc); } catch { /* skip */ }
            }
        }
    }

    if (toInsert.length) {
        try {
            await companyDb.offline_records.bulkInsert(toInsert);
            applied += toInsert.length;
            mirrored.push(...toInsert);
        } catch {
            for (const doc of toInsert) {
                try { await companyDb.offline_records.insert(doc); applied++; mirrored.push(doc); }
                catch { /* already present */ }
            }
        }
    }

    if (sqliteEnabled && mirrored.length) {
        try { await sqliteBridge.putRecords(String(companyId), mirrored); } catch { /* non-fatal */ }
    }

    return applied;
};

const pullRecords = async (companyId, since, onProgress) => {
    let cursor = Number(since) || 0;
    // Cursors used to be millisecond timestamps; seq numbers are small integers.
    // A legacy value would block every future pull, so start over.
    if (cursor > 1e12) cursor = 0;
    let pulled = 0;
    for (;;) {
        const res = await request(`/api/accpro/company/${encodeURIComponent(companyId)}/records`, {
            query: { since: cursor, limit: PULL_PAGE }
        });
        const records = res?.records || [];
        if (!records.length) break;

        pulled += await applyPulledRecords(companyId, records);

        // Records that just arrived must not be echoed back by the change watcher.
        const pulledMax = records.reduce((max, r) => Math.max(max, Number(r.timestamp) || 0), 0);
        if (pulledMax) writePushedWatermark(companyId, Math.max(readPushedWatermark(companyId), pulledMax));
        const next = Number(res?.cursor ?? records.reduce((max, r) => Math.max(max, Number(r.lastSync) || 0), cursor));
        if (!res?.hasMore || next <= cursor) {
            cursor = Math.max(cursor, next);
            break;
        }
        cursor = next;
        if (onProgress) onProgress(pulled);
    }
    writeLastPull(companyId, cursor);
    return pulled;
};

// ──────────────────────────────────────────────────────────── public API

const companyStats = (docs) => {
    const ledgerCols = ['parties', 'accounts', 'expenses', 'income_accounts', 'capital_accounts', 'asset_accounts', 'ledgers'];
    const voucherCols = ['invoices', 'payments', 'journal_vouchers', 'stock_journals', 'vouchers'];
    const ledgerDocs = docs.filter((d) => ledgerCols.includes(d.collectionName));
    const voucherDocs = docs.filter((d) => voucherCols.includes(d.collectionName));
    return {
        ledgers: ledgerDocs.length,
        vouchers: voucherDocs.length,
        logs: docs.filter((d) => d.collectionName === 'audit_logs' || d.collectionName === 'system_logs').length,
        records: docs.length,
        lastSyncedAt: Date.now()
    };
};

const liveJobs = new Map(); // companyId -> in-flight upload, so a double click cannot upload twice

export const makeCompanyLive = async (companyId, companyName, onProgress) => {
    const running = liveJobs.get(companyId);
    if (running) return running;

    const job = (async () => {
        try {
            const master = await getMasterDB();
            const existing = await master.companies.findOne({ selector: { id: companyId } }).exec();
            if (!existing) return { success: false, error: 'Company not found in local registry' };

            let allDocs = [];
            const companyDb = await getCompanyDB(companyId);
            if (companyDb?.offline_records) allDocs = await companyDb.offline_records.find().exec();

            const stats = companyStats(allDocs);
            const name = String(companyName || existing.name || 'Untitled Company').trim();

            if (onProgress) {
                onProgress(0, allDocs.length, {
                    ledgers: 0, totalLedgers: stats.ledgers,
                    vouchers: 0, totalVouchers: stats.vouchers
                });
            }

            const uploaded = await pushRecords(companyId, allDocs, (cur, total) => {
                if (onProgress) {
                    onProgress(cur, total, {
                        ledgers: Math.round((stats.ledgers * cur) / Math.max(1, total)),
                        totalLedgers: stats.ledgers,
                        vouchers: Math.round((stats.vouchers * cur) / Math.max(1, total)),
                        totalVouchers: stats.vouchers
                    });
                }
            }, name);

            // One number instead of marking 13,000 records individually.
            writePushedWatermark(companyId, maxTimestamp(allDocs.map((d) => d.toJSON())));

            await registerCompanyLiveOnVps({
                companyId,
                companyName: name,
                stats,
                createdBy: existing.createdBy || ''
            });

            const settings = existing.toJSON().settings || {};
            try {
                await existing.incrementalPatch({
                    settings: {
                        ...settings,
                        isLive: true,
                        syncBackend: 'vps',
                        backgroundSyncEnabled: settings.backgroundSyncEnabled ?? true
                    }
                });
            } catch (patchErr) {
                console.warn('[VPS] Could not mark company live locally:', patchErr?.message || patchErr);
            }
            rememberSyncBackend(companyId, 'vps');

            return { success: true, uploaded, syncBackend: 'vps' };
        } catch (err) {
            console.error('[VPS] makeCompanyLive failed:', err);
            return { success: false, error: err?.message || String(err) };
        }
    })();

    liveJobs.set(companyId, job);
    try {
        return await job;
    } finally {
        liveJobs.delete(companyId);
    }
};

export const syncCompanyDataDelta = async (companyId, onProgress) => {
    try {
        const companyDb = await getCompanyDB(companyId);
        if (!companyDb) throw new Error('Could not access company database.');

        const allDocs = await companyDb.offline_records.find().exec();
        const watermark = readPushedWatermark(companyId);
        const delta = allDocs.filter((rxdoc) => {
            const doc = rxdoc.toJSON();
            const ts = Number(doc.timestamp) || 0;
            // Records without a timestamp are pushed once; everything else only when
            // it is newer than the last successful push.
            return !ts || ts > watermark;
        });

        if (delta.length === 0) return { success: true, count: 0 };

        const count = await pushRecords(companyId, delta, onProgress);
        writePushedWatermark(companyId, Math.max(watermark, maxTimestamp(delta.map((d) => d.toJSON()))));
        return { success: true, count };
    } catch (err) {
        console.error('[VPS DELTA] Failed:', err);
        return { success: false, error: err?.message || String(err) };
    }
};

export const forceFullResync = async (companyId, onProgress) => {
    try {
        const companyDb = await getCompanyDB(companyId);
        if (!companyDb) throw new Error('Could not access company database.');

        const allDocs = await companyDb.offline_records.find().exec();
        const count = await pushRecords(companyId, allDocs, onProgress);
        writePushedWatermark(companyId, maxTimestamp(allDocs.map((d) => d.toJSON())));
        writeLastPull(companyId, 0);
        return { success: true, count };
    } catch (err) {
        console.error('[VPS FULL RESYNC] Failed:', err);
        return { success: false, error: err?.message || String(err) };
    }
};

export const downloadLiveCompany = async (companyId, companyName, onProgress) => {
    try {
        const master = await getMasterDB();
        const existing = await master.companies.findOne({ selector: { id: companyId } }).exec();

        const currentUserEmail = (typeof window !== 'undefined' && window.accproLicense?.email)
            ? window.accproLicense.email.toLowerCase()
            : (auth.currentUser?.email || '');

        // Same behaviour as the Firebase download: create the company locally under the
        // same id, or mark the existing one live, so a second PC can just pick it up.
        if (!existing) {
            await master.companies.insert({
                id: companyId,
                name: companyName || 'Untitled Company',
                createdAt: Date.now(),
                createdBy: currentUserEmail,
                settings: { isLive: true, syncBackend: 'vps', backgroundSyncEnabled: true }
            });
        } else {
            const settings = existing.settings || {};
            await existing.patch({
                name: companyName || existing.name,
                createdBy: existing.createdBy || currentUserEmail,
                settings: {
                    ...settings,
                    isLive: true,
                    syncBackend: 'vps',
                    backgroundSyncEnabled: settings.backgroundSyncEnabled ?? true
                }
            });
        }

        rememberSyncBackend(companyId, 'vps');
        writeLastPull(companyId, 0);
        const pulled = await pullRecords(companyId, 0, onProgress);
        return { success: true, downloaded: pulled, syncBackend: 'vps' };
    } catch (err) {
        console.error('[VPS DOWNLOAD] Failed:', err);
        return { success: false, error: err?.message || String(err) };
    }
};

const pullNow = async (companyId) => {
    const session = sessions.get(companyId);
    if (session?.stopped) return;
    if (pullInFlight.has(companyId)) return;
    pullInFlight.add(companyId);
    try {
        await pullRecords(companyId, readLastPull(companyId));
    } catch (e) {
        console.warn(`[VPS] Pull failed for ${companyId}:`, e?.message || e);
    } finally {
        pullInFlight.delete(companyId);
    }
};

/** Upload just the documents that changed locally, moments after they change. */
const flushPending = async (companyId) => {
    const session = sessions.get(companyId);
    if (!session || session.stopped) return;

    const ids = Array.from(session.pending);
    session.pending.clear();
    if (!ids.length) return;

    try {
        const companyDb = await getCompanyDB(companyId);
        if (!companyDb?.offline_records) return;

        const found = await companyDb.offline_records.findByIds(ids);
        const docs = ids
            .map((id) => (found && typeof found.get === 'function' ? found.get(id) : found?.[id]))
            .filter(Boolean);
        if (!docs.length) return;

        const watermark = readPushedWatermark(companyId);
        const fresh = docs.filter((doc) => {
            const ts = Number(doc.toJSON().timestamp) || 0;
            return !ts || ts > watermark;
        });
        if (!fresh.length) return;

        await pushRecords(companyId, fresh);
        writePushedWatermark(companyId, Math.max(watermark, maxTimestamp(fresh.map((d) => d.toJSON()))));
        session.retryDelay = 1000;
    } catch (e) {
        // Re-queue and retry with backoff instead of waiting for the next poll.
        ids.forEach((id) => session.pending.add(id));
        session.retryDelay = Math.min((session.retryDelay || 1000) * 2, 30000);
        if (session.flushTimer) clearTimeout(session.flushTimer);
        session.flushTimer = setTimeout(() => { flushPending(companyId); }, session.retryDelay);
        console.warn(`[VPS] Instant push failed for ${companyId} (retry in ${session.retryDelay} ms):`, e?.message || e);
    }
};

/**
 * Live change feed. Uses fetch + ReadableStream instead of EventSource so the
 * Authorization and licence headers can be sent as usual.
 */
const startRecordSocket = (companyId, session) => {
    let socket = null;
    let aborted = false;
    let delay = STREAM_RETRY_MS;
    let reconnectTimer = null;
    let fallbackStarted = false;

    const startFallback = () => {
        if (aborted || session.stopped || fallbackStarted) return;
        fallbackStarted = true;
        session.abortStream = startRecordStream(companyId, session);
    };

    const connect = async () => {
        if (aborted || session.stopped) return;
        try {
            const base = getVpsBaseUrl();
            if (!base) throw new Error('VPS not configured');

            const user = await ensureAuth();
            const token = await user.getIdToken();
            const licence = (typeof window !== 'undefined' && window.accproLicense) || {};
            const protocol = base.startsWith('https://') ? 'wss://' : 'ws://';
            const wsBase = protocol + base.replace(/^https?:\/\//, '').replace(/\/+$/, '');
            const url = new URL(`${wsBase}/api/accpro/ws/${encodeURIComponent(companyId)}`);
            url.searchParams.set('token', token);
            if (licence.email) url.searchParams.set('licenseEmail', String(licence.email));
            if (licence.serialKey) url.searchParams.set('licenseKey', String(licence.serialKey));

            socket = new WebSocket(url.toString());
            socket.onopen = () => {
                delay = STREAM_RETRY_MS;
                fallbackStarted = false;
                if (session.abortStream) {
                    try { session.abortStream(); } catch { /* already closed */ }
                    session.abortStream = null;
                }
            };
            socket.onmessage = async (event) => {
                try {
                    const payload = JSON.parse(String(event.data || '{}'));
                    const origin = payload?.origin || '';
                    if (origin && origin === DEVICE_ID) return;

                    if (Array.isArray(payload?.records) && payload.records.length) {
                        await applyPulledRecords(companyId, payload.records);
                        const cursor = Number(payload.cursor) || 0;
                        if (cursor) writeLastPull(companyId, cursor);
                        const pushedMax = payload.records.reduce((max, record) =>
                            Math.max(max, Number(record.timestamp) || 0), 0);
                        if (pushedMax) {
                            writePushedWatermark(companyId, Math.max(readPushedWatermark(companyId), pushedMax));
                        }
                    } else if (payload?.connected) {
                        return;
                    } else {
                        await pullNow(companyId);
                    }
                } catch (e) {
                    console.warn('[VPS] WebSocket change handling failed:', e?.message || e);
                    await pullNow(companyId);
                }
            };
            socket.onerror = () => {
                try { socket.close(); } catch { /* already closed */ }
            };
            socket.onclose = () => {
                if (aborted || session.stopped) return;
                reconnectTimer = setTimeout(connect, delay);
                delay = Math.min(delay * 2, 30000);
                startFallback();
            };
        } catch (e) {
            console.warn('[VPS] WebSocket connection failed:', e?.message || e);
            reconnectTimer = setTimeout(connect, delay);
            delay = Math.min(delay * 2, 30000);
            startFallback();
        }
    };

    connect();
    return () => {
        aborted = true;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        try { socket?.close(); } catch { /* already closed */ }
        if (session.abortStream) {
            try { session.abortStream(); } catch { /* already closed */ }
            session.abortStream = null;
        }
    };
};

const startRecordStream = (companyId, session) => {
    const controller = new AbortController();
    let aborted = false;

    (async () => {
        let delay = STREAM_RETRY_MS; // exponential reconnect, capped at 30s
        while (!aborted && !session.stopped) {
            try {
                const base = getVpsBaseUrl();
                if (!base) throw new Error('VPS not configured');

                const user = await ensureAuth();
                const token = await user.getIdToken();
                const licence = (typeof window !== 'undefined' && window.accproLicense) || {};

                const url = new URL(`${base}/api/accpro/company/${encodeURIComponent(companyId)}/stream`);
                if (licence.email) url.searchParams.set('licenseEmail', String(licence.email));
                if (licence.serialKey) url.searchParams.set('licenseKey', String(licence.serialKey));

                const res = await fetch(url.toString(), {
                    headers: {
                        Accept: 'text/event-stream',
                        ...(token ? { Authorization: `Bearer ${token}` } : {}),
                        ...(licence.email ? { 'X-Accpro-License-Email': String(licence.email) } : {}),
                        ...(licence.serialKey ? { 'X-Accpro-License-Key': String(licence.serialKey) } : {})
                    },
                    signal: controller.signal
                });
                if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
                delay = STREAM_RETRY_MS;

                const reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';

                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });

                    let index;
                    while ((index = buffer.indexOf('\n\n')) >= 0) {
                        const message = buffer.slice(0, index);
                        buffer = buffer.slice(index + 2);
                        const dataLine = message.split('\n').find((line) => line.startsWith('data:'));
                        if (!dataLine) continue; // heartbeat comment

                        let payload = {};
                        try { payload = JSON.parse(dataLine.slice(5).trim()) || {}; } catch { payload = {}; }
                        const origin = payload?.origin || '';
                        if (origin && origin === DEVICE_ID) continue; // our own push

                        if (Array.isArray(payload?.records) && payload.records.length) {
                            await applyPulledRecords(companyId, payload.records);
                            const cursor = Number(payload.cursor) || 0;
                            if (cursor) writeLastPull(companyId, cursor);
                            const pushedMax = payload.records.reduce((max, record) =>
                                Math.max(max, Number(record.timestamp) || 0), 0);
                            if (pushedMax) {
                                writePushedWatermark(companyId, Math.max(readPushedWatermark(companyId), pushedMax));
                            }
                        } else {
                            await pullNow(companyId);
                        }
                    }
                }
            } catch (e) {
                if (aborted || session.stopped) return;
                console.warn(`[VPS] Live stream lost for ${companyId}, retrying:`, e?.message || e);
            }

            await new Promise((resolve) => setTimeout(resolve, delay));
            delay = Math.min(delay * 2, 30000);
        }
    })();

    return () => {
        aborted = true;
        try { controller.abort(); } catch { /* already closed */ }
    };
};

export const startLiveSync = async (companyId) => {
    stopLiveSync(companyId);

    const session = { stopped: false, pending: new Set(), flushTimer: null, watcher: null, timer: null, abortStream: null, abortSocket: null };
    sessions.set(companyId, session);

    // 1. Instant push: a saved voucher is uploaded ~800 ms later.
    try {
        const companyDb = await getCompanyDB(companyId);
        if (companyDb?.offline_records) {
            session.watcher = companyDb.offline_records.$.subscribe((changeEvent) => {
                // Echoes are filtered later by the watermark, so genuine saves are
                // never dropped just because a pull happens to be running.
                if (session.stopped) return;
                const id = changeEvent?.documentId;
                if (!id) return;
                session.pending.add(id);
                if (session.flushTimer) clearTimeout(session.flushTimer);
                session.flushTimer = setTimeout(() => { flushPending(companyId); }, PUSH_DEBOUNCE_MS);
            });
        }
    } catch (e) {
        console.warn(`[VPS] Could not watch ${companyId}:`, e?.message || e);
    }

    // 2. Instant pull: WebSocket carries the changed records directly. SSE
    // remains a fallback for networks/proxies that do not permit WebSockets.
    session.abortSocket = startRecordSocket(companyId, session);
    session.timer = setInterval(() => { pullNow(companyId); }, POLL_INTERVAL_MS);

    pullNow(companyId);
};

export const stopLiveSync = (companyId) => {
    const session = sessions.get(companyId);
    if (session) {
        session.stopped = true;
        if (session.timer) clearInterval(session.timer);
        if (session.flushTimer) clearTimeout(session.flushTimer);
        try { session.watcher?.unsubscribe?.(); } catch { /* ignore */ }
        try { session.abortStream?.(); } catch { /* ignore */ }
        try { session.abortSocket?.(); } catch { /* ignore */ }
        sessions.delete(companyId);
    }

    const timer = timers.get(companyId);
    if (timer) { clearInterval(timer); timers.delete(companyId); }
};

export const abortCompanySync = async () => ({ success: true });

// Recycle-bin / cloud-backup flows are Firebase-specific for now; VPS companies
// fail loudly instead of silently doing the wrong thing.
const notImplemented = (what) => async () => ({
    success: false,
    error: `${what} is not available for WHATANAGENT VPS companies yet.`
});

export const exportCloudCompanyFullBackup = notImplemented('Cloud backup export');
export const moveCompanyToCloudRecycleBin = notImplemented('Cloud recycle bin');
export const restoreCompanyFromCloudRecycleBin = notImplemented('Cloud recycle bin restore');
export const purgeExpiredRecycleBinCompanies = async () => ({ success: true, purged: 0 });

export const registerCompanyAsLiveInFirestore = registerCompanyLiveOnVps;
