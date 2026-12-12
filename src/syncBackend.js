import { getMasterDB } from './localDB.js';

/**
 * Which cloud a company syncs to.
 *
 * `firebase` — the original transport (default, and the only one that exists for
 *              every company today). `vps` — the WHATANAGENT "ACCPRO DATA CENTRE".
 *
 * The choice is stored on the company registry document as
 * `settings.syncBackend`, next to the existing `settings.isLive` flag, so every
 * existing `settings?.isLive` check keeps working untouched.
 */

const VPS_BASE_KEY = 'accpro_vps_base';
// Shipped default so the VPS option works without a console step. A user (or a build)
// can still point elsewhere with localStorage['accpro_vps_base'] or VITE_ACCPRO_VPS_URL.
const DEFAULT_VPS_BASE = 'https://whatanagent.duckdns.org';
const cache = new Map(); // companyId -> 'firebase' | 'vps'

export const normalizeSyncBackend = (value) => (value === 'vps' ? 'vps' : 'firebase');

/** Base URL of the ACCPRO endpoints on the WHATANAGENT VPS ('' = not configured). */
export const getVpsBaseUrl = () => {
    let raw = '';
    try {
        raw = (typeof localStorage !== 'undefined' && localStorage.getItem(VPS_BASE_KEY)) || '';
    } catch { raw = ''; }
    if (!raw) {
        try { raw = (import.meta.env && import.meta.env.VITE_ACCPRO_VPS_URL) || ''; } catch (_e) { raw = ''; }
    }
    if (!raw) raw = DEFAULT_VPS_BASE;
    return String(raw).trim().replace(/\/+$/, '');
};

/** True when this build has a VPS endpoint; the UI hides VPS actions otherwise. */
export const isVpsConfigured = () => !!getVpsBaseUrl();

export const rememberSyncBackend = (companyId, backend) => {
    if (!companyId) return;
    cache.set(String(companyId), normalizeSyncBackend(backend));
};

export const forgetSyncBackend = (companyId) => {
    cache.delete(String(companyId));
};

/** Cache-only view of the backend. Never awaits, defaults to Firebase. */
export const peekSyncBackend = (companyId) => cache.get(String(companyId || '')) || 'firebase';

/**
 * Resolve a company's backend. Unknown companies (and any registry read failure)
 * fall back to `firebase`, which is the pre-existing behaviour.
 */
export const readCompanySyncBackend = async (companyId) => {
    const key = String(companyId || '');
    if (!key) return 'firebase';
    if (cache.has(key)) return cache.get(key);
    try {
        const master = await getMasterDB();
        const company = await master.companies.findOne({ selector: { id: key } }).exec();
        const backend = normalizeSyncBackend(company?.settings?.syncBackend);
        cache.set(key, backend);
        return backend;
    } catch {
        return 'firebase';
    }
};

/** Persist the choice on the registry doc (best-effort; the cache routes regardless). */
export const writeCompanySyncBackend = async (companyId, backend) => {
    const key = String(companyId || '');
    const value = normalizeSyncBackend(backend);
    rememberSyncBackend(key, value);
    if (!key) return value;
    try {
        const master = await getMasterDB();
        const company = await master.companies.findOne({ selector: { id: key } }).exec();
        if (company) {
            const settings = company.toJSON().settings || {};
            await company.incrementalPatch({ settings: { ...settings, syncBackend: value } });
        }
    } catch (e) {
        console.warn('[SYNC] Could not persist syncBackend:', e?.message || e);
    }
    return value;
};
