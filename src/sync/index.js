import * as firebaseSync from '../liveSync.js';
import * as vpsSync from '../vpsSync.js';
import {
    readCompanySyncBackend,
    rememberSyncBackend,
    peekSyncBackend,
    isVpsConfigured,
    normalizeSyncBackend
} from '../syncBackend.js';

/**
 * Transport facade.
 *
 * Every existing import from './liveSync.js' keeps working unchanged — the whole
 * Firebase module is re-exported below. Only the per-company operations are
 * overridden so they can be routed to the selected backend:
 *
 *   settings.syncBackend === 'vps'  →  WHATANAGENT VPS (vpsSync.js)
 *   anything else / missing         →  Firebase (liveSync.js, the original path)
 *
 * With no VPS configured, every route resolves to `firebaseSync`, so behaviour is
 * identical to before this file existed.
 */

export * from '../liveSync.js';
export { isVpsConfigured, getVpsBaseUrl, rememberSyncBackend } from '../syncBackend.js';
export { registerCompanyLiveOnVps, fetchLiveCompaniesFromVps, isVpsReachable } from '../vpsSync.js';

const VPS_REGISTRY_POLL_MS = 60000;

const routeFor = async (companyId) => {
    if (!isVpsConfigured()) return firebaseSync;
    const backend = await readCompanySyncBackend(companyId);
    return backend === 'vps' ? vpsSync : firebaseSync;
};

/**
 * Synchronous route for the fire-and-forget lifecycle calls. Uses the cached
 * backend only, so `stopLiveSync` stays synchronous exactly as it always was and
 * a Firebase-only build never touches the registry.
 */
const routeSync = (companyId) => {
    if (!isVpsConfigured()) return firebaseSync;
    return peekSyncBackend(companyId) === 'vps' ? vpsSync : firebaseSync;
};

const tagRegistry = (companies, backend) =>
    (companies || []).map((company) => ({ ...company, syncBackend: company.syncBackend || backend }));

/** Keep the in-memory router in step with what the registries say. */
const rememberRegistryBackends = (companies) => {
    (companies || []).forEach((company) => {
        if (!company?.id) return;
        rememberSyncBackend(company.id, company.syncBackend || 'firebase');
    });
};

// ────────────────────────────────────────────── company-scoped operations

export const makeCompanyLive = async (companyId, companyName, onProgress, knownStats = null, backend = 'firebase') => {
    if (normalizeSyncBackend(backend) === 'vps') {
        if (!isVpsConfigured()) return { success: false, error: 'ACCPRO VPS is not configured in this build.' };
        return vpsSync.makeCompanyLive(companyId, companyName, onProgress, knownStats);
    }
    rememberSyncBackend(companyId, 'firebase');
    return firebaseSync.makeCompanyLive(companyId, companyName, onProgress, knownStats);
};

export const syncCompanyDataDelta = async (companyId, onProgress) =>
    (await routeFor(companyId)).syncCompanyDataDelta(companyId, onProgress);

export const forceFullResync = async (companyId, onProgress) =>
    (await routeFor(companyId)).forceFullResync(companyId, onProgress);

export const downloadLiveCompany = async (companyId, companyName, onProgress, backendHint) => {
    // The live-registry row knows where the company lives, even before it exists on this
    // PC — use that hint instead of the (still empty) local registry.
    const hint = backendHint ? normalizeSyncBackend(backendHint) : null;
    if (hint === 'vps' && isVpsConfigured()) {
        return vpsSync.downloadLiveCompany(companyId, companyName, onProgress);
    }
    if (hint === 'firebase') {
        return firebaseSync.downloadLiveCompany(companyId, companyName, onProgress);
    }
    return (await routeFor(companyId)).downloadLiveCompany(companyId, companyName, onProgress);
};

export const startLiveSync = async (companyId) =>
    (await routeFor(companyId)).startLiveSync(companyId);

export const stopLiveSync = (companyId) =>
    routeSync(companyId).stopLiveSync(companyId);

export const abortCompanySync = (companyId) =>
    routeSync(companyId).abortCompanySync(companyId);

export const updateLiveCompanyStats = async (companyId, stats) =>
    (await routeFor(companyId)).updateLiveCompanyStats(companyId, stats);

