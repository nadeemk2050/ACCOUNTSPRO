/**
 * appVersion.js — the ONE place the app version is written.
 *
 * Every screen that shows a version (header, What's New, registers, feature
 * catalogue, licence gate, user manual…) imports from here, so a release only
 * has to change this file, package.json and public/version.json.
 *
 * Keep the three in step:
 *   · package.json            "2.8.37"
 *   · public/version.json     "V2.8.37"
 *   · this file               APP_VERSION / APP_VERSION_LABEL
 */
export const APP_VERSION = '2.8.37';
export const APP_VERSION_LABEL = 'V2.8.37';

const parts = (v) => String(v || '')
    .replace(/^[vV]/, '')
    .split('.')
    .map(n => parseInt(n, 10) || 0);

/** True when `a` is a strictly newer version than `b` (2.8.37 > 2.8.33). */
export const isNewerVersion = (a, b) => {
    const A = parts(a);
    const B = parts(b);
    const len = Math.max(A.length, B.length);
    for (let i = 0; i < len; i++) {
        const x = A[i] || 0;
        const y = B[i] || 0;
        if (x > y) return true;
        if (x < y) return false;
    }
    return false;
};