export const removeCompanyFromFirebase = async (companyId) =>
    (await routeFor(companyId)).removeCompanyFromFirebase(companyId);

export const exportCloudCompanyFullBackup = async (companyId, companyName, exportedBy) =>
    (await routeFor(companyId)).exportCloudCompanyFullBackup(companyId, companyName, exportedBy);

export const moveCompanyToCloudRecycleBin = async (companyId, deletedBy) =>
    (await routeFor(companyId)).moveCompanyToCloudRecycleBin(companyId, deletedBy);

export const restoreCompanyFromCloudRecycleBin = async (companyId) =>
    (await routeFor(companyId)).restoreCompanyFromCloudRecycleBin(companyId);

export const purgeExpiredRecycleBinCompanies = async (recycledCompanies) =>
    firebaseSync.purgeExpiredRecycleBinCompanies(recycledCompanies);

/**
 * Renaming a live company must update whichever registry actually holds it.
 * Falls back to Firebase when the company is local only (existing behaviour).
 */
export const registerCompanyAsLiveInFirestore = async (companyId, companyName, stats) => {
    // Fast path: no VPS in this build → behave exactly like before, no extra read.
    if (!isVpsConfigured()) return firebaseSync.registerCompanyAsLiveInFirestore(companyId, companyName, stats);
    const backend = await readCompanySyncBackend(companyId);
    if (backend === 'vps') {
        return vpsSync.registerCompanyLiveOnVps({ companyId, companyName, stats });
    }
    return firebaseSync.registerCompanyAsLiveInFirestore(companyId, companyName, stats);
};

// ──────────────────────────────────────────────────────────── live registry

/**
 * Both registries, merged. Each row carries `syncBackend` so the UI can badge it
 * and so downloadLiveCompany() knows where to pull from.
 */
export const fetchLiveCompaniesFromFirestore = async () => {
    const [firebaseCompanies, vpsCompanies] = await Promise.all([
        firebaseSync.fetchLiveCompaniesFromFirestore().catch(() => []),
        isVpsConfigured() ? vpsSync.fetchLiveCompaniesFromVps().catch(() => []) : Promise.resolve([])
    ]);

    const seen = new Set();
    const merged = [];
    for (const company of [...tagRegistry(firebaseCompanies, 'firebase'), ...tagRegistry(vpsCompanies, 'vps')]) {
        if (company?.id && seen.has(company.id)) continue;
        if (company?.id) seen.add(company.id);
        merged.push(company);
    }
    rememberRegistryBackends(merged);
    return merged;
};

/**
 * Live-registry subscription: Firestore snapshots (unchanged) plus a light poll of
 * the VPS registry when one is configured. Returns a single unsubscribe function.
 */
export const subscribeLiveRegistry = (callback) => {
    if (typeof callback !== 'function') return () => {};

    let latestFirebase = [];
    let latestVps = [];
    let cancelled = false;

    const emit = () => {
        if (cancelled) return;
        const seen = new Set();
        const merged = [];
        for (const company of [...tagRegistry(latestFirebase, 'firebase'), ...tagRegistry(latestVps, 'vps')]) {
            if (company?.id && seen.has(company.id)) continue;
            if (company?.id) seen.add(company.id);
            merged.push(company);
        }
        rememberRegistryBackends(merged);
        callback(merged);
    };

    let unsubFirebase = () => {};
    try {
        unsubFirebase = firebaseSync.subscribeLiveRegistry((companies) => {
            latestFirebase = Array.isArray(companies) ? companies : [];
            emit();
        });
    } catch (e) {
        console.error('[SYNC] Firebase registry subscription failed:', e);
    }

    let timer = null;
    const pollVps = async () => {
        try {
            latestVps = await vpsSync.fetchLiveCompaniesFromVps();
            emit();
        } catch { /* VPS offline: keep showing the Firebase list */ }
    };
    if (isVpsConfigured()) {
        pollVps();
        timer = setInterval(pollVps, VPS_REGISTRY_POLL_MS);
    }

    return () => {
        cancelled = true;
        if (timer) clearInterval(timer);
        try { unsubFirebase(); } catch { /* ignore */ }
    };
};
