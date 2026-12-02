import { APP_VERSION } from './appVersion';
import React, { useState } from 'react';
import {
    X, Package, Filter, Download, 
    Printer, Calendar, ChevronRight, ChevronLeft,
    TrendingUp, BarChart3, Layers, Box, Archive,
    FileSearch, Info, AlertCircle, Clock, List, Recycle, Plus, Trash2, FileSpreadsheet, FileText
} from 'lucide-react';
import { 
    getFirestore, collection, query, where, onSnapshot, orderBy,
    doc, updateDoc, getDoc, getDocs, limit, addDoc, setDoc, serverTimestamp, deleteDoc, deleteField, writeBatch
} from 'firebase/firestore';
import { RefreshCw, Check } from 'lucide-react';
import { createPortal } from 'react-dom';
import {
    usePackageLabel,
    setPackageLabel,
    packageLabelFromProfile,
    getPackageLabelSingular,
    getPackageLabelPlural,
    getPackageLabelCompany,
    cachePackageLabelLocally
} from './packageLabel';

import { confirmAction } from './ui/ConfirmDialog';
// Password required to change the finished-package wording.
const PACKAGE_NAME_PASSWORD = 'abcd';
// Reusable containers are ALWAYS called this, whatever the finished package is renamed to.
const REUSABLE_CONTAINER_LABEL = 'Reusable Dustbins';
const PackagingSmartReportModal = ({ 
    isOpen, onClose, zIndex = 1500, currencySymbol = 'AED',
    user, subUser, dataOwnerId, products, units, launchView, companyProfile, showToast
}) => {
    const [activeTab, setActiveTab] = useState('jumbo_bags');
    // Opens straight into the Filled Bags Inventory Intelligence dashboard — the old
    // "Module Under Development" launcher / tabs page is skipped.
    const [isDeepAnalysing, setIsDeepAnalysing] = useState(true);
    // Reconciliation panel can be collapsed with its own heading (kept open by default).
    const [showReconPanel, setShowReconPanel] = useState(true);
    // Finished-package wording ("Bags" can be renamed to Pipes / Rolls / ...)
    const packageLabel = usePackageLabel();
    const packageLabelSingular = getPackageLabelSingular();
    const [showRenameDialog, setShowRenameDialog] = useState(false);
    const [renameStage, setRenameStage] = useState('confirm'); // 'confirm' | 'password' | 'edit'
    const [renameValue, setRenameValue] = useState('');
    const [renamePassword, setRenamePassword] = useState('');
    const [renamePasswordError, setRenamePasswordError] = useState('');
    const [renameSaving, setRenameSaving] = useState(false);
    const [viewingDetail, setViewingDetail] = useState(null); // 'jumbo_in', 'jumbo_out', 'manuf_reg', 'ready_stock', 'jumbo_allocated', 'reusable_bags'
    const [dateRange, setDateRange] = useState({ 
        from: '2025-01-01', 
        to: new Date().toISOString().split('T')[0]
    });
    const [showManufSummary, setShowManufSummary] = useState(false);

    // ── DASHBOARD MODULE SHORTCUTS ──────────────────────────────────────────
    //   I = JBW Inventory (IN)   O = Jumbo Bags Outflow   U = Reusable Jumbo Bags
    //   R = Ready Stock Balance  P = Production Register
    React.useEffect(() => {
        if (!isOpen || !isDeepAnalysing || viewingDetail) return;
        const actions = {
            i: () => setViewingDetail('jumbo_in'),
            o: () => { setReadyStockSubTab('out'); setViewMode('detail'); setViewingDetail('jumbo_out'); },
            u: () => setViewingDetail('reusable_bags'),
            r: () => { setReadyStockSubTab('remaining'); setViewMode('summary'); setViewingDetail('ready_stock'); },
            p: () => setViewingDetail('manuf_reg')
        };
        const onKey = (e) => {
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            const t = document.activeElement;
            if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
            const fn = actions[String(e.key || '').toLowerCase()];
            if (fn) { e.preventDefault(); fn(); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isOpen, isDeepAnalysing, viewingDetail]);

    // --- Reusable Bags state ---
    const [reusableBags, setReusableBags] = useState([]);
    const [legacyReusableBags, setLegacyReusableBags] = useState([]); // registry records outside the active owner scope
    const [showMakeReusableModal, setShowMakeReusableModal] = useState(false);
    const [selectedReusableBag, setSelectedReusableBag] = useState(null);
    const [reusableSubTab, setReusableSubTab] = useState('all'); // 'all' | 'deactivated'
    const [newReusableBagNo, setNewReusableBagNo] = useState('');
    const [savingReusable, setSavingReusable] = useState(false);
    
    // Data States
    const [bags, setBags] = useState([]);
    const [stockJournals, setStockJournals] = useState([]);
    const [salesInvoices, setSalesInvoices] = useState([]);
    const [loading, setLoading] = useState(true);
    const [expandedVchId, setExpandedVchId] = useState(null);
    const [searchTerm, setSearchTerm] = useState('');
    const [viewBagListVch, setViewBagListVch] = useState(null); // The voucher object to show bags for
    const [sortConfig, setSortConfig] = useState({ key: 'date', direction: 'desc' });
    const [viewMode, setViewMode] = useState('detail'); // 'detail' or 'summary'
    const [readyStockSubTab, setReadyStockSubTab] = useState('remaining'); // 'in', 'out', 'remaining'
    const [selectedReadyStockProductId, setSelectedReadyStockProductId] = useState('');
    const [deleteBagPrompt, setDeleteBagPrompt] = useState(null);
    const [deletePassword, setDeletePassword] = useState('');
    const [bagDeleteTarget, setBagDeleteTarget] = useState('jumbo_bags');
    const [detailModal, setDetailModal] = useState(null); // 'inward' | 'outward' | 'ready' | 'orphan' | null
    const [forceReleaseBagPrompt, setForceReleaseBagPrompt] = useState(null);
    const [forceReleasePassword, setForceReleasePassword] = useState('');
    const [forceReleaseLoading, setForceReleaseLoading] = useState(false);
    const [spoofFixLoading, setSpoofFixLoading] = useState(false);
    const [manualBagNosInput, setManualBagNosInput] = useState('');

    const requestSort = (key) => {
        let direction = 'asc';
        if (sortConfig.key === key && sortConfig.direction === 'asc') {
            direction = 'desc';
        }
        setSortConfig({ key, direction });
    };

    const db = getFirestore();
    const targetUid = dataOwnerId || user?.uid;

    /**
     * Saves the finished-package wording on the company document so the whole app
     * (vouchers, registers, inventory reports, this dashboard) uses the new word.
     */
    const handleSavePackageLabel = async () => {
        const next = String(renameValue || '').trim();
        if (!next) return;
        setRenameSaving(true);
        try {
            const companyId = companyProfile?.id || targetUid;
            // The wording is per company: never write for a company that is not the open one
            // (e.g. the report was left open while the user switched company).
            const boundCompany = getPackageLabelCompany();
            if (boundCompany && String(companyId) !== String(boundCompany)) {
                if (typeof showToast === 'function') {
                    showToast({ type: 'error', title: 'Company changed', message: 'This report belongs to another company. Reopen it for the company you are working in.' });
                }
                setShowRenameDialog(false);
                return;
            }
            const existingRules = (companyProfile && companyProfile.rules) ? companyProfile.rules : {};
            // 1) The live-synced copy — everything under companies_live/<companyId>/records reaches
            //    every other PC instantly through the existing live-sync listener.
            try {
                await setDoc(
                    doc(db, 'company_settings', 'package_label'),
                    { id: 'package_label', packageLabel: next, userId: companyId, updatedAt: serverTimestamp() },
                    { merge: true }
                );
            } catch (e) { console.warn('[packageLabel] live settings write failed', e); }
            // 2) Company document rules (nested object, never a dotted key) for profile-based loads.
            const payload = { rules: { ...existingRules, packageLabel: next }, packageLabel: next };
            try { await updateDoc(doc(db, 'nadtally_live_registry', companyId), payload); } catch (e) { console.warn('[packageLabel] registry update failed', e); }
            try { await updateDoc(doc(db, 'companies', companyId), payload); } catch (e) { console.warn('[packageLabel] company update failed', e); }
            cachePackageLabelLocally(companyId, next);
            setPackageLabel(next);
            setShowRenameDialog(false);
            if (typeof showToast === 'function') {
                showToast({ type: 'success', title: 'Name Updated', message: `Finished packages are now called "${next}" everywhere in the app.` });
            }
        } finally {
            setRenameSaving(false);
        }
    };

    const handleDeleteOrphanBag = async (bag) => {
        if (!bag || !bag.id) {
            alert(`Cannot delete this ${packageLabelSingular.toLowerCase()} because it lacks a valid database ID. It may be an embedded or virtual record.`);
            return;
        }
        setDeleteBagPrompt(bag);
        setDeletePassword('');
    };

    const handleForceReleaseBag = (bag) => {
        if (!bag || (!bag.bagNo && !bag.id)) {
            alert(`Cannot release: valid ${packageLabelSingular.toLowerCase()} number or ID missing.`);
            return;
        }
        setForceReleaseBagPrompt(bag);
        setForceReleasePassword('');
    };

    const confirmForceReleaseBag = async () => {
        if (forceReleasePassword !== 'abcd') { alert('❌ Incorrect password.'); return; }
        if (!forceReleaseBagPrompt) return;
        setForceReleaseLoading(true);
        try {
            const rawBagNo = forceReleaseBagPrompt.bagNo || '';
            const cleanBagNo = String(rawBagNo).replace(/^#/, '').trim().toUpperCase();
            
            console.log(`[FORCE RELEASE] Releasing bag cleanBagNo: "${cleanBagNo}"`);

            // 1. Reset in jumbo_bags collection (unconstrained local search in RxDB/Dexie)
            const snapJumbo = await getDocs(collection(db, 'jumbo_bags'));
            let jumboResetCount = 0;
            for (const d of snapJumbo.docs) {
                const data = d.data() || {};
                const bNo = String(data.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                const promptId = String(forceReleaseBagPrompt.id || '').trim();

                if ((cleanBagNo && bNo === cleanBagNo) || (promptId && d.id === promptId)) {
                    await updateDoc(d.ref, {
                        status: 'in_stock',
                        salesId: deleteField(),
                        salesRefNo: deleteField(),
                        soldDate: deleteField(),
                        weightVariance: deleteField(),
                        varianceNote: deleteField()
                    });
                    jumboResetCount++;
                }
            }
            console.log(`[FORCE RELEASE] Reset ${jumboResetCount} jumbo_bags docs.`);

            // 2. Clean invoices collection (unconstrained local search in RxDB/Dexie)
            const snapInvoices = await getDocs(collection(db, 'invoices'));
            let invoiceCleanCount = 0;
            for (const invDoc of snapInvoices.docs) {
                const invData = invDoc.data() || {};
                let needsUpdate = false;

                const cleanBagList = (arr) => {
                    if (!Array.isArray(arr)) return arr;
                    return arr.filter(b => {
                        const bNo = typeof b === 'string' ? b : (b?.bagNo || b?.id || '');
                        const cleanB = String(bNo).replace(/^#/, '').trim().toUpperCase();
                        if (cleanBagNo && cleanB === cleanBagNo) {
                            needsUpdate = true;
                            return false;
                        }
                        return true;
                    });
                };

                const newSoldBags = cleanBagList(invData.soldBags);
                const newJumboBags = cleanBagList(invData.jumboBags);
                const items = Array.isArray(invData.items) ? invData.items : [];
                const newItems = items.map(item => {
                    if (Array.isArray(item.selectedBags)) {
                        return { ...item, selectedBags: cleanBagList(item.selectedBags) };
                    }
                    return item;
                });

                if (needsUpdate) {
                    await updateDoc(invDoc.ref, {
                        soldBags: newSoldBags,
                        jumboBags: newJumboBags,
                        items: newItems
                    });
                    invoiceCleanCount++;
                }
            }
            console.log(`[FORCE RELEASE] Cleaned ${invoiceCleanCount} invoices.`);

            // 3. Clean stock_journals collection (Manufacturing Vouchers)
            const snapJournals = await getDocs(collection(db, 'stock_journals'));
            let journalCleanCount = 0;
            for (const sjDoc of snapJournals.docs) {
                const sjData = sjDoc.data() || {};
                let needsUpdate = false;

                const cleanEmbeddedBags = (arr) => {
                    if (!Array.isArray(arr)) return arr;
                    return arr.map(b => {
                        if (!b || typeof b !== 'object') return b;
                        const bNo = String(b.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                        if (cleanBagNo && bNo === cleanBagNo) {
                            needsUpdate = true;
                            const { salesId, salesRefNo, soldDate, status, ...rest } = b;
                            return { ...rest, status: 'in_stock' };
                        }
                        return b;
                    });
                };

                const newProducedBags = cleanEmbeddedBags(sjData.producedBags);
                const newJumboBags = cleanEmbeddedBags(sjData.jumboBags);
                const newJumbo_bags = cleanEmbeddedBags(sjData.jumbo_bags);

                if (needsUpdate) {
                    await updateDoc(sjDoc.ref, {
                        producedBags: newProducedBags,
                        jumboBags: newJumboBags,
                        jumbo_bags: newJumbo_bags
                    });
                    journalCleanCount++;
                }
            }
            console.log(`[FORCE RELEASE] Cleaned ${journalCleanCount} stock_journals.`);

            // 4. Immediately update local state in React component
            setBags(prev => prev.map(b => {
                const bNo = String(b.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                if (cleanBagNo && bNo === cleanBagNo) {
                    const { salesId, salesRefNo, soldDate, ...rest } = b;
                    return { ...rest, status: 'in_stock' };
                }
                return b;
            }));

            setSalesInvoices(prev => prev.map(inv => {
                const cleanB = (arr) => Array.isArray(arr) ? arr.filter(b => String(b?.bagNo || b?.id || '').replace(/^#/, '').trim().toUpperCase() !== cleanBagNo) : [];
                return {
                    ...inv,
                    soldBags: cleanB(inv.soldBags),
                    jumboBags: cleanB(inv.jumboBags),
                    items: Array.isArray(inv.items) ? inv.items.map(item => ({
                        ...item,
                        selectedBags: cleanB(item.selectedBags)
                    })) : []
                };
            }));

            setStockJournals(prev => prev.map(sj => {
                const cleanEmbedded = (arr) => Array.isArray(arr) ? arr.map(b => {
                    const bNo = String(b?.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                    if (cleanBagNo && bNo === cleanBagNo) {
                        const { salesId, salesRefNo, soldDate, status, ...rest } = b;
                        return { ...rest, status: 'in_stock' };
                    }
                    return b;
                }) : arr;
                return {
                    ...sj,
                    producedBags: cleanEmbedded(sj.producedBags),
                    jumboBags: cleanEmbedded(sj.jumboBags),
                    jumbo_bags: cleanEmbedded(sj.jumbo_bags)
                };
            }));

            setForceReleaseBagPrompt(null);
            setForceReleasePassword('');
            alert(`✅ ${packageLabelSingular} #${cleanBagNo || forceReleaseBagPrompt.bagNo} has been completely force-released in local database and synchronized!\n\nIt is now restored to IN STOCK.`);
        } catch (err) {
            console.error('Force release failed:', err);
            alert(`❌ Failed to release ${packageLabelSingular.toLowerCase()}: ` + (err?.message || 'Unknown error'));
        } finally {
            setForceReleaseLoading(false);
        }
    };





    const confirmDeleteOrphanBag = async () => {
        if (deletePassword === "abcd") {
            try {
                await deleteDoc(doc(db, bagDeleteTarget || 'jumbo_bags', deleteBagPrompt.id));
                setDeleteBagPrompt(null);
                setDeletePassword('');
                setBagDeleteTarget('jumbo_bags');
            } catch (err) {
                console.error("Error deleting orphan bag:", err);
                alert("âŒ Failed to delete orphan bag. See console for details.");
            }
        } else {
            alert("âŒ Incorrect password.");
        }
    };

    React.useEffect(() => {
        if (!isOpen || !launchView?.detail) return;

        setIsDeepAnalysing(true);
        if (launchView.detail === 'orphan_bags') {
            // Land on the reconciliation panel with the orphan / unused records list already open
            setViewingDetail(null);
            setDetailModal('orphan');
        } else {
            setViewingDetail(launchView.detail);
        }
        if (launchView.subTab) setReadyStockSubTab(launchView.subTab);
        if (launchView.mode) setViewMode(launchView.mode);
    }, [isOpen, launchView]);

    // When opened normally (e.g. from the menu, without a drill-down launch view) land straight on the
    // main bag-intelligence dashboard — the old "Module Under Development" launcher page is skipped.
    React.useEffect(() => {
        if (!isOpen || launchView?.detail) return;
        setIsDeepAnalysing(true);
        setViewingDetail(null);
    }, [isOpen, launchView]);

    // Fetch Data
    // Persistent cache for multi-source listeners to prevent flip-flopping
    const bagCache = React.useRef({});
    const journalCache = React.useRef({});
    const salesInvoiceCache = React.useRef({});

    // Date Normalizer: Handles Timestamps, JS Dates, and ISO Strings consistently
    const normalizeDate = (val) => {
        if (!val) return '';
        if (typeof val?.toDate === 'function') {
            const d = val.toDate();
            return d.toISOString().split('T')[0];
        }
        if (val instanceof Date) return val.toISOString().split('T')[0];
        const str = String(val).trim();
        if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.split('T')[0];
        const parsed = new Date(str);
        return !isNaN(parsed.getTime()) ? parsed.toISOString().split('T')[0] : str;
    };

    React.useEffect(() => {
        if (!isOpen || !targetUid) return;

        setLoading(true);
        const uidCandidates = [...new Set([dataOwnerId, user?.uid].filter(Boolean))];

        // 1. Setup Stock Journals Listeners (Check both User and Owner) - Filter out deleted records
        const journalUnsubs = uidCandidates.flatMap(uid => {
            return ['userId', 'ownerId'].map(field => {
                const q = query(
                    collection(db, 'stock_journals'),
                    where(field, '==', uid),
                    where('date', '>=', dateRange.from),
                    where('date', '<=', dateRange.to)
                );
                return onSnapshot(q, (snap) => {
                    journalCache.current[`${uid}-${field}`] = snap.docs
                        .map(d => ({ id: d.id, ...d.data() }))
                        .filter(sj => !sj.isDeleted && sj.status !== 'deleted' && sj.status !== 'bulk_deleted');
                    const merged = new Map();
                    Object.values(journalCache.current).forEach(list => list.forEach(sj => {
                        const normalizedDate = normalizeDate(sj.date);
                        merged.set(sj.id, { ...sj, date: normalizedDate });
                    }));
                    setStockJournals([...merged.values()]);
                    setLoading(false);
                }, (err) => console.warn(`Journals sync error (${field}):`, err));
            });
        });

        // 1.5 Setup Sales Invoice Listeners (for instant sold-bags reflection in OUT report)
        const salesInvoiceUnsubs = uidCandidates.flatMap(uid => {
            return ['userId', 'ownerId'].map(field => {
                const qSales = query(
                    collection(db, 'invoices'),
                    where(field, '==', uid),
                    where('type', '==', 'sales')
                );
                return onSnapshot(qSales, (snap) => {
                    salesInvoiceCache.current[`${uid}-${field}`] = snap.docs
                        .map(d => ({ id: d.id, ...d.data() }))
                        .filter(inv => !inv.isDeleted && inv.status !== 'deleted' && inv.status !== 'bulk_deleted');
                    const merged = new Map();
                    Object.values(salesInvoiceCache.current).forEach(list => list.forEach(inv => merged.set(inv.id, inv)));
                    setSalesInvoices([...merged.values()]);
                }, (err) => {
                    console.warn(`Sales invoice sync error (${field}):`, err);
                    getDocs(qSales).then(snap => {
                        salesInvoiceCache.current[`${uid}-${field}`] = snap.docs
                            .map(d => ({ id: d.id, ...d.data() }))
                            .filter(inv => !inv.isDeleted && inv.status !== 'deleted' && inv.status !== 'bulk_deleted');
                        const merged = new Map();
                        Object.values(salesInvoiceCache.current).forEach(list => list.forEach(inv => merged.set(inv.id, inv)));
                        setSalesInvoices([...merged.values()]);
                    }).catch(e2 => console.warn(`Sales invoice fallback getDocs failed (${field}):`, e2));
                });
            });
        });

        // Helper: Merge bag cache into state
        const mergeBagCache = () => {
            const merged = new Map();
            Object.values(bagCache.current).forEach(list => list.forEach(b => merged.set(b.id, b)));
            const allBags = [...merged.values()];
            if (allBags.length > 0) {
                setBags(allBags);
                setLoading(false);
            }
        };

        // 2. Setup Jumbo Bags Listeners (Load all relevant bags) - Filter out deleted records
        const bagUnsubs = uidCandidates.flatMap(uid => {
            return ['userId', 'ownerId', 'companyId'].map(field => {
                const q = query(collection(db, 'jumbo_bags'), where(field, '==', uid));
                return onSnapshot(q, (snap) => {
                    bagCache.current[`${uid}-${field}`] = snap.docs
                        .map(d => ({ id: d.id, ...d.data() }))
                        .filter(b => !b.isDeleted && b.status !== 'deleted' && b.status !== 'bulk_deleted');
                    mergeBagCache();
                }, (err) => {
                    console.warn(`Bags sync error (${field}):`, err);
                    // Fallback: one-time getDocs when onSnapshot fails (Firestore 404/400 channel bugs)
                    getDocs(q).then(snap => {
                        bagCache.current[`${uid}-${field}`] = snap.docs
                            .map(d => ({ id: d.id, ...d.data() }))
                            .filter(b => !b.isDeleted && b.status !== 'deleted' && b.status !== 'bulk_deleted');
                        mergeBagCache();
                    }).catch(e2 => console.warn(`Bags fallback getDocs also failed (${field}):`, e2));
                });
            });
        });

        // 3. Fallback: Load recent bags regardless of UID if count is low (Handles legacy/unsynced data) - Filter out deleted records
        let fallbackUnsub = () => {};
        let fallbackAttempted = false;
        const attemptFallbackLoad = () => {
            if (fallbackAttempted) return;
            fallbackAttempted = true;
            // One-time getDocs fallback to handle Firestore channel 404/400 errors
            getDocs(query(collection(db, 'jumbo_bags'), limit(5000))).then(snap => {
                const fallbackList = snap.docs
                    .map(d => ({ id: d.id, ...d.data() }))
                    .filter(b => !b.isDeleted && b.status !== 'deleted' && b.status !== 'bulk_deleted');
                if (fallbackList.length > 0) {
                    bagCache.current['fallback'] = fallbackList;
                    mergeBagCache();
                }
            }).catch(err => console.warn("Fallback bag getDocs failed:", err));
        };

        // Also set up onSnapshot fallback for ongoing sync
        fallbackUnsub = onSnapshot(query(collection(db, 'jumbo_bags'), limit(5000)), (snap) => {
            bagCache.current['fallback'] = snap.docs
                .map(d => ({ id: d.id, ...d.data() }))
                .filter(b => !b.isDeleted && b.status !== 'deleted' && b.status !== 'bulk_deleted');
            mergeBagCache();
        }, (err) => {
            console.warn("Fallback bag onSnapshot error:", err);
            attemptFallbackLoad();
        });

        // 4. Immediate one-time getDocs as a safety net (in case ALL onSnapshot listeners fail)
        //    This handles the Firestore 404/400 Listen channel bug proactively.
        attemptFallbackLoad();

        return () => {
            journalUnsubs.forEach(unsub => unsub());
            salesInvoiceUnsubs.forEach(unsub => unsub());
            bagUnsubs.forEach(unsub => unsub());
            fallbackUnsub();
        };
    }, [isOpen, targetUid, dateRange, dataOwnerId, user?.uid]);

    // Fetch reusable bags from Firestore (active owner registry + legacy records outside that scope)
    React.useEffect(() => {
        if (!isOpen || !targetUid) return;
        const qOwner = query(collection(db, 'reusable_jumbo_bags'), where('ownerId', '==', targetUid));
        const qUser = query(collection(db, 'reusable_jumbo_bags'), where('userId', '==', targetUid));
        let ownerList = [];
        let userList = [];
        const publish = () => {
            const activeMap = new Map(ownerList.map(rb => [rb.id, rb]));
            setReusableBags([...activeMap.values()]);
            // Legacy = records this login touches (userId) that are NOT part of the active owner registry
            setLegacyReusableBags(userList.filter(rb => !activeMap.has(rb.id)));
        };
        const unsubOwner = onSnapshot(qOwner, (snap) => {
            ownerList = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            publish();
        }, (err) => console.warn('Reusable bags sync error:', err));
        const unsubUser = onSnapshot(qUser, (snap) => {
            userList = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            publish();
        }, (err) => console.warn('Legacy reusable bags sync error:', err));
        return () => { unsubOwner(); unsubUser(); };
    }, [isOpen, targetUid]);
    // Dynamic Self-Healing to remove historically orphaned manufacturing fills AND add missing timeline entries
    React.useEffect(() => {
        if (!isOpen || !targetUid || reusableBags.length === 0 || stockJournals.length === 0) return;

        const healOrphanedHistory = async () => {
            try {
                for (const rb of reusableBags) {
                    let needsUpdate = false;
                    let nextHistory = Array.isArray(rb.usageHistory) ? [...rb.usageHistory] : [];

                    // Also merge from `history` if it was accidentally saved there from App.jsx
                    if (Array.isArray(rb.history) && rb.history.length > 0) {
                        for (const h of rb.history) {
                            if (!nextHistory.some(existing => existing.stockJournalId === h.stockJournalId)) {
                                nextHistory.push(h);
                                needsUpdate = true;
                            }
                        }
                    }

                    // 1. Remove orphaned history entries (vouchers that were deleted)
                    const validHistory = [];
                    for (const h of nextHistory) {
                        const sjId = h.stockJournalId;
                        const sjRef = h.manufacturingRefNo;
                        
                        let isValid = false;
                        if (sjId) {
                            if (stockJournals.some(sj => sj.id === sjId)) isValid = true;
                            else {
                                const sjSnap = await getDoc(doc(db, 'stock_journals', sjId));
                                isValid = sjSnap.exists();
                            }
                        } else if (sjRef && sjRef !== '-') {
                            if (stockJournals.some(sj => sj.refNo === sjRef)) isValid = true;
                            else {
                                const qSj = query(collection(db, 'stock_journals'), where('refNo', '==', sjRef));
                                const snapSj = await getDocs(qSj);
                                isValid = !snapSj.empty;
                            }
                        } else {
                            // If it has neither ID nor RefNo but is in history, keep it for safety unless we're sure it's dead
                            isValid = true;
                        }
                        
                        if (isValid) validHistory.push(h);
                        else needsUpdate = true;
                    }
                    nextHistory = validHistory;

                    // 2. Add MISSING history entries from loaded stockJournals (covers older vouchers)
                    const rbBagNoMatch = String(rb.bagNo || '').trim().toUpperCase().replace(/^#/, '');
                    for (const sj of stockJournals) {
                        const allVoucherBags = [
                            ...(Array.isArray(sj.jumboBags) ? sj.jumboBags : []),
                            ...(Array.isArray(sj.jumbo_bags) ? sj.jumbo_bags : []),
                            ...(Array.isArray(sj.producedBags) ? sj.producedBags : []),
                            ...(Array.isArray(sj.produced) ? sj.produced.flatMap(p => (Array.isArray(p.jumboBags) ? p.jumboBags : Array.isArray(p.jumbo_bags) ? p.jumbo_bags : [])) : [])
                        ];
                        
                        // Check if this specific reusable bag was filled in this voucher
                        const usedBags = allVoucherBags.filter(b => b && typeof b === 'object' && String(b.bagNo || '').trim().toUpperCase().replace(/^#/, '') === rbBagNoMatch);
                        
                        if (usedBags.length > 0) {
                            // Check if this voucher is already in the history
                            const alreadyExists = nextHistory.some(h => (h.stockJournalId === sj.id) || (h.manufacturingRefNo && h.manufacturingRefNo === sj.refNo && h.date === sj.date));
                            if (!alreadyExists) {
                                // Calculate total quantity for this bag in this voucher
                                const totalQty = usedBags.reduce((sum, b) => sum + Number(b.qty || 0), 0);
                                const productIds = [...new Set(usedBags.map(b => b.productId).filter(Boolean))];
                                const productNames = [...new Set(productIds.map(pId => getProductName(pId)).filter(Boolean))];

                                const usageEntry = {
                                    bagNo: usedBags[0].bagNo,
                                    date: sj.date || '',
                                    manufacturingRefNo: sj.refNo || '',
                                    stockJournalId: sj.id || '',
                                    qty: Number(totalQty),
                                    fillCount: usedBags.length,
                                    productIds: productIds,
                                    productNames: productNames,
                                    createdAtIso: new Date().toISOString()
                                };
                                nextHistory.push(usageEntry);
                                needsUpdate = true;
                            }
                        }
                    }

                    // If changes were made, update the database
                    if (needsUpdate) {
                        // Sort chronologically by date
                        nextHistory.sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0));

                        const nextRefillCount = nextHistory.reduce((sum, h) => sum + Number(h.fillCount || 1), 0);
                        const nextTotalWeight = nextHistory.reduce((sum, h) => sum + Number(h.qty || 0), 0);
                        const lastEntry = nextHistory[nextHistory.length - 1];

                        await updateDoc(doc(db, 'reusable_jumbo_bags', rb.id), {
                            usageHistory: nextHistory,
                            refillCount: nextRefillCount,
                            totalWeight: nextTotalWeight,
                            lastDate: lastEntry ? (lastEntry.date || '') : '',
                            lastRefNo: lastEntry ? (lastEntry.manufacturingRefNo || '') : '',
                            lastStockJournalId: lastEntry ? (lastEntry.stockJournalId || '') : ''
                        });
                        console.log('Self-healed reusable bag #' + rb.bagNo + ' - synchronized complete timeline history.');
                    }
                }
            } catch (err) {
                console.warn('Self-healing routine error:', err);
            }
        };

        healOrphanedHistory();
    }, [isOpen, targetUid, reusableBags.length, stockJournals.length]);


    const handleSaveReusableBag = async () => {
        if (!newReusableBagNo.trim()) return;
        setSavingReusable(true);
        try {
            const normalizedNo = newReusableBagNo.trim().toUpperCase().replace(/^#/, '');
            // Check if already exists
            const existing = reusableBags.find(rb => rb.bagNo?.toUpperCase().replace(/^#/, '') === normalizedNo);
            if (existing) { alert(`Reusable dustbin #${normalizedNo} is already in the reusable registry.`); return; }
            await addDoc(collection(db, 'reusable_jumbo_bags'), {
                bagNo: normalizedNo,
                status: 'active',
                startDate: new Date().toISOString().split('T')[0],
                lastDate: '',
                totalWeight: 0,
                ownerId: targetUid,
                userId: user?.uid,
                createdAt: serverTimestamp()
            });
            setNewReusableBagNo('');
            setShowMakeReusableModal(false);
        } catch (e) {
            alert('Error saving reusable bag: ' + e.message);
        } finally {
            setSavingReusable(false);
        }
    };

    const handleToggleReusableStatus = async (rb) => {
        try {
            const newStatus = rb.status === 'active' ? 'closed' : 'active';
            await updateDoc(doc(db, 'reusable_jumbo_bags', rb.id), {
                status: newStatus,
                lastDate: newStatus === 'closed' ? new Date().toISOString().split('T')[0] : rb.lastDate || ''
            });
        } catch (e) {
            alert('Error updating status: ' + e.message);
        }
    };

    // ✅ DETECT & FIX "SPOOFED" REUSABLE BAGS
    // Finds sellable jumbo_bags records that actually belong to the reusable registry (matched by
    // bag number OR product name), marks them REUSABLE so they leave sellable inventory everywhere,
    // and DEACTIVATES their reusable registry entry so they appear under "Deactivated Reusable Bags".
    const handleFixSpoofedReusableBags = async () => {
        if (spoofFixLoading) return;
        setSpoofFixLoading(true);
        try {
            const targetUid = dataOwnerId || user?.uid;
            if (!targetUid) return;
            const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
            const sharedToken = (a, b) => {
                const na = norm(a), nb = norm(b);
                if (!na || !nb) return false;
                if (na === nb) return true;
                if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) return true;
                const wa = na.split(' ').filter(w => w.length >= 4);
                const wb = nb.split(' ').filter(w => w.length >= 4);
                return wa.some(w => wb.some(t => w.includes(t) || t.includes(w)));
            };

            const [regSnap, bagSnap, sjSnap] = await Promise.all([
                getDocs(query(collection(db, 'reusable_jumbo_bags'), where('ownerId', '==', targetUid))),
                getDocs(collection(db, 'jumbo_bags')),
                getDocs(collection(db, 'stock_journals'))
            ]);
            const registry = regSnap.docs.map(d => ({ id: d.id, ...d.data() }));
            const allBags = bagSnap.docs.map(d => ({ id: d.id, ref: d.ref, ...d.data() }));
            const journals = sjSnap.docs.map(d => ({ id: d.id, ref: d.ref, ...d.data() }));

            // CONSERVATIVE MATCH: a bag is a spoofed reusable bag ONLY if BOTH signals agree:
            //  (1) its bag number shares a meaningful token with a registry name, AND
            //  (2) its product name matches that SAME registry name.
            // This precisely targets the spoofed containers (e.g. #1CAPS2026 of "HD PP CAPS")
            // and never touches unrelated bags/vouchers.
            const isSpoofed = (bag, bagProduct) => {
                if (!bag || typeof bag !== 'object') return null;
                if (bag.isReusable || norm(bag.status) === 'reusable') return null;
                const bagNoN = norm(bag.bagNo);
                if (!bagNoN) return null;
                for (const reg of registry) {
                    const rbNo = norm(reg.bagNo);
                    if (!rbNo) continue;
                    const noMatch = sharedToken(bag.bagNo, reg.bagNo);
                    const prodMatch = bagProduct && sharedToken(bagProduct, reg.bagNo);
                    if (noMatch && prodMatch) return reg;
                }
                return null;
            };

            // 1) Scan standalone jumbo_bags collection
            const jumboFixes = [];
            allBags.forEach(bag => {
                const bagProduct = products.find(p => p.id === bag.productId)?.name || '';
                const reg = isSpoofed(bag, bagProduct);
                if (reg) jumboFixes.push({ bag, reg });
            });

            // 2) Scan embedded bags inside manufacturing vouchers (BOM entries)
            const journalFixes = [];
            journals.forEach(sj => {
                const arrays = {
                    jumboBags: Array.isArray(sj.jumboBags) ? sj.jumboBags : [],
                    jumbo_bags: Array.isArray(sj.jumbo_bags) ? sj.jumbo_bags : [],
                    producedBags: Array.isArray(sj.producedBags) ? sj.producedBags : [],
                    produced: Array.isArray(sj.produced) ? sj.produced : []
                };
                const allEmbedded = [
                    ...arrays.jumboBags,
                    ...arrays.jumbo_bags,
                    ...arrays.producedBags,
                    ...arrays.produced.flatMap(p => [
                        ...(Array.isArray(p.jumboBags) ? p.jumboBags : []),
                        ...(Array.isArray(p.jumbo_bags) ? p.jumbo_bags : [])
                    ])
                ];
                allEmbedded.forEach(b => {
                    if (!b || typeof b !== 'object') return;
                    const bagProduct = products.find(p => p.id === b.productId)?.name || '';
                    const reg = isSpoofed(b, bagProduct);
                    if (reg) journalFixes.push({ journal: sj, bag: b, reg });
                });
            });

            console.log('[SpoofFix] scan:', { registry: registry.length, jumbo: allBags.length, journals: journals.length, jumboFixes: jumboFixes.length, journalFixes: journalFixes.length });

            const totalFixes = jumboFixes.length + journalFixes.length;
            if (totalFixes === 0) {
                alert('✅ No spoofed bags detected — all sellable bags look correct.');
                setSpoofFixLoading(false);
                return;
            }

            const previewLines = [
                ...jumboFixes.slice(0, 30).map((f, i) =>
                    `${i + 1}. Bag #${f.bag.bagNo} (${products.find(p => p.id === f.bag.productId)?.name || '-'}) → registry "${f.reg.bagNo}"`
                ),
                ...journalFixes.slice(0, 30).map((f, i) =>
                    `${jumboFixes.length + i + 1}. BOM ${f.journal.refNo || f.journal.id} → Bag #${f.bag.bagNo} (${products.find(p => p.id === f.bag.productId)?.name || '-'}) → registry "${f.reg.bagNo}"`
                )
            ];

            const ok = (await confirmAction(
                `Found ${totalFixes} sellable bag(s) matching reusable registry entries (${jumboFixes.length} in bag store, ${journalFixes.length} embedded in BOM vouchers).\n\nThey will be:\n• Marked REUSABLE → removed from sellable inventory\n• Registry entry DEACTIVATED → shown under "Deactivated Reusable Bags"\n\nONLY these exact bags are modified — no other bag or voucher is touched.\n\n${previewLines.join('\n')}\n\nProceed?`
            ));
            if (!ok) { setSpoofFixLoading(false); return; }

            let bagCount = 0;

            // Apply A: mark standalone jumbo_bags records reusable
            if (jumboFixes.length > 0) {
                const bagBatch = writeBatch(db);
                jumboFixes.forEach(f => {
                    bagBatch.update(f.bag.ref, {
                        isReusable: true,
                        allowMultiFilling: true,
                        status: 'reusable',
                        reusableBagId: f.reg.id || null,
                        updatedAt: serverTimestamp()
                    });
                    bagCount++;
                });
                await bagBatch.commit();
            }

            // Apply B: mark embedded bags reusable inside the matching BOM vouchers
            const journalIds = [...new Set(journalFixes.map(f => f.journal.id))];
            for (const jid of journalIds) {
                const sj = journals.find(j => j.id === jid);
                if (!sj) continue;
                const markBags = (arr) => Array.isArray(arr)
                    ? arr.map(b => {
                        if (!b || typeof b !== 'object') return b;
                        const bagProduct = products.find(p => p.id === b.productId)?.name || '';
                        const reg = isSpoofed(b, bagProduct);
                        if (!reg) return b;
                        return { ...b, isReusable: true, allowMultiFilling: true, status: 'reusable', reusableBagId: reg.id || null };
                    })
                    : arr;
                const patch = {};
                if (Array.isArray(sj.jumboBags)) patch.jumboBags = markBags(sj.jumboBags);
                if (Array.isArray(sj.jumbo_bags)) patch.jumbo_bags = markBags(sj.jumbo_bags);
                if (Array.isArray(sj.producedBags)) patch.producedBags = markBags(sj.producedBags);
                if (Array.isArray(sj.produced)) {
                    patch.produced = sj.produced.map(p => ({
                        ...p,
                        jumboBags: markBags(p.jumboBags),
                        jumbo_bags: markBags(p.jumbo_bags)
                    }));
                }
                if (Object.keys(patch).length > 0) {
                    await updateDoc(doc(db, 'stock_journals', jid), patch);
                    bagCount += journalFixes.filter(f => f.journal.id === jid).length;
                }
            }

            // Apply C: deactivate the matching reusable registry entries
            const regIds = [...new Set([...jumboFixes, ...journalFixes].map(f => f.reg.id).filter(Boolean))];
            for (const rid of regIds) {
                await updateDoc(doc(db, 'reusable_jumbo_bags', rid), {
                    status: 'closed',
                    lastDate: new Date().toISOString().split('T')[0],
                    updatedAt: serverTimestamp()
                });
            }

            alert(`✅ Fixed ${bagCount} bag(s): marked REUSABLE & removed from sellable inventory (${jumboFixes.length} from bag store, ${journalFixes.length} from BOM vouchers). Deactivated ${regIds.length} reusable registry entr(y/ies) — now under "Deactivated Reusable Bags".`);
        } catch (e) {
            console.error('Spoofed-bag fix failed:', e);
            alert('Failed: ' + (e?.message || 'Unknown error'));
        } finally {
            setSpoofFixLoading(false);
        }
    };

    // ✅ MANUAL FIX BY EXACT BAG NUMBER (deterministic — no fuzzy matching)
    // User types the exact bag numbers; the tool marks those bags REUSABLE (removed from
    // sellable/ready stock — both in the bag store and inside BOM vouchers) and deactivates
    // their reusable registry entries so they appear under "Deactivated Reusable Bags".
    const handleManualFixBags = async () => {
        const typed = (manualBagNosInput || '').split(',').map(s => s.trim().replace(/^#/, '').toUpperCase()).filter(Boolean);
        if (typed.length === 0) { alert('Enter at least one bag number (comma separated).'); return; }
        if (spoofFixLoading) return;
        if (!(await confirmAction(`Mark these bag(s) as REUSABLE (removed from sellable/ready stock) and deactivate their reusable registry entry?\n\n${typed.join(', ')}\n\nOnly these exact bag numbers are affected — no other bag or voucher is touched. Proceed?`))) return;
        setSpoofFixLoading(true);
        try {
            const targetUid = dataOwnerId || user?.uid;
            const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
            const targetSet = new Set(typed.map(norm));

            // 1. Standalone bag records in jumbo_bags
            const bagSnap = await getDocs(collection(db, 'jumbo_bags'));
            const matchingBags = bagSnap.docs.filter(d => targetSet.has(norm(d.data().bagNo)));

            // 2. BOM vouchers that embed any of these bag numbers
            const embedHit = (arr) => Array.isArray(arr) && arr.some(b => b && typeof b === 'object' && targetSet.has(norm(b.bagNo)));
            const sjSnap = await getDocs(collection(db, 'stock_journals'));
            const journalIds = sjSnap.docs
                .filter(d => {
                    const sj = d.data();
                    return embedHit(sj.jumboBags) || embedHit(sj.jumbo_bags) || embedHit(sj.producedBags) ||
                        (Array.isArray(sj.produced) && sj.produced.some(p => embedHit(p.jumboBags) || embedHit(p.jumbo_bags)));
                })
                .map(d => d.id);

            // 3. Reusable registry entries to deactivate (token match with typed numbers)
            const regSnap = await getDocs(query(collection(db, 'reusable_jumbo_bags'), where('ownerId', '==', targetUid)));
            const regIds = new Set();
            regSnap.docs.forEach(d => {
                const rbNo = norm(d.data().bagNo);
                const hit = typed.some(n => {
                    const nn = norm(n);
                    const tokens = rbNo.split(' ').filter(w => w.length >= 4);
                    return nn.includes(rbNo) || rbNo.includes(nn) || tokens.some(t => nn.includes(t));
                });
                if (hit) regIds.add(d.id);
            });

            let count = 0;
            // Apply A: mark standalone bag records reusable
            if (matchingBags.length > 0) {
                const batch = writeBatch(db);
                matchingBags.forEach(d => {
                    batch.update(d.ref, { isReusable: true, allowMultiFilling: true, status: 'reusable', updatedAt: serverTimestamp() });
                    count++;
                });
                await batch.commit();
            }
            // Apply B: mark embedded bags reusable inside BOM vouchers
            for (const jid of journalIds) {
                const sjRef = doc(db, 'stock_journals', jid);
                const sjDoc = await getDoc(sjRef);
                if (!sjDoc.exists()) continue;
                const sj = sjDoc.data();
                const markBags = (arr) => Array.isArray(arr) ? arr.map(b => {
                    if (!b || typeof b !== 'object') return b;
                    return targetSet.has(norm(b.bagNo)) ? { ...b, isReusable: true, allowMultiFilling: true, status: 'reusable' } : b;
                }) : arr;
                const patch = {};
                if (Array.isArray(sj.jumboBags)) patch.jumboBags = markBags(sj.jumboBags);
                if (Array.isArray(sj.jumbo_bags)) patch.jumbo_bags = markBags(sj.jumbo_bags);
                if (Array.isArray(sj.producedBags)) patch.producedBags = markBags(sj.producedBags);
                if (Array.isArray(sj.produced)) patch.produced = sj.produced.map(p => ({ ...p, jumboBags: markBags(p.jumboBags), jumbo_bags: markBags(p.jumbo_bags) }));
                if (Object.keys(patch).length > 0) {
                    await updateDoc(sjRef, patch);
                    count++;
                }
            }
            // Apply C: deactivate registry entries
            for (const rid of regIds) {
                await updateDoc(doc(db, 'reusable_jumbo_bags', rid), { status: 'closed', lastDate: new Date().toISOString().split('T')[0], updatedAt: serverTimestamp() });
            }

            setManualBagNosInput('');
            alert(`✅ Done: marked ${count} bag record(s) as REUSABLE (removed from sellable/ready stock) and deactivated ${regIds.size} reusable registry entr(y/ies).\n\nThey now appear under "Deactivated Reusable Bags".`);
        } catch (e) {
            console.error('Manual bag fix failed:', e);
            alert('Failed: ' + (e?.message || 'Unknown error'));
        } finally {
            setSpoofFixLoading(false);
        }
    };

    if (!isOpen) return null;




    // Helper functions
    const getProductName = (id) => products?.find(p => p.id === id)?.name || 'Unknown Item';

    const getBagRefNo = (bag = {}) => {
        if (bag?.allFills && bag.allFills.length > 1) {
            const uniqueRefs = [...new Set(bag.allFills.map(f => getBagRefNo(f)).filter(r => r && r !== '-'))];
            return uniqueRefs.length > 0 ? uniqueRefs.join(', ') : '-';
        }
        if (readyStockSubTab === 'out') {
            return (
                bag.salesRefNo ||
                bag.salesId ||
                '-'
            );
        }
        return (
            bag.voucherRefNo ||
            bag.stockJournalRefNo ||
            bag.purchaseRefNo ||
            bag.refNo ||
            bag.stockJournalId ||
            bag.purchaseId ||
            '-'
        );
    };

    const normalizeDateKey = (value) => {
        if (!value) return '';
        if (typeof value?.toDate === 'function') {
            const d = value.toDate();
            if (d instanceof Date && !isNaN(d.getTime())) return d.toISOString().split('T')[0];
        }
        if (value instanceof Date && !isNaN(value.getTime())) return value.toISOString().split('T')[0];
        const raw = String(value).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
        const parsed = new Date(raw);
        if (!isNaN(parsed.getTime())) return parsed.toISOString().split('T')[0];
        return '';
    };

    const formatWeight = (val) => Number(val || 0).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    const formatCurrency = (val) => Number(val || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const normalizeStatusGlobal = (status) => String(status || '').trim().toLowerCase();

    const soldInvoiceBagPool = salesInvoices.flatMap((inv) => {
        const invDate = normalizeDateKey(inv.date);
        return (Array.isArray(inv.soldBags) ? inv.soldBags : []).map((bag, idx) => ({
            ...bag,
            id: bag.id || `inv-${inv.id}-sold-${idx}`,
            salesId: inv.id,
            salesRefNo: inv.refNo || bag.salesRefNo || '',
            soldDate: bag.soldDate || invDate || inv.date,
            date: bag.date || bag.soldDate || invDate || inv.date,
            status: 'sold'
        }));
    });

    // INVOICE-DRIVEN SOLD STATE: a bag is 'sold' ONLY while a LIVE (non-deleted) sales
    // invoice references it by id or bag no. Stale jumbo_bags records (status:'sold' but no
    // live invoice) are treated as available, so bags removed from / deleted with their sales
    // voucher instantly return to ready stock and never stick in BAGS OUT.
    const soldBagIdsGlobal = new Set(
        soldInvoiceBagPool.map(b => String(b.id || '').trim()).filter(Boolean)
    );
    const soldBagNosGlobal = new Set(
        soldInvoiceBagPool.map(b => String(b.bagNo || '').replace(/^#/, '').trim().toUpperCase()).filter(Boolean)
    );

    const isBagSoldGlobally = (bag) => {
        const bagId = String(bag?.id || '').trim();
        const bagNo = String(bag?.bagNo || '').replace(/^#/, '').trim().toUpperCase();
        return (bagId && soldBagIdsGlobal.has(bagId)) || (bagNo && soldBagNosGlobal.has(bagNo));
    };

    const soldBagsInDateRange = [...soldInvoiceBagPool].filter((bag) => {
        const bagDate = normalizeDateKey(bag.soldDate || bag.date);
        if (!bagDate) return true;
        return bagDate >= dateRange.from && bagDate <= dateRange.to;
    });

    const isBagReusable = (b) => {
        if (!b) return false;
        if (b.isRefill || b.isReusable || b.reusableBagId || b.allowMultiFilling === true) return true;
        return reusableBags.some(rb => String(rb.bagNo || '').replace(/^#/, '').trim().toUpperCase() === String(b.bagNo || '').replace(/^#/, '').trim().toUpperCase());
    };

    const getManufSummaryData = () => {
        const sortedJournalsForSummary = [...stockJournals]
            .filter(sj => {
                const search = searchTerm.toLowerCase();
                const ref = (sj.refNo || '').toLowerCase();
                const prodItems = (sj.produced || []).map(p => getProductName(p.productId).toLowerCase()).join(' ');
                const matchesSearch = ref.includes(search) || prodItems.includes(search);
                
                // Respect date range
                const dateKey = normalizeDateKey(sj.date);
                if (!dateKey) return matchesSearch;
                return matchesSearch && dateKey >= dateRange.from && dateKey <= dateRange.to;
            });

        const consumedMap = {};
        const producedMap = {};

        sortedJournalsForSummary.forEach(sj => {
            (sj.consumed || []).forEach(c => {
                const pId = c.productId;
                if (!consumedMap[pId]) {
                    consumedMap[pId] = {
                        productId: pId,
                        name: getProductName(pId),
                        pcs: 0,
                        quantity: 0,
                        weight: 0
                    };
                }
                consumedMap[pId].pcs += Number(c.pcs || 0);
                consumedMap[pId].quantity += Number(c.quantity || c.qty || 0);
                consumedMap[pId].weight += Number(c.weight || 0);
            });

            (sj.produced || []).forEach(p => {
                const pId = p.productId;
                if (!producedMap[pId]) {
                    producedMap[pId] = {
                        productId: pId,
                        name: getProductName(pId),
                        pcs: 0,
                        quantity: 0,
                        weight: 0
                    };
                }
                producedMap[pId].pcs += Number(p.pcs || 0);
                producedMap[pId].quantity += Number(p.quantity || p.qty || 0);
                producedMap[pId].weight += Number(p.weight || 0);
            });
        });

        return {
            consumedList: Object.values(consumedMap).sort((a, b) => b.quantity - a.quantity),
            producedList: Object.values(producedMap).sort((a, b) => b.quantity - a.quantity),
            totalVouchers: sortedJournalsForSummary.length
        };
    };

    const getBagsForVoucher = (vch) => {
        if (!vch) return [];
        
        const vchId = String(vch.id);
        const vchRef = (vch.refNo || '').toLowerCase();
        
        // 1. Find bags in the global collection linked via ID or RefNo
        const linkedInGlobal = bags.filter(b => {
            const bIdMatch = (
                (b.stockJournalId && String(b.stockJournalId) === vchId) ||
                (b.linkedStockJournalId && String(b.linkedStockJournalId) === vchId) ||
                (b.voucherId && String(b.voucherId) === vchId) ||
                (b.purchaseId && String(b.purchaseId) === vchId) ||
                (b.salesId && String(b.salesId) === vchId) ||
                (b.originId && String(b.originId) === vchId)
            );

            const bRefMatch = vchRef && (
                (b.stockJournalRefNo && String(b.stockJournalRefNo).toLowerCase() === vchRef) ||
                (b.voucherRefNo && String(b.voucherRefNo).toLowerCase() === vchRef) ||
                (b.purchaseRefNo && String(b.purchaseRefNo).toLowerCase() === vchRef) ||
                (b.salesRefNo && String(b.salesRefNo).toLowerCase() === vchRef) ||
                (b.refNo && String(b.refNo).toLowerCase() === vchRef)
            );

            const bListMatch = (
                (vch.jumboBags && Array.isArray(vch.jumboBags) && vch.jumboBags.some(jb => (jb.id || jb) === b.id)) ||
                (vch.jumbo_bags && Array.isArray(vch.jumbo_bags) && vch.jumbo_bags.some(jb => (jb.id || jb) === b.id))
            );

            return bIdMatch || bRefMatch || bListMatch;
        }).map(b => ({
            ...b,
            voucherRefNo: b.voucherRefNo || vch.refNo,
            stockJournalRefNo: b.stockJournalRefNo || vch.refNo,
            stockJournalId: b.stockJournalId || vchId
        }));

        // 2. Find bags embedded directly in the voucher (handles unsynced or legacy data)
        const embedded = [
            ...(Array.isArray(vch.jumboBags) ? vch.jumboBags : []),
            ...(Array.isArray(vch.jumbo_bags) ? vch.jumbo_bags : []),
            ...(Array.isArray(vch.producedBags) ? vch.producedBags : []),
            ...(Array.isArray(vch.produced) ? vch.produced.flatMap(p => (Array.isArray(p.jumboBags) ? p.jumboBags : Array.isArray(p.jumbo_bags) ? p.jumbo_bags : [])) : [])
        ].filter(jb => jb && typeof jb === 'object'); // Removed strict jb.id requirement

        // Deduplicate embedded by ID or BagNo
        const uniqueEmbedded = [];
        const seenIds = new Set(linkedInGlobal.map(b => String(b.id)));
        const seenBagNos = new Set(linkedInGlobal.map(b => String(b.bagNo || '').toLowerCase()));
        
        embedded.forEach((eb, idx) => {
            const ebId = eb.id || `embedded-${vchId}-${idx}`;
            const ebBagNo = String(eb.bagNo || '').toLowerCase();
            
            if (!seenIds.has(ebId) && (!ebBagNo || !seenBagNos.has(ebBagNo))) {
                seenIds.add(ebId);
                if (ebBagNo) seenBagNos.add(ebBagNo);
                
                uniqueEmbedded.push({
                    ...eb,
                    id: ebId,
                    date: eb.date || vch.date,
                    voucherRefNo: eb.voucherRefNo || vch.refNo,
                    stockJournalRefNo: vch.refNo,
                    stockJournalId: vchId
                });
            }
        });

        return [...linkedInGlobal, ...uniqueEmbedded];
    };

    const dedupeBagsByKey = (list, keyBuilder) => {
        const map = new Map();
        list.forEach((bag, idx) => {
            const key = keyBuilder(bag, idx);
            if (!map.has(key)) {
                map.set(key, bag);
            }
        });
        return [...map.values()];
    };

    const salesLookupByIdGlobal = new Map();
    const salesLookupByBagNoGlobal = new Map();
    soldInvoiceBagPool.forEach((bag) => {
        const bagId = String(bag.id || '').trim();
        const bagNo = String(bag.bagNo || '').replace(/^#/, '').trim().toUpperCase();
        if (bagId) salesLookupByIdGlobal.set(bagId, bag);
        if (bagNo) salesLookupByBagNoGlobal.set(bagNo, bag);
    });

    const enrichBagWithSalesGlobal = (bag) => {
        const bagId = String(bag?.id || '').trim();
        const bagNo = String(bag?.bagNo || '').replace(/^#/, '').trim().toUpperCase();
        const match = (bagId && salesLookupByIdGlobal.get(bagId)) || (bagNo && salesLookupByBagNoGlobal.get(bagNo));
        if (!match) return bag;
        return {
            ...bag,
            salesId: bag.salesId || match.salesId || '',
            salesRefNo: bag.salesRefNo || match.salesRefNo || '',
            voucherRefNo: bag.salesRefNo || match.salesRefNo || bag.voucherRefNo || '',
            soldDate: bag.soldDate || match.soldDate || bag.date,
            status: 'sold'
        };
    };

    const inwardDashboardBags = dedupeBagsByKey(
        stockJournals.flatMap((sj) => getBagsForVoucher(sj)).filter((b) => !isBagReusable(b)),
        (bag, idx) => {
            const bagNo = String(bag.bagNo || '').replace(/^#/, '').trim().toUpperCase();
            const bagId = String(bag.id || '').trim();
            return bagNo || bagId || `${String(bag.stockJournalRefNo || bag.voucherRefNo || 'NA')}|${idx}`;
        }
    );

    const outwardDashboardBags = dedupeBagsByKey(
        soldBagsInDateRange
            .map(enrichBagWithSalesGlobal)
            .filter((b) => b.salesId || b.salesRefNo),
        (bag, idx) => {
            const salesRef = String(bag.salesRefNo || bag.voucherRefNo || '').trim().toUpperCase();
            const bagNo = String(bag.bagNo || '').replace(/^#/, '').trim().toUpperCase();
            const bagId = String(bag.id || '').trim();
            return `${salesRef || 'NA'}|${bagNo || bagId || `IDX-${idx}`}`;
        }
    );

    const readyDashboardBags = inwardDashboardBags.filter((b) => !isBagSoldGlobally(b));

    const inwardDashboardRefs = new Set(inwardDashboardBags.map((b) => String(b.stockJournalRefNo || b.voucherRefNo || '').trim()).filter(Boolean)).size;
    const outwardDashboardRefs = new Set(outwardDashboardBags.map((b) => String(b.salesRefNo || b.voucherRefNo || '').trim()).filter(Boolean)).size;
    const readyDashboardRefs = new Set(readyDashboardBags.map((b) => String(b.stockJournalRefNo || b.voucherRefNo || '').trim()).filter(Boolean)).size;
    const inwardDashboardWeight = inwardDashboardBags.reduce((sum, b) => sum + Number(b.qty || 0), 0);
    const outwardDashboardWeight = outwardDashboardBags.reduce((sum, b) => sum + Number(b.qty || 0), 0);
    const readyDashboardWeight = readyDashboardBags.reduce((sum, b) => sum + Number(b.qty || 0), 0);



    if (isDeepAnalysing) {
        return (
            <>
            <div 
                className="fixed inset-0 flex items-center justify-center p-0 animate-in fade-in duration-300"
                style={{ zIndex: zIndex + 10, backgroundColor: 'transparent', backdropFilter: 'blur(12px)' }}
            >
                <div className="bg-[#f8fafc] w-full h-full rounded-none shadow-2xl flex flex-col overflow-hidden border-none animate-in zoom-in-95 duration-300">

                    {/* Deep Analysis Header - Compact */}
                    <div className="bg-white px-10 py-3 border-b border-slate-200 flex items-center justify-between">
                        <div className="flex items-center gap-6">
                            <button 
                                onClick={() => viewingDetail ? setViewingDetail(null) : onClose()}
                                className="w-12 h-12 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center hover:bg-[#1e3264] hover:text-white transition-all active:scale-90"
                            >
                                <ChevronLeft size={24} />
                            </button>
                            <div>
                                <div className="flex items-center gap-3 mb-0.5">
                                    <h2 className="text-[23px] font-black text-[#1e3264] uppercase tracking-tight">
                                        Finished Packages Report
                                    </h2>
                                    <div className="flex items-center gap-2 bg-slate-100 px-3 py-1 rounded-full border border-slate-200">
                                        <div className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></div>
                                        <span className="text-[9px] font-black text-slate-600 uppercase tracking-widest">
                                            DB Cache: {bags.length} Records
                                        </span>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => { setRenameValue(getPackageLabelPlural()); setRenameStage('confirm'); setShowRenameDialog(true); }}
                                        className="ml-2 px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-300 text-[9px] font-black uppercase tracking-widest text-amber-800 transition-colors"
                                        title={`Current finished package name: ${packageLabel}`}
                                    >
                                        Change the name of finished packages
                                    </button>
                                </div>
                                {viewingDetail && (
                                    <p className="text-[10px] text-slate-500 font-bold uppercase tracking-widest">
                                        {viewingDetail === 'jumbo_in' ? `${packageLabel} Inventory (In)`
                                            : viewingDetail === 'jumbo_out' ? `${packageLabel} Outflow`
                                                : viewingDetail === 'jumbo_allocated' ? `${packageLabel} Allocated`
                                                    : viewingDetail === 'manuf_reg' ? 'Manufacturing Register'
                                                        : viewingDetail === 'ready_stock' ? 'Ready Stock'
                                                            : viewingDetail === 'reusable_bags' ? REUSABLE_CONTAINER_LABEL
                                                                : viewingDetail.replace(/_/g, ' ')}
                                    </p>
                                )}
                            </div>
                        </div>
                        <div className="flex items-center gap-3 ml-auto bg-slate-50 p-2 rounded-2xl border border-slate-200">
                            <div className="flex flex-col px-3 border-r border-slate-200">
                                <span className="text-[8px] font-black text-slate-400 uppercase tracking-widest">Period From</span>
                                <input 
                                    type="date" 
                                    value={dateRange.from} 
                                    onChange={e => setDateRange(prev => ({ ...prev, from: e.target.value }))}
                                    className="bg-transparent text-[11px] font-black text-[#1e3264] outline-none"
                                />
                            </div>
                            <div className="flex flex-col px-3">
                                <span className="text-[8px] font-black text-slate-400 uppercase tracking-widest">Period To</span>
                                <input 
                                    type="date" 
                                    value={dateRange.to} 
                                    onChange={e => setDateRange(prev => ({ ...prev, to: e.target.value }))}
                                    className="bg-transparent text-[11px] font-black text-[#1e3264] outline-none"
                                />
                            </div>
                        </div>

                        <button 
                            onClick={onClose}
                            className="w-10 h-10 rounded-full hover:bg-red-50 hover:text-red-500 text-slate-400 flex items-center justify-center transition-all active:scale-90"
                        >
                            <X size={24} />
                        </button>
                    </div>

                    {/* Deep Analysis Content */}
                    <div className="flex-1 overflow-y-auto bg-slate-50/50">

                        {!viewingDetail ? (
                            <div className="w-full h-full flex flex-col p-10">

                                {/* Reconciliation Panel */}
                                <div className="mb-8 p-5 bg-slate-50 border border-blue-200 rounded-2xl shadow-md">
                                    <button
                                        type="button"
                                        onClick={() => setShowReconPanel(v => !v)}
                                        className="w-full text-[10px] font-black text-blue-900 uppercase tracking-widest mb-2 flex items-center gap-2 hover:text-blue-700 transition-colors"
                                        title={showReconPanel ? 'Click to hide the reconciliation panel' : 'Click to show the reconciliation panel'}
                                    >
                                        <BarChart3 size={14} className="inline-block text-blue-700" />
                                        Reconciliation Panel
                                        <ChevronRight
                                            size={14}
                                            className={`ml-1 text-blue-700 transition-transform duration-200 ${showReconPanel ? 'rotate-90' : ''}`}
                                        />
                                    </button>
                                    {showReconPanel && (() => {
                                        // Compute Inward, Outward, Ready, Orphan from deduped live dashboard collections
                                        const manufacturedBags = inwardDashboardBags;
                                        const soldBags = outwardDashboardBags;
                                        const readyBags = readyDashboardBags;
                                        const orphanBags = (() => {
                                            const liveKeys = new Set();
                                            [...manufacturedBags, ...readyBags].forEach(b => {
                                                const no = String(b.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                                                const id = String(b.id || '').trim();
                                                if (no) liveKeys.add(no);
                                                if (id) liveKeys.add(id);
                                            });
                                            const liveJournalIds = new Set(stockJournals.map(sj => String(sj.id || '').trim()).filter(Boolean));
                                            const liveJournalRefs = new Set(stockJournals.map(sj => String(sj.refNo || '').trim().toLowerCase()).filter(Boolean));
                                            const dupCounts = new Map();
                                            bags.forEach((b, idx) => {
                                                const key = String(b?.bagNo || '').replace(/^#/, '').trim().toUpperCase() || String(b?.id || `idx-${idx}`);
                                                dupCounts.set(key, (dupCounts.get(key) || 0) + 1);
                                            });
                                            const seen = new Set();
                                            const list = [];
                                            bags.forEach((b, idx) => {
                                                if (!b || typeof b !== 'object') return;
                                                const status = String(b.status || '').trim().toLowerCase();
                                                if (b.isDeleted || status === 'deleted' || status === 'bulk_deleted') return;
                                                if (isBagReusable(b)) return; // reusable containers belong to the registry view
                                                const no = String(b.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                                                const id = String(b.id || '').trim();
                                                const key = no || id || `idx-${idx}`;
                                                const isDup = (dupCounts.get(key) || 0) > 1 && seen.has(key);
                                                seen.add(key);
                                                const inLive = !!((no && liveKeys.has(no)) || (id && liveKeys.has(id)));
                                                const noLink = !b.stockJournalId && !b.purchaseId && !b.salesId && !b.voucherRefNo && !b.stockJournalRefNo && !b.purchaseRefNo && !b.salesRefNo;
                                                const sjId = String(b.stockJournalId || b.linkedStockJournalId || b.originId || '').trim();
                                                const sjRef = String(b.stockJournalRefNo || '').trim().toLowerCase();
                                                const danglingJournal = !!((sjId && !liveJournalIds.has(sjId) && !liveJournalRefs.has(sjId.toLowerCase())) || (sjRef && !liveJournalRefs.has(sjRef)));
                                                let reason = '';
                                                if (isDup) reason = 'Duplicate record (same bag no.)';
                                                else if (!inLive && noLink) reason = 'No parent voucher link';
                                                else if (!inLive && danglingJournal) reason = 'Parent manufacturing voucher missing';
                                                else if (!inLive) reason = 'Unused record (not in live inventory)';
                                                if (!reason) return;
                                                list.push({ ...b, orphanReason: reason });
                                            });
                                            return list;
                                        })();
                                        const sumWeight = arr => arr.reduce((s, b) => s + Number(b.qty || 0), 0);
                                        const format = n => Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
                                        const dashboardInward = manufacturedBags.length;
                                        const dashboardOutward = soldBags.length;
                                        const dashboardReady = readyBags.length;
                                        const expectedReady = dashboardInward - dashboardOutward;
                                        const mismatch = dashboardReady !== expectedReady;

                                        // Card click handler
                                        const openDetail = (type) => setDetailModal(type);

                                        // Running balance helper
                                        const getRunningBalanceRows = (list, type) => {
                                            let running = 0;
                                            return list.map((b, i) => {
                                                if (type === 'inward' || type === 'ready' || (type === 'orphan' && (!b.salesId && !b.salesRefNo))) running += Number(b.qty || 0);
                                                if (type === 'outward' || (type === 'orphan' && (b.salesId || b.salesRefNo))) running -= Number(b.qty || 0);
                                                return { ...b, runningBalance: running };
                                            });
                                        };

                                        // Modal content for each type
                                        const renderDetailTable = (type) => {
                                            let rows = [];
                                            let columns = [];
                                            if (type === 'inward') {
                                                rows = getRunningBalanceRows([...manufacturedBags].sort((a,b)=>new Date(a.date)-new Date(b.date)), 'inward');
                                                columns = [`${packageLabelSingular} No.`, 'Ref No.', 'Date Mfg', 'Qty', 'Running Qty Balance'];
                                            } else if (type === 'outward') {
                                                rows = getRunningBalanceRows([...soldBags].sort((a,b)=>new Date(a.soldDate||a.date)-new Date(b.soldDate||b.date)), 'outward');
                                                columns = [`${packageLabelSingular} No.`, 'Ref No.', 'Date Sales', 'Qty', 'Running Qty Balance'];
                                            } else if (type === 'ready') {
                                                rows = getRunningBalanceRows([...readyBags].sort((a,b)=>new Date(a.date)-new Date(b.date)), 'ready');
                                                columns = [`${packageLabelSingular} No.`, 'Ref No.', 'Date Mfg', 'Qty', 'Running Qty Balance'];
                                            } else if (type === 'orphan') {
                                                const orphanRows = [...orphanBags].sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0));
                                                return (
                                                    <div className="fixed inset-0 z-[2000] bg-black/40 flex items-center justify-center p-4">
                                                        <div className="bg-white rounded-2xl shadow-2xl p-6 w-full max-w-5xl max-h-[85vh] overflow-auto relative">
                                                            <button className="absolute top-2 right-2 text-slate-400 hover:text-red-500" onClick={() => setDetailModal(null)}><X size={20} /></button>
<div className="font-black text-lg mb-1 uppercase tracking-widest">Orphan / Unused {packageLabelSingular} Records</div>
                                                        <div className="text-[11px] text-slate-500 mb-4">{packageLabelSingular} records that are <b>not part of the live inventory</b> (IN / OUT / REMAINING). Check the reason, then delete with the admin password if the record is not needed.</div>

                                                            <table className="w-full text-xs border">
                                                                <thead>
                                                                    <tr>{[`${packageLabelSingular} No.`, 'Ref No.', 'Date', 'Qty (KG)', 'Reason', 'Delete'].map((c, i) => (<th key={i} className="px-3 py-2 bg-slate-100 border-b font-black uppercase">{c}</th>))}</tr>
                                                                </thead>
                                                                <tbody>
                                                                    {orphanRows.map((b, i) => (
                                                                        <tr key={b.id || i} className="border-b hover:bg-slate-50">
                                                                            <td className="px-2 py-1 font-bold">{b.bagNo ? `#${String(b.bagNo).replace(/^#/, '')}` : '-'}</td>
                                                                            <td className="px-2 py-1">{b.voucherRefNo || b.stockJournalRefNo || b.purchaseRefNo || b.salesRefNo || '-'}</td>
                                                                            <td className="px-2 py-1">{b.date ? normalizeDate(b.date) : '-'}</td>
                                                                            <td className="px-2 py-1">{format(Number(b.qty || 0))}</td>
                                                                            <td className="px-2 py-1 text-amber-700 font-bold">{b.orphanReason || '-'}</td>
                                                                            <td className="px-2 py-1">{b.id ? (<button className="bg-red-100 text-red-700 px-2 py-1 rounded text-xs font-bold hover:bg-red-200 transition-colors" onClick={(e) => { e.stopPropagation(); setBagDeleteTarget('jumbo_bags'); handleDeleteOrphanBag(b); }}>Delete</button>) : (<span className="text-slate-400 text-xs">N/A</span>)}</td>
                                                                        </tr>
                                                                    ))}
                                                                    {orphanRows.length === 0 && (<tr><td colSpan={6} className="px-3 py-4 text-center text-slate-400">No orphan / unused {String(packageLabelSingular).toLowerCase()} records. ✅</td></tr>)}
                                                                </tbody>
                                                            </table>

                                                            <div className="mt-6 font-black text-sm uppercase tracking-widest text-teal-800">Legacy Reusable Registry Records: {legacyReusableBags.length}</div>
                                                            <div className="text-[11px] text-slate-500 mb-2">Registry entries touched by this login but <b>not part of the active owner registry</b> (legacy / duplicate scope). Delete if not needed.</div>
                                                            <table className="w-full text-xs border">
                                                                <thead>
                                                                    <tr>{[`${packageLabelSingular} No.`, 'Status', 'Start', 'Last', 'Owner', 'Delete'].map((c, i) => (<th key={i} className="px-3 py-2 bg-teal-50 border-b font-black uppercase">{c}</th>))}</tr>
                                                                </thead>
                                                                <tbody>
                                                                    {legacyReusableBags.map((rb, i) => (
                                                                        <tr key={rb.id || i} className="border-b hover:bg-teal-50/40">
                                                                            <td className="px-2 py-1 font-bold">#{String(rb.bagNo || '').replace(/^#/, '') || '-'}</td>
                                                                            <td className="px-2 py-1 uppercase">{rb.status || '-'}</td>
                                                                            <td className="px-2 py-1">{rb.startDate || '-'}</td>
                                                                            <td className="px-2 py-1">{rb.lastDate || '-'}</td>
                                                                            <td className="px-2 py-1 text-slate-400">{rb.ownerId ? `${String(rb.ownerId).slice(0, 8)}…` : '-'}{rb.ownerId === targetUid ? ' (this company)' : ''}</td>
                                                                            <td className="px-2 py-1"><button className="bg-red-100 text-red-700 px-2 py-1 rounded text-xs font-bold hover:bg-red-200 transition-colors" onClick={(e) => { e.stopPropagation(); setBagDeleteTarget('reusable_jumbo_bags'); handleDeleteOrphanBag(rb); }}>Delete</button></td>
                                                                        </tr>
                                                                    ))}
                                                                    {legacyReusableBags.length === 0 && (<tr><td colSpan={6} className="px-3 py-4 text-center text-slate-400">No legacy reusable registry records.</td></tr>)}
                                                                </tbody>
                                                            </table>
                                                        </div>
                                                    </div>
                                                );
                                            }
                                            return (
                                                <div className="fixed inset-0 z-[2000] bg-black/40 flex items-center justify-center">
                                                    <div className="bg-white rounded-2xl shadow-2xl p-6 w-full max-w-4xl max-h-[80vh] overflow-auto relative">
                                                        <button className="absolute top-2 right-2 text-slate-400 hover:text-red-500" onClick={()=>setDetailModal(null)}><X size={20}/></button>
                                                        <div className="font-black text-lg mb-4 uppercase tracking-widest">{type.replace(/^(.)/,c=>c.toUpperCase())} {packageLabel} Details</div>
                                                        <table className="w-full text-xs border">
                                                            <thead>
                                                                <tr>{columns.map((c,i)=>(<th key={i} className="px-3 py-2 bg-slate-100 border-b font-black uppercase">{c}</th>))}</tr>
                                                            </thead>
                                                            <tbody>
                                                                {rows.map((b,i)=>(
                                                                    <tr key={b.id||i} className="border-b hover:bg-slate-50">
                                                                        <td className="px-2 py-1">{b.bagNo||'-'}</td>
                                                                        <td className="px-2 py-1">{b.voucherRefNo||b.stockJournalRefNo||'-'}</td>
                                                                        <td className="px-2 py-1">{type==='outward'?'-':(b.date?normalizeDate(b.date):'-')}</td>
                                                                        {type==='orphan'?<td className="px-2 py-1">{b.soldDate?normalizeDate(b.soldDate):'-'}</td>:null}
                                                                        <td className="px-2 py-1">{format(b.qty)}</td>
                                                                        <td className="px-2 py-1">{format(b.runningBalance)}</td>
                                                                        {type==='orphan'?<td className="px-2 py-1">{!b.stockJournalId&&!b.voucherRefNo?<button className="bg-red-100 text-red-700 px-2 py-1 rounded text-xs font-bold hover:bg-red-200 transition-colors" onClick={(e)=>{e.stopPropagation(); alert("Delete button clicked for bag: " + (b.bagNo || 'Unknown')); setDeleteBagPrompt(b);setDeletePassword('');}}>Delete</button>:<span className="text-slate-400 text-xs">N/A</span>}</td>:null}
                                                                    </tr>
                                                                ))}
                                                            </tbody>
                                                        </table>
                                                    </div>
                                                </div>
                                            );
                                        };

                                        return <>
                                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-[11px]">
                                                <div className="bg-white border border-blue-100 rounded-xl p-3 flex flex-col items-center cursor-pointer hover:shadow-lg transition" onClick={()=>openDetail('inward')}>
                                                    <div className="font-black text-blue-700 uppercase text-[9px] mb-1">Inward (Manufactured)</div>
                                                    <div className="text-blue-900 font-extrabold text-lg">{dashboardInward} {packageLabel}</div>
                                                    <div className="text-blue-500 font-bold">{format(sumWeight(manufacturedBags))} KG</div>
                                                </div>
                                                <div className="bg-white border border-emerald-100 rounded-xl p-3 flex flex-col items-center cursor-pointer hover:shadow-lg transition" onClick={()=>openDetail('outward')}>
                                                    <div className="font-black text-emerald-700 uppercase text-[9px] mb-1">Outward (Sold)</div>
                                                    <div className="text-emerald-900 font-extrabold text-lg">{dashboardOutward} {packageLabel}</div>
                                                    <div className="text-emerald-500 font-bold">{format(sumWeight(soldBags))} KG</div>
                                                </div>
                                                <div className={`bg-white border ${mismatch ? 'border-red-400' : 'border-amber-100'} rounded-xl p-3 flex flex-col items-center cursor-pointer hover:shadow-lg transition`} onClick={()=>openDetail('ready')}>
                                                    <div className={`font-black uppercase text-[9px] mb-1 ${mismatch ? 'text-red-700' : 'text-amber-700'}`}>Ready (In Stock)</div>
                                                    <div className={`font-extrabold text-lg ${mismatch ? 'text-red-700' : 'text-amber-900'}`}>{dashboardReady} {packageLabel}</div>
                                                    <div className={`font-bold ${mismatch ? 'text-red-500' : 'text-amber-500'}`}>{format(sumWeight(readyBags))} KG</div>
                                                    {mismatch && (
                                                        <div className="mt-2 text-xs text-red-600 font-bold flex items-center gap-2">
                                                            <AlertCircle size={14} />
                                                            Mismatch detected! Ready = {expectedReady} expected
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                            <div className="mt-4 text-[11px] text-orange-700 font-bold flex items-center gap-2 cursor-pointer hover:underline" onClick={()=>openDetail('orphan')}>
                                                <Recycle size={14} />
                                                Orphan / Unused {packageLabelSingular} Records: {orphanBags.length}
                                                {legacyReusableBags.length > 0 && <span className="text-teal-700">· Legacy Reusable Records: {legacyReusableBags.length}</span>}
                                                <span className="text-orange-500 font-normal">(no parent link, dangling voucher link, duplicates or unused — click to review &amp; delete)</span>
                                            </div>
                                            {detailModal && renderDetailTable(detailModal)}
                                        </>;
                                    })()}
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-6">

                                    {/* Button 1: Jumbo Bags In (Manufacturing) */}
                                    <button 
                                        onClick={() => {
                                            setReadyStockSubTab('in');
                                            setViewMode('detail');
                                            setViewingDetail('jumbo_in');
                                        }}
                                        className="group relative bg-white rounded-[2rem] p-8 border border-slate-200 shadow-xl hover:shadow-2xl hover:border-blue-500/50 transition-all duration-500 flex flex-col items-center text-center overflow-hidden h-full"
                                    >
                                        <div className="absolute top-0 left-0 w-full h-1.5 bg-gradient-to-right from-blue-500 to-indigo-600 opacity-0 group-hover:opacity-100 transition-opacity"></div>
                                        <div className="w-16 h-16 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center mb-6 group-hover:scale-110 group-hover:rotate-3 transition-transform duration-500 shadow-inner">
                                            <Layers size={32} />
                                        </div>
                                        <h3 className="text-base font-black text-[#1e3264] uppercase tracking-tight mb-3 leading-tight">
                                            {packageLabel} Inventory (In)
                                        </h3>
                                        <div className="flex flex-col gap-1 mb-6">
                                            <div className="flex items-center justify-center gap-2">
                                                <span className="text-[10px] font-black text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-100">
                                                    {inwardDashboardBags.length} {packageLabel.toUpperCase()}
                                                </span>
                                                <span className="text-[10px] font-black text-[#1e3264] bg-slate-100 px-2 py-0.5 rounded-full border border-slate-200">
                                                    {inwardDashboardRefs} REF NOS
                                                </span>
                                                <span className="text-[10px] font-black text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-100">
                                                    {formatWeight(inwardDashboardWeight)} KG
                                                </span>
                                            </div>
                                            <p className="text-[10px] text-slate-500 font-medium leading-relaxed">
                                                Detailed traceability for manufactured {String(packageLabel).toLowerCase()} with lot association.
                                            </p>
                                        </div>
                                        <div className="mt-auto px-4 py-2 bg-blue-50 text-blue-700 text-[9px] font-black rounded-full opacity-0 group-hover:opacity-100 transition-opacity uppercase">
                                            View Report
                                        </div>
                                    </button>

                                    {/* Button 2: Manufacturing Register */}
                                    <button 
                                        onClick={() => setViewingDetail('manuf_reg')}
                                        className="group relative bg-white rounded-[2rem] p-8 border border-slate-200 shadow-xl hover:shadow-2xl hover:border-[#1e3264]/50 transition-all duration-500 flex flex-col items-center text-center overflow-hidden h-full"
                                    >
                                        <div className="absolute top-0 left-0 w-full h-1.5 bg-gradient-to-right from-[#1e3264] to-[#2b5797] opacity-0 group-hover:opacity-100 transition-opacity"></div>
                                        <div className="w-16 h-16 rounded-2xl bg-slate-100 text-[#1e3264] flex items-center justify-center mb-6 group-hover:scale-110 transition-transform duration-500 shadow-inner">
                                            <FileSearch size={32} />
                                        </div>
                                        <h3 className="text-base font-black text-[#1e3264] uppercase tracking-tight mb-3 leading-tight">
                                            Production Register
                                        </h3>
                                        <div className="flex flex-col gap-1 mb-6">
                                            <div className="flex items-center justify-center gap-2">
                                                <span className="text-[10px] font-black text-[#1e3264] bg-slate-100 px-2 py-0.5 rounded-full border border-slate-200">
                                                    {stockJournals.length} VOUCHERS
                                                </span>
                                                <span className="text-[10px] font-black text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-100">
                                                    {stockJournals.reduce((acc, sj) => acc + getBagsForVoucher(sj).filter(b => !isBagReusable(b)).length, 0)} {packageLabel.toUpperCase()}
                                                </span>
                                                <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-100">
                                                    {formatWeight(stockJournals.reduce((acc, sj) => acc + (sj.produced || []).reduce((sum, p) => sum + Number(p.quantity || 0), 0), 0))} KG
                                                </span>
                                            </div>
                                            <p className="text-[10px] text-slate-500 font-medium leading-relaxed">
                                                Production logs and weight summaries for all cycles.
                                            </p>
                                        </div>
                                        <div className="mt-auto px-4 py-2 bg-[#1e3264]/10 text-[#1e3264] text-[9px] font-black rounded-full opacity-0 group-hover:opacity-100 transition-opacity uppercase">
                                            Open Register
                                        </div>
                                    </button>

                                    {/* Button 3: Jumbo Bags Out (Sales) */}
                                    <button 
                                        onClick={() => {
                                            setReadyStockSubTab('out');
                                            setViewMode('detail');
                                            setViewingDetail('jumbo_out');
                                        }}
                                        className="group relative bg-white rounded-[2rem] p-8 border border-slate-200 shadow-xl hover:shadow-2xl hover:border-emerald-500/50 transition-all duration-500 flex flex-col items-center text-center overflow-hidden h-full"
                                    >
                                        <div className="absolute top-0 left-0 w-full h-1.5 bg-gradient-to-right from-emerald-500 to-teal-600 opacity-0 group-hover:opacity-100 transition-opacity"></div>
                                        <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mb-6 group-hover:scale-110 group-hover:-rotate-3 transition-transform duration-500 shadow-inner">
                                            <TrendingUp size={32} />
                                        </div>
                                        <h3 className="text-base font-black text-[#1e3264] uppercase tracking-tight mb-3 leading-tight">
                                            {packageLabel} Outflow
                                        </h3>
                                        <div className="flex flex-col gap-1 mb-6">
                                            <div className="flex items-center justify-center gap-2">
                                                <span className="text-[10px] font-black text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-100">
                                                    {outwardDashboardBags.length} {packageLabel.toUpperCase()}
                                                </span>
                                                <span className="text-[10px] font-black text-[#1e3264] bg-slate-100 px-2 py-0.5 rounded-full border border-slate-200">
                                                    {outwardDashboardRefs} REF NOS
                                                </span>
                                                <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-100">
                                                    {formatWeight(outwardDashboardWeight)} KG
                                                </span>
                                            </div>
                                            <p className="text-[10px] text-slate-500 font-medium leading-relaxed">
                                                Track dispatches and sales deductions automatically.
                                            </p>
                                        </div>
                                        <div className="mt-auto px-4 py-2 bg-emerald-50 text-emerald-700 text-[9px] font-black rounded-full opacity-0 group-hover:opacity-100 transition-opacity uppercase">
                                            View Dispatches
                                        </div>
                                    </button>

                                    {/* Button 6: Reusable Jumbo Bags */}
                                    <button 
                                        onClick={() => setViewingDetail('reusable_bags')}
                                        className="group relative bg-white rounded-[2rem] p-8 border border-slate-200 shadow-xl hover:shadow-2xl hover:border-teal-500/50 transition-all duration-500 flex flex-col items-center text-center overflow-hidden h-full"
                                    >
                                        <div className="absolute top-0 left-0 w-full h-1.5 bg-gradient-to-right from-teal-400 to-cyan-500 opacity-0 group-hover:opacity-100 transition-opacity"></div>
                                        <div className="w-16 h-16 rounded-2xl bg-teal-50 text-teal-600 flex items-center justify-center mb-6 group-hover:scale-110 transition-transform duration-500 shadow-inner">
                                            <Recycle size={32} />
                                        </div>
                                        <h3 className="text-base font-black text-[#1e3264] uppercase tracking-tight mb-3 leading-tight">
                                            {REUSABLE_CONTAINER_LABEL}
                                        </h3>
                                        <div className="flex flex-col gap-1 mb-6">
                                            <div className="flex flex-wrap items-center justify-center gap-1.5 px-2">
                                                <span className="text-[10px] font-black text-teal-600 bg-teal-50 px-2 py-0.5 rounded-full border border-teal-100">
                                                    {reusableBags.filter(rb => rb.status === 'active').length} ACTIVE
                                                </span>
                                                <span className="text-[10px] font-black text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full border border-slate-200">
                                                    {reusableBags.length} TOTAL
                                                </span>
                                                <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                                                    {formatWeight(reusableBags.reduce((sum, rb) => sum + (Number(rb.totalWeight || 0) || (Array.isArray(rb.usageHistory) ? rb.usageHistory.reduce((s, h) => s + Number(h.qty || 0), 0) : 0)), 0))} KG
                                                </span>
                                            </div>
                                            <p className="text-[10px] text-slate-500 font-medium leading-relaxed">
                                                Dustbins approved for multiple reuses across production cycles.
                                            </p>
                                        </div>
                                        <div className="mt-auto px-4 py-2 bg-teal-50 text-teal-700 text-[9px] font-black rounded-full opacity-0 group-hover:opacity-100 transition-opacity uppercase">
                                            Manage {REUSABLE_CONTAINER_LABEL}
                                        </div>
                                    </button>

                                    {/* Button 4: Ready Stock Balance */}
                                    <button 
                                        onClick={() => {
                                            setReadyStockSubTab('remaining');
                                            setViewMode('summary');
                                            setViewingDetail('ready_stock');
                                        }}
                                        className="group relative bg-white rounded-[2rem] p-8 border border-slate-200 shadow-xl hover:shadow-2xl hover:border-amber-500/50 transition-all duration-500 flex flex-col items-center text-center overflow-hidden h-full"
                                    >
                                        <div className="absolute top-0 left-0 w-full h-1.5 bg-gradient-to-right from-amber-500 to-orange-600 opacity-0 group-hover:opacity-100 transition-opacity"></div>
                                        <div className="w-16 h-16 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mb-6 group-hover:scale-110 transition-transform duration-500 shadow-inner">
                                            <Archive size={32} />
                                        </div>
                                        <h3 className="text-base font-black text-[#1e3264] uppercase tracking-tight mb-3 leading-tight">
                                            Ready Stock Balance
                                        </h3>
                                        <div className="flex flex-col gap-1 mb-6">
                                            <div className="flex items-center justify-center gap-2">
                                                <span className="text-[10px] font-black text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-100">
                                                    {readyDashboardBags.length} {packageLabel.toUpperCase()}
                                                </span>
                                                <span className="text-[10px] font-black text-[#1e3264] bg-slate-100 px-2 py-0.5 rounded-full border border-slate-200">
                                                    {readyDashboardRefs} REF NOS
                                                </span>
                                                <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-100">
                                                    {formatWeight(readyDashboardWeight)} KG
                                                </span>
                                            </div>
                                            <p className="text-[10px] text-slate-500 font-medium leading-relaxed">
                                                Live view of available {String(packageLabel).toLowerCase()}. Sold {String(packageLabel).toLowerCase()} are excluded.
                                            </p>
                                        </div>
                                        <div className="mt-auto px-6 py-2 bg-amber-100 text-amber-800 text-[8px] font-black rounded-full uppercase tracking-widest opacity-0 group-hover:opacity-100 transition-opacity">
                                            Open Report
                                        </div>
                                    </button>
                                </div>
                            </div>
                        ) : viewingDetail === 'jumbo_allocated' ? (() => {
                            // Logic for JUMBO BAGS ALLOCATED INWARD
                            // We pull bags specifically from stockJournals (allocations)
                            const allocatedList = stockJournals.flatMap(sj => {
                                return getBagsForVoucher(sj).map(b => ({
                                    ...b,
                                    date: b.date || sj.date,
                                    voucherRefNo: b.voucherRefNo || sj.refNo,
                                    stockJournalId: sj.id
                                }));
                            });

                            const filteredAllocated = allocatedList.filter(b => {
                                const search = searchTerm.toLowerCase();
                                const bNo = (b.bagNo || '').toLowerCase();
                                const vRef = (b.voucherRefNo || '').toLowerCase();
                                return bNo.includes(search) || vRef.includes(search);
                            }).sort((a, b) => {
                                if (!sortConfig.key) return 0;
                                let aVal, bVal;
                                
                                if (sortConfig.key === 'date') {
                                    aVal = new Date(a.date || 0);
                                    bVal = new Date(b.date || 0);
                                } else if (sortConfig.key === 'voucher') {
                                    aVal = (a.voucherRefNo || '').toLowerCase();
                                    bVal = (b.voucherRefNo || '').toLowerCase();
                                } else if (sortConfig.key === 'bagNo') {
                                    aVal = (a.bagNo || '');
                                    bVal = (b.bagNo || '');
                                    return sortConfig.direction === 'asc' 
                                        ? aVal.localeCompare(bVal, undefined, { numeric: true, sensitivity: 'base' })
                                        : bVal.localeCompare(aVal, undefined, { numeric: true, sensitivity: 'base' });
                                } else if (sortConfig.key === 'weight') {
                                    aVal = Number(a.qty || 0);
                                    bVal = Number(b.qty || 0);
                                }

                                if (aVal < bVal) return sortConfig.direction === 'asc' ? -1 : 1;
                                if (aVal > bVal) return sortConfig.direction === 'asc' ? 1 : -1;
                                return 0;
                            });

                            const totalAllocatedWeight = filteredAllocated.reduce((acc, b) => acc + Number(b.qty || 0), 0);
                            const uniqueAllocatedRefCount = new Set(
                                allocatedList
                                    .map(b => String((b.voucherRefNo || b.stockJournalRefNo || '').trim()).toUpperCase())
                                    .filter(Boolean)
                            ).size;

                            const SortIcon = ({ column }) => {
                                if (sortConfig.key !== column) return <span className="ml-1 opacity-20">↕</span>;
                                return sortConfig.direction === 'asc' ? <span className="ml-1 text-white">↑</span> : <span className="ml-1 text-white">↓</span>;
                            };

                            return (
                                <div className="w-full h-full p-0 flex flex-col">
                                    <div className="bg-white border-none shadow-none overflow-hidden flex flex-col h-full">
                                        <div className="px-6 py-3 bg-violet-50 border-b border-violet-100 flex items-center gap-3 text-[10px] font-black uppercase tracking-widest">
                                            <span className="bg-violet-100 text-violet-700 px-2 py-0.5 rounded-full border border-violet-200">{allocatedList.length} {packageLabel.toUpperCase()}</span>
                                            <span className="bg-[#1e3264]/10 text-[#1e3264] px-2 py-0.5 rounded-full border border-[#1e3264]/20">{uniqueAllocatedRefCount} REF NOS</span>
                                            <span className="bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full border border-emerald-200">{formatWeight(totalAllocatedWeight)} KG</span>
                                        </div>
                                        <div className="overflow-x-auto flex-1">
                                            <table className="w-full text-left border-collapse">
                                                <thead>
                                                    <tr className="bg-violet-900 text-white select-none">
                                                        <th 
                                                            className="px-6 py-4 text-[10px] font-black uppercase tracking-widest cursor-pointer hover:bg-violet-800 transition-colors"
                                                            onClick={() => requestSort('date')}
                                                        >
                                                            Date <SortIcon column="date" />
                                                        </th>
                                                        <th 
                                                            className="px-6 py-4 text-[10px] font-black uppercase tracking-widest cursor-pointer hover:bg-violet-800 transition-colors"
                                                            onClick={() => requestSort('bagNo')}
                                                        >
                                                            {packageLabelSingular} No. <SortIcon column="bagNo" />
                                                        </th>
                                                        <th 
                                                            className="px-6 py-4 text-[10px] font-black uppercase tracking-widest cursor-pointer hover:bg-violet-800 transition-colors"
                                                            onClick={() => requestSort('voucher')}
                                                        >
                                                            Voucher No. (Ref) <SortIcon column="voucher" />
                                                        </th>
                                                        <th 
                                                            className="px-6 py-4 text-right text-[10px] font-black uppercase tracking-widest cursor-pointer hover:bg-violet-800 transition-colors"
                                                            onClick={() => requestSort('weight')}
                                                        >
                                                            Weight (KG) <SortIcon column="weight" />
                                                        </th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100">
                                                    {filteredAllocated.map((b, idx) => (
                                                        <tr key={idx} className="hover:bg-slate-50/80 transition-colors">
                                                            <td className="px-6 py-3 text-[11px] font-bold text-slate-500">{normalizeDate(b.date)}</td>
                                                            <td className="px-6 py-3">
                                                                <span className="bg-violet-50 text-violet-700 px-3 py-1 rounded-full text-[10px] font-black border border-violet-100 uppercase tracking-tighter">
                                                                    #{b.bagNo || b.id?.slice(-4)}
                                                                </span>
                                                            </td>
                                                            <td className="px-6 py-3 text-[11px] font-black text-[#1e3264] uppercase tracking-tight">{b.voucherRefNo || '-'}</td>
                                                            <td className="px-6 py-3 text-right text-[12px] font-black text-slate-900">{formatWeight(b.qty)}</td>
                                                        </tr>
                                                    ))}
                                                    {filteredAllocated.length === 0 && (
                                                        <tr>
                                                            <td colSpan="4" className="px-6 py-20 text-center text-slate-400 font-bold uppercase tracking-widest italic">
                                                                No Allocations Found for this period
                                                                <br/>
                                                                <span className="text-[10px] opacity-60">Check "Period From" date range</span>
                                                            </td>
                                                        </tr>
                                                    )}
                                                </tbody>
                                                <tfoot className="bg-slate-50 sticky bottom-0 border-t-2 border-slate-200">
                                                    <tr>
                                                        <td colSpan="3" className="px-6 py-4 text-right text-[10px] font-black text-slate-500 uppercase tracking-widest">Total Allocated:</td>
                                                        <td className="px-6 py-4 text-right text-[16px] font-black text-violet-700">{formatWeight(totalAllocatedWeight)}</td>
                                                    </tr>
                                                </tfoot>
                                            </table>
                                        </div>
                                    </div>
                                </div>
                            );
                        })() : (viewingDetail === 'jumbo_in' || viewingDetail === 'ready_stock' || viewingDetail === 'jumbo_out') ? (() => {
                            const normalizeStatus = (status) => String(status || '').trim().toLowerCase();

                            const isManufacturedBag = (b = {}) => {
                                const src = String(b.source || '').toLowerCase();
                                return !!(
                                    b.stockJournalId ||
                                    b.linkedStockJournalId ||
                                    b.voucherId ||
                                    b.originId ||
                                    b.parentVoucherId ||
                                    b.purchaseId ||
                                    b.salesId ||
                                    src.includes('prod') ||
                                    src.includes('manufact') ||
                                    src.includes('stock') ||
                                    src.includes('purch') ||
                                    src.includes('sale')
                                );
                            };

                            const activeSjIds = new Set(stockJournals.map(sj => String(sj.id)));
                            const activeSjRefs = new Set(stockJournals.map(sj => String(sj.refNo || '').trim().toLowerCase()).filter(Boolean));
                            const sjRefById = new Map(stockJournals.map(sj => [String(sj.id), sj.refNo || '']));

                            const directManufactured = bags
                                .filter(b => {
                                    if (!isManufacturedBag(b)) return false;
                                    
                                    const pId = String(b.stockJournalId || b.linkedStockJournalId || b.voucherId || b.originId || b.parentVoucherId || b.salesId || '').trim();
                                    const pRef = String(b.stockJournalRefNo || b.voucherRefNo || b.refNo || b.salesRefNo || '').trim().toLowerCase();

                                    // 1. If we have a parent ID, it MUST exist in our active stock journals
                                    if (pId && !activeSjIds.has(pId)) {
                                        if (b.purchaseId || b.salesId) return true; // Bypass active check for purchased/sold bags
                                        return false; // It's an orphan by ID! Exclude it.
                                    }

                                    // 2. If we have a parent RefNo, it MUST exist in our active stock journals
                                    if (pRef && !activeSjRefs.has(pRef)) {
                                        if (b.purchaseRefNo || b.purchaseId || b.salesRefNo || b.salesId) return true; // Bypass active check
                                        return false; // It's an orphan by RefNo! Exclude it.
                                    }

                                    // 3. If it has neither ID nor RefNo, it has no link to any active voucher
                                    if (!pId && !pRef) {
                                        if (b.purchaseId || b.purchaseRefNo || b.salesId || b.salesRefNo) return true;
                                        return false;
                                    }

                                    return true;
                                })
                                .map((b) => ({
                                    ...b,
                                    stockJournalRefNo: b.stockJournalRefNo || sjRefById.get(String(b.stockJournalId || b.linkedStockJournalId || '')) || '',
                                    voucherRefNo: b.voucherRefNo || b.stockJournalRefNo || b.salesRefNo || sjRefById.get(String(b.stockJournalId || b.linkedStockJournalId || '')) || '',
                                    date: b.date || b.soldDate
                                }));

                            const embeddedFromVouchers = stockJournals.flatMap(sj => {
                                const vchBags = getBagsForVoucher(sj);
                                return vchBags.map(b => ({
                                    ...b,
                                    date: b.date || sj.date,
                                    stockJournalRefNo: b.stockJournalRefNo || sj.refNo,
                                    stockJournalId: b.stockJournalId || sj.id,
                                    voucherRefNo: b.voucherRefNo || sj.refNo
                                }));
                            });

                            const mergedMap = new Map();
                            [...directManufactured, ...embeddedFromVouchers].forEach((b, idx) => {
                                const key = b.id || `${b.bagNo || 'na'}|${b.stockJournalId || b.voucherRefNo || 'na'}|${idx}`;
                                mergedMap.set(key, b);
                            });

                            // ✅ CALCULATE REUSABLE REFILLS CHRONOLOGICALLY ACROSS ENTIRE HISTORY
                            const allHistoricalBags = [...mergedMap.values()];
                            const reusableOccurrences = {};

                            allHistoricalBags.forEach(b => {
                                const cleanB = String(b.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                                const isReusable = b.isReusable || b.reusableBagId || reusableBags.some(rb => {
                                    const cleanR = String(rb.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                                    return cleanR === cleanB;
                                });
                                if (isReusable && cleanB) {
                                    if (!reusableOccurrences[cleanB]) {
                                        reusableOccurrences[cleanB] = [];
                                    }
                                    reusableOccurrences[cleanB].push(b);
                                }
                            });

                            Object.keys(reusableOccurrences).forEach(cleanB => {
                                const occurrences = reusableOccurrences[cleanB];
                                occurrences.sort((a, b) => {
                                    const dateA = new Date(normalizeDateKey(a.date) || '1970-01-01');
                                    const dateB = new Date(normalizeDateKey(b.date) || '1970-01-01');
                                    if (dateA.getTime() !== dateB.getTime()) {
                                        return dateA.getTime() - dateB.getTime();
                                    }
                                    return String(a.id || '').localeCompare(String(b.id || ''));
                                });
                                occurrences.forEach((occ, idx) => {
                                    occ.isRefill = idx > 0;
                                    occ.refillCount = idx; // 0 is initial, >=1 is refill/reuse
                                });
                            });

                            const productionBagsList = allHistoricalBags.filter((b) => {
                                if (isBagReusable(b)) return false;
                                // Include bags linked to manufacturing, purchase, OR sales (for JUMBO OUT tracking)
                                const isTracked = b.stockJournalId || b.stockJournalRefNo || b.voucherRefNo || b.purchaseId || b.purchaseRefNo || b.salesId || b.salesRefNo;
                                if (!isTracked) return false;
                                
                                const bagDate = normalizeDateKey(b.date || b.soldDate);
                                if (!bagDate) return true;
                                return bagDate >= dateRange.from && bagDate <= dateRange.to;
                            });

                            const soldFromBagCollection = bags
                                .filter(b => normalizeStatus(b.status) === 'sold')
                                .map(b => ({
                                    ...b,
                                    date: b.date || b.soldDate,
                                    voucherRefNo: b.voucherRefNo || b.salesRefNo || '',
                                    stockJournalRefNo: b.stockJournalRefNo || ''
                                }));

                            const soldFromSalesInvoices = salesInvoices.flatMap((inv) => {
                                const invDate = normalizeDateKey(inv.date);
                                const sold = Array.isArray(inv.soldBags) ? inv.soldBags : [];
                                return sold.map((b, idx) => ({
                                    ...b,
                                    id: b.id || `inv-${inv.id}-sold-${idx}`,
                                    productId: b.productId,
                                    qty: Number(b.qty || 0),
                                    status: 'sold',
                                    salesId: inv.id,
                                    salesRefNo: inv.refNo || b.salesRefNo || '',
                                    voucherRefNo: b.voucherRefNo || inv.refNo || '',
                                    date: b.date || b.soldDate || invDate || inv.date,
                                    soldDate: b.soldDate || invDate || inv.date
                                }));
                            }).filter((b) => {
                                const bagDate = normalizeDateKey(b.soldDate || b.date);
                                if (!bagDate) return true;
                                return bagDate >= dateRange.from && bagDate <= dateRange.to;
                            });

                            const salesByBagId = new Map();
                            const salesByBagNo = new Map();
                            soldFromSalesInvoices.forEach((bag) => {
                                const bagId = String(bag.id || '').trim();
                                const bagNo = String(bag.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                                if (bagId) salesByBagId.set(bagId, bag);
                                if (bagNo) salesByBagNo.set(bagNo, bag);
                            });

                            const enrichWithSalesLink = (bag) => {
                                const bagId = String(bag?.id || '').trim();
                                const bagNo = String(bag?.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                                const match = (bagId && salesByBagId.get(bagId)) || (bagNo && salesByBagNo.get(bagNo));
                                if (!match) return bag;
                                return {
                                    ...bag,
                                    salesId: bag.salesId || match.salesId || '',
                                    salesRefNo: bag.salesRefNo || match.salesRefNo || '',
                                    voucherRefNo: bag.salesRefNo || match.salesRefNo || bag.voucherRefNo || '',
                                    soldDate: bag.soldDate || match.soldDate || bag.date,
                                    status: 'sold'
                                };
                            };

                            const soldBagIds = new Set(
                                soldFromSalesInvoices.map(b => String(b.id || '').trim()).filter(Boolean)
                            );
                            const soldBagNos = new Set(
                                soldFromSalesInvoices.map(b => String(b.bagNo || '').replace(/^#/, '').trim().toUpperCase()).filter(Boolean)
                            );

                            // Invoice-driven: a bag counts as sold only while a LIVE sales voucher holds it.
                            const isBagMarkedSold = (bag) => {
                                const bagId = String(bag?.id || '').trim();
                                const bagNo = String(bag?.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                                return (bagId && soldBagIds.has(bagId)) || (bagNo && soldBagNos.has(bagNo));
                            };

                            // ✅ DYNAMICALLY FILTER LIST BY SUB-TAB VALUE
                            const subTabFilteredList = productionBagsList.filter(b => {
                                const isSold = isBagMarkedSold(b);
                                if (readyStockSubTab === 'out') {
                                    return isSold;
                                } else if (readyStockSubTab === 'remaining') {
                                    return !isSold;
                                }
                                return true; // 'in' shows all
                            });

                            // Always include sold data from both bag docs and sales invoices when OUT is open.
                            let filteredBagsList;
                            if (readyStockSubTab === 'out') {
                                const mergedOut = new Map();
                                [...subTabFilteredList, ...soldFromBagCollection, ...soldFromSalesInvoices].forEach((rawBag, idx) => {
                                    const b = enrichWithSalesLink(rawBag);
                                    const bagId = String(b.id || '').trim();
                                    const bagNo = String(b.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                                    const salesRef = String(b.salesRefNo || b.voucherRefNo || '').trim().toUpperCase();
                                    const key = `${salesRef || 'NA'}|${bagNo || bagId || `IDX-${idx}`}`;
                                    mergedOut.set(key, b);
                                });

                                filteredBagsList = [...mergedOut.values()]
                                    .filter(b => {
                                        const linked = enrichWithSalesLink(b);
                                        return isBagMarkedSold(linked) && !!(linked.salesId || linked.salesRefNo);
                                    })
                                    .filter(b => !selectedReadyStockProductId || b.productId === selectedReadyStockProductId)
                                    .filter(b => {
                                        const search = searchTerm.toLowerCase();
                                        const prodName = getProductName(b.productId).toLowerCase();
                                        const ref = (b.stockJournalRefNo || b.voucherRefNo || b.refNo || b.salesRefNo || '').toLowerCase();
                                        const bNo = (b.bagNo || '').toLowerCase();
                                        return prodName.includes(search) || ref.includes(search) || bNo.includes(search);
                                    });

                                const finalDedupedOut = new Map();
                                filteredBagsList.forEach((rawBag, idx) => {
                                    const b = enrichWithSalesLink(rawBag);
                                    const bagId = String(b.id || '').trim();
                                    const bagNo = String(b.bagNo || '').replace(/^#/, '').trim().toUpperCase();
                                    const salesRef = String(b.salesRefNo || b.voucherRefNo || '').trim().toUpperCase();
                                    const dedupeKey = `${salesRef || 'NA'}|${bagNo || bagId || `IDX-${idx}`}`;
                                    if (!finalDedupedOut.has(dedupeKey)) {
                                        finalDedupedOut.set(dedupeKey, b);
                                    }
                                });
                                filteredBagsList = [...finalDedupedOut.values()];
                            } else {
                                filteredBagsList = subTabFilteredList
                                    .filter(b => !selectedReadyStockProductId || b.productId === selectedReadyStockProductId)
                                    .filter(b => {
                                        const search = searchTerm.toLowerCase();
                                        const prodName = getProductName(b.productId).toLowerCase();
                                        const ref = (b.stockJournalRefNo || b.voucherRefNo || b.refNo || '').toLowerCase();
                                        const bNo = (b.bagNo || '').toLowerCase();
                                        return prodName.includes(search) || ref.includes(search) || bNo.includes(search);
                                    });
                            }

                            // Apply sorting
                            filteredBagsList = filteredBagsList.sort((a, b) => {
                                if (!sortConfig.key) return 0;
                                let aVal, bVal;
                                
                                if (sortConfig.key === 'date') {
                                    const aDate = readyStockSubTab === 'out' ? (a.soldDate || a.date) : a.date;
                                    const bDate = readyStockSubTab === 'out' ? (b.soldDate || b.date) : b.date;
                                    aVal = new Date(aDate || 0);
                                    bVal = new Date(bDate || 0);
                                } else if (sortConfig.key === 'voucher') {
                                    aVal = (a.stockJournalRefNo || a.voucherRefNo || a.salesRefNo || '').toLowerCase();
                                    bVal = (b.stockJournalRefNo || b.voucherRefNo || b.salesRefNo || '').toLowerCase();
                                    } else if (sortConfig.key === 'voucherType') {
                                        aVal = getVoucherType(a).toLowerCase();
                                        bVal = getVoucherType(b).toLowerCase();
                                    } else if (sortConfig.key === 'bagNo') {
                                        aVal = (a.bagNo || '');
                                        bVal = (b.bagNo || '');
                                        return sortConfig.direction === 'asc' 
                                            ? aVal.localeCompare(bVal, undefined, { numeric: true, sensitivity: 'base' })
                                            : bVal.localeCompare(aVal, undefined, { numeric: true, sensitivity: 'base' });
                                    } else if (sortConfig.key === 'weight') {
                                        aVal = Number(a.qty || 0);
                                        bVal = Number(b.qty || 0);
                                    }

                                    if (aVal < bVal) return sortConfig.direction === 'asc' ? -1 : 1;
                                    if (aVal > bVal) return sortConfig.direction === 'asc' ? 1 : -1;
                                    return 0;
                                });

                            const totalWeight = filteredBagsList.reduce((acc, b) => acc + Number(b.qty || 0), 0);
                            const totalVoucherRefs = new Set(
                                filteredBagsList
                                    .map(b => readyStockSubTab === 'out'
                                        ? (b.salesRefNo || b.voucherRefNo || '')
                                        : (b.stockJournalRefNo || b.voucherRefNo || ''))
                                    .filter(Boolean)
                            ).size;

                            const getVoucherType = (bag) => {
                                if (readyStockSubTab === 'out') {
                                    if (bag.salesRefNo || bag.salesId) return 'SALE';
                                } else {
                                    if (bag.voucherRefNo || bag.stockJournalRefNo || bag.stockJournalId) return 'MFG';
                                    if (bag.purchaseRefNo || bag.purchaseId) return 'PURCHASE';
                                }
                                
                                // Fallbacks
                                if (bag.salesRefNo || bag.salesId) return 'SALE';
                                if (bag.voucherRefNo || bag.stockJournalRefNo || bag.stockJournalId) return 'MFG';
                                if (bag.purchaseRefNo || bag.purchaseId) return 'PURCHASE';
                                return 'MFG'; 
                            };

                            const SortIcon = ({ column }) => {
                                if (sortConfig.key !== column) return <span className="ml-1 opacity-20">↕</span>;
                                return sortConfig.direction === 'asc' ? <span className="ml-1 text-white">↑</span> : <span className="ml-1 text-white">↓</span>;
                            };

                             const getSummary = () => {
                                 const summaryMap = {};
                                 
                                 // Initialize with all products
                                 products.forEach(p => {
                                     summaryMap[p.id] = {
                                         productId: p.id,
                                         productName: p.name,
                                         totalIn: 0,
                                         totalInWeight: 0,
                                         totalOut: 0,
                                         totalOutWeight: 0,
                                         remaining: 0,
                                         remainingWeight: 0
                                     };
                                 });

                                 // Logic: IN Balance = Manufactured (productionBagsList)
                                 productionBagsList.forEach(b => {
                                     if (summaryMap[b.productId]) {
                                         if (!isBagReusable(b)) {
                                             summaryMap[b.productId].totalIn++;
                                         }
                                         summaryMap[b.productId].totalInWeight += Number(b.qty || 0);
                                     }
                                 });

                                 // Logic: Remaining Balance = unsold bags in this voucher/production list
                                 productionBagsList.forEach(b => {
                                     const isSold = isBagMarkedSold(b);
                                     if (!isSold && summaryMap[b.productId]) {
                                         if (!isBagReusable(b)) {
                                             summaryMap[b.productId].remaining++;
                                         }
                                         summaryMap[b.productId].remainingWeight += Number(b.qty || 0);
                                     }
                                 });

                                 // Logic: OUT Balance = sold bags from the IN pool
                                 Object.keys(summaryMap).forEach(pId => {
                                     summaryMap[pId].totalOut = Math.max(0, summaryMap[pId].totalIn - summaryMap[pId].remaining);
                                     summaryMap[pId].totalOutWeight = Math.max(0, summaryMap[pId].totalInWeight - summaryMap[pId].remainingWeight);
                                 });

                                 return Object.values(summaryMap).sort((a, b) => b.totalIn - a.totalIn);
                             };

                            return (
                                <div className="w-full h-full p-0">
                                    <div className="bg-white border-none shadow-none overflow-hidden flex flex-col h-full">
                                        <div className="overflow-x-auto">
                                            <table className="w-full text-left border-collapse">
                                                <thead>
                                                    <tr className="bg-[#1e3264] text-white">
                                                        <th className="px-6 py-2 w-fit">
                                                            {viewMode === 'detail' ? (
                                                                <div className="flex items-center gap-3">
                                                                    <button
                                                                        onClick={() => {
                                                                            setViewMode('summary');
                                                                            setSelectedReadyStockProductId('');
                                                                        }}
                                                                        className="bg-white/20 hover:bg-white/30 text-white text-[9px] font-black px-3 py-1.5 rounded-lg transition-all flex items-center justify-center gap-2 border border-white/10 uppercase tracking-widest"
                                                                    >
                                                                        <Layers size={12} />
                                                                        STOCK WISE SUMMARY
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => requestSort('date')}
                                                                        className="text-[10px] font-black uppercase tracking-widest hover:text-blue-100 transition-colors"
                                                                    >
                                                                        DATE <SortIcon column="date" />
                                                                    </button>
                                                                    {selectedReadyStockProductId && (
                                                                        <button
                                                                            onClick={() => setSelectedReadyStockProductId('')}
                                                                            className="bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-100 text-[9px] font-black px-3 py-1.5 rounded-lg transition-all border border-emerald-300/30 uppercase tracking-widest"
                                                                            title="Clear product filter"
                                                                        >
                                                                            FILTER: {getProductName(selectedReadyStockProductId)} (CLEAR)
                                                                        </button>
                                                                    )}
                                                                    <div className="flex items-center bg-black/20 p-1 rounded-xl border border-white/5 shadow-inner">
                                                                        <button
                                                                            onClick={() => setReadyStockSubTab('in')}
                                                                            className={`px-4 py-1.5 rounded-lg text-[10px] font-black uppercase transition-all ${readyStockSubTab === 'in' ? 'bg-white text-[#1e3264] shadow-lg' : 'text-white/60 hover:text-white hover:bg-white/10'}`}
                                                                        >
                                                                            {packageLabel.toUpperCase()} IN
                                                                        </button>
                                                                        <button
                                                                            onClick={() => setReadyStockSubTab('out')}
                                                                            className={`px-4 py-1.5 rounded-lg text-[10px] font-black uppercase transition-all ${readyStockSubTab === 'out' ? 'bg-white text-[#1e3264] shadow-lg' : 'text-white/60 hover:text-white hover:bg-white/10'}`}
                                                                        >
                                                                            {packageLabel.toUpperCase()} OUT
                                                                        </button>
                                                                        <button
                                                                            onClick={() => setReadyStockSubTab('remaining')}
                                                                            className={`px-4 py-1.5 rounded-lg text-[10px] font-black uppercase transition-all ${readyStockSubTab === 'remaining' ? 'bg-white text-[#1e3264] shadow-lg' : 'text-white/60 hover:text-white hover:bg-white/10'}`}
                                                                        >
                                                                            {packageLabel.toUpperCase()} REMAINING
                                                                        </button>
                                                                    </div>
                                                                </div>
                                                            ) : (
                                                                <button 
                                                                    onClick={() => {
                                                                        if (viewMode === 'detail') {
                                                                            setViewMode('summary');
                                                                            setSelectedReadyStockProductId('');
                                                                        } else {
                                                                            setViewMode('detail');
                                                                        }
                                                                    }}
                                                                    className="bg-white/20 hover:bg-white/30 text-white text-[9px] font-black px-3 py-1.5 rounded-lg transition-all flex items-center justify-center gap-2 border border-white/10 uppercase tracking-widest"
                                                                >
                                                                    <List size={12} />
                                                                    VIEW DETAILED
                                                                </button>
                                                            )}
                                                        </th>
                                                        {viewMode === 'detail' ? (
                                                            <>
                                                                <th 
                                                                    className="px-6 py-2 text-[10px] font-black uppercase tracking-widest cursor-pointer hover:bg-[#2b458a] transition-colors"
                                                                    onClick={() => requestSort('bagNo')}
                                                                >
                                                                    <div className="text-white mb-1 text-[26px] font-bold leading-tight tracking-tighter">{filteredBagsList.filter(b => !isBagReusable(b)).length}</div>
                                                                    {packageLabel.toUpperCase()} <SortIcon column="bagNo" />
                                                                </th>
                                                                <th 
                                                                    className="px-6 py-2 text-[10px] font-black uppercase tracking-widest cursor-pointer hover:bg-[#2b458a] transition-colors"
                                                                    onClick={() => requestSort('voucher')}
                                                                >
                                                                    {readyStockSubTab === 'in' && (
                                                                        <div className="text-white mb-1 text-[26px] font-bold leading-tight tracking-tighter">
                                                                            {new Set(filteredBagsList.map(b => b.stockJournalRefNo || b.voucherRefNo).filter(Boolean)).size}
                                                                            <span className="text-[10px] ml-2 opacity-80 font-normal">MFG REFs</span>
                                                                        </div>
                                                                    )}
                                                                    {readyStockSubTab === 'out' && (
                                                                        <div className="text-white mb-1 text-[26px] font-bold leading-tight tracking-tighter">
                                                                            {totalVoucherRefs}
                                                                            <span className="text-[10px] ml-2 opacity-80 font-normal">SALE REFs</span>
                                                                        </div>
                                                                    )}
                                                                    REF NO. <SortIcon column="voucher" />
                                                                </th>
                                                                <th
                                                                    className="px-6 py-2 text-[10px] font-black uppercase tracking-widest cursor-pointer hover:bg-[#2b458a] transition-colors"
                                                                    onClick={() => requestSort('voucherType')}
                                                                >
                                                                    VCH TYPE <SortIcon column="voucherType" />
                                                                </th>
                                                                <th 
                                                                    className="px-6 py-2 text-right text-[10px] font-black uppercase tracking-widest cursor-pointer hover:bg-[#2b458a] transition-colors"
                                                                    onClick={() => requestSort('weight')}
                                                                >
                                                                    <div className="text-white mb-1 text-[26px] font-bold leading-tight tracking-tighter">{formatWeight(totalWeight)}</div>
                                                                    WEIGHT (KG) <SortIcon column="weight" />
                                                                </th>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <th className="px-6 py-2 text-left text-[10px] font-black uppercase tracking-widest">
                                                                    PRODUCT NAME
                                                                </th>
                                                                <th className="px-6 py-2 text-center text-[10px] font-black uppercase tracking-widest">
                                                                    <div className="text-white mb-1 text-[26px] font-bold leading-tight tracking-tighter text-center">
                                                                        {getSummary().reduce((acc, s) => acc + s.totalIn, 0)}
                                                                    </div>
                                                                    IN {packageLabel.toUpperCase()}
                                                                </th>
                                                                <th className="px-6 py-2 text-center text-[10px] font-black uppercase tracking-widest text-red-300">
                                                                    <div className="text-red-300 mb-1 text-[26px] font-bold leading-tight tracking-tighter text-center">
                                                                        {getSummary().reduce((acc, s) => acc + s.totalOut, 0)}
                                                                    </div>
                                                                    OUT {packageLabel.toUpperCase()}
                                                                </th>
                                                                <th className="px-6 py-2 text-right text-[10px] font-black uppercase tracking-widest text-emerald-300">
                                                                    <div className="text-white mb-1 text-[26px] font-bold leading-tight tracking-tighter text-right">
                                                                        {getSummary().reduce((acc, s) => acc + s.remaining, 0)} {packageLabel.toUpperCase()}
                                                                        <div className="text-[11px] opacity-80 mt-[-4px] font-mono">{formatWeight(getSummary().reduce((acc, s) => acc + s.remainingWeight, 0))} KG</div>
                                                                    </div>
                                                                    STOCK BALANCE (IN-OUT)
                                                                </th>
                                                            </>
                                                        )}
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100 text-xs">
                                                    {viewMode === 'detail' ? (
                                                        filteredBagsList.map((bag, i) => (
                                                            <tr key={`${bag.id}-${i}`} className={`h-[21px] ${i % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'} hover:bg-blue-50 transition-colors group`}>
                                                                <td className="px-6 py-0 font-mono text-[10px] text-slate-500 leading-none">
                                                                    {readyStockSubTab === 'out' ? bag.soldDate : bag.date}
                                                                </td>
                                                                <td className="px-6 py-0 leading-none">
                                                                    <div className="flex items-center gap-2">
                                                                        <span className="bg-blue-50 text-blue-700 px-2 py-0.5 rounded-full text-[9px] font-black border border-blue-100">
                                                                            #{bag.bagNo || 'N/A'}
                                                                        </span>
                                                                        {(bag.isReusable || bag.isRefill || bag.reusableBagId || reusableBags.some(rb => String(rb.bagNo || '').replace(/^#/, '').trim().toUpperCase() === String(bag.bagNo || '').replace(/^#/, '').trim().toUpperCase())) && (
                                                                            <span className="bg-teal-100 text-teal-800 px-1.5 py-0.5 rounded text-[8px] font-black uppercase border border-teal-200 ml-1">
                                                                                REUSE {packageLabelSingular.toUpperCase()}
                                                                            </span>
                                                                        )}
                                                                        <span className="text-[8px] font-bold text-slate-400 uppercase truncate max-w-[150px]">
                                                                            {getProductName(bag.productId)}
                                                                        </span>
                                                                    </div>
                                                                </td>
                                                                <td className="px-6 py-0 font-bold text-[#1e3264] text-[10px] leading-none uppercase">
                                                                    {getBagRefNo(bag) === '-' && readyStockSubTab === 'in' ? (
                                                                        <div className="flex items-center justify-between w-full">
                                                                            <span className="text-red-500 bg-red-50 border border-red-200 px-2 py-0.5 rounded font-black text-[9px] uppercase tracking-widest truncate">
                                                                                ORPHAN {packageLabelSingular.toUpperCase()}
                                                                            </span>
                                                                            <button 
                                                                                onClick={(e) => { 
                                                                                    e.stopPropagation(); 
                                                                                    alert(`Trash icon clicked for ${String(packageLabelSingular).toLowerCase()}: ` + (bag.bagNo || 'Unknown'));
                                                                                    handleDeleteOrphanBag(bag); 
                                                                                }} 
                                                                                className="text-red-400 hover:text-red-600 hover:bg-red-50 p-1 rounded transition-colors ml-2"
                                                                                title={`Delete Orphan ${packageLabelSingular}`}
                                                                            >
                                                                                <Trash2 size={12} />
                                                                            </button>
                                                                        </div>
                                                                    ) : (
                                                                        <div className="flex items-center justify-between w-full">
                                                                            <span className="truncate">{getBagRefNo(bag)}</span>
                                                                            {readyStockSubTab === 'in' && getBagRefNo(bag) !== '-' && (
                                                                                <button 
                                                                                    onClick={(e) => { 
                                                                                        e.stopPropagation(); 
                                                                                        alert("âŒ Cannot delete this bag directly! It has a parent voucher. You must delete the parent voucher directly to remove this bag."); 
                                                                                    }} 
                                                                                    className="text-slate-300 hover:text-slate-400 p-1 transition-colors cursor-not-allowed ml-2"
                                                                                    title="Cannot delete directly. Has parent voucher."
                                                                                >
                                                                                    <Trash2 size={12} />
                                                                                </button>
                                                                            )}
                                                                        </div>
                                                                    )}
                                                                </td>
                                                                <td className="px-6 py-0 font-bold text-[10px] leading-none uppercase text-slate-600">
                                                                    {getVoucherType(bag)}
                                                                </td>
                                                                <td className="px-6 py-0 text-right font-mono font-black text-[#1e3264] text-[10px] leading-none">
                                                                    {formatWeight(bag.qty)}
                                                                </td>
                                                                {readyStockSubTab === 'out' && (
                                                                    <td className="px-3 py-0 text-center leading-none">
                                                                        <button
                                                                            onClick={(e) => { e.stopPropagation(); handleForceReleaseBag(bag); }}
                                                                            className="p-1 rounded transition-all text-amber-500 hover:text-amber-700 hover:bg-amber-50"
                                                                            title={`Force release ${String(packageLabelSingular).toLowerCase()} #${bag.bagNo} back to IN STOCK`}
                                                                        >
                                                                            <RefreshCw size={12} />
                                                                        </button>
                                                                    </td>
                                                                )}
                                                            </tr>
                                                        ))
                                                    ) : (
                                                        getSummary().map((s, i) => (
                                                            <tr
                                                                key={s.productId}
                                                                onClick={() => {
                                                                    setSelectedReadyStockProductId(s.productId);
                                                                    setReadyStockSubTab('remaining');
                                                                    setViewMode('detail');
                                                                }}
                                                                className={`h-[40px] ${i % 2 === 0 ? 'bg-white' : 'bg-blue-50/10'} hover:bg-blue-50 transition-colors group text-[11px] cursor-pointer`}
                                                                title={`View remaining ${String(packageLabel).toLowerCase()} details for ${getProductName(s.productId)}`}
                                                            >
                                                                <td className="px-6 py-0 font-black text-slate-400 text-[10px] italic">{i + 1}</td>
                                                                <td className="px-6 py-0">
                                                                    <div className="font-black text-slate-700 uppercase tracking-tight">
                                                                        {getProductName(s.productId)}
                                                                    </div>
                                                                </td>
                                                                <td className="px-6 py-0 text-center">
                                                                    <div className="flex flex-col items-center">
                                                                        <span className="text-[12px] font-black text-slate-400">{s.totalIn}</span>
                                                                        <span className="text-[8px] font-bold text-slate-300 uppercase leading-none">{formatWeight(s.totalInWeight)} KG</span>
                                                                    </div>
                                                                </td>
                                                                <td className="px-6 py-0 text-center">
                                                                    <div className="flex flex-col items-center">
                                                                        <span className="text-[12px] font-black text-red-400">{s.totalOut}</span>
                                                                        <span className="text-[8px] font-bold text-red-300 uppercase leading-none">{formatWeight(s.totalOutWeight)} KG</span>
                                                                    </div>
                                                                </td>
                                                                <td className="px-6 py-0 text-right">
                                                                    <div className="flex flex-col items-end">
                                                                        <span className="px-3 py-0.5 rounded bg-emerald-600 text-white text-[13px] font-black shadow-sm mb-0.5">
                                                                            {s.remaining} {packageLabel.toUpperCase()}
                                                                        </span>
                                                                        <div className="text-[11px] font-black text-emerald-700 font-mono">
                                                                            {formatWeight(s.remainingWeight)} <span className="text-[8px] opacity-60 ml-0.5 uppercase">KG</span>
                                                                        </div>
                                                                    </div>
                                                                </td>
                                                            </tr>
                                                        ))
                                                    )}
                                                    {filteredBagsList.length === 0 && (
                                                        <tr>
                                                            <td colSpan={5} className="px-6 py-20 text-center">
                                                                <Clock size={40} className="mx-auto text-slate-300 mb-4" />
                                                                <div className="text-sm font-bold text-slate-400 uppercase tracking-widest">
                                                                    {searchTerm ? 'No stock matches your search' : `No ${packageLabel} in Stock`}
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    )}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                </div>
                            );
                        })() : viewingDetail === 'manuf_reg' ? (() => {
                            // Logic for MANUFACTURING REGISTER
                            const sortedJournals = [...stockJournals]
                                .filter(sj => {
                                    const search = searchTerm.toLowerCase();
                                    const ref = (sj.refNo || '').toLowerCase();
                                    const prodItems = (sj.produced || []).map(p => getProductName(p.productId).toLowerCase()).join(' ');
                                    return ref.includes(search) || prodItems.includes(search);
                                })
                                .sort((a, b) => {
                                    if (!sortConfig.key) return 0;
                                    let aVal, bVal;

                                    if (sortConfig.key === 'date') {
                                        aVal = new Date(a.date || 0);
                                        bVal = new Date(b.date || 0);
                                    } else if (sortConfig.key === 'voucher') {
                                        aVal = (a.refNo || '');
                                        bVal = (b.refNo || '');
                                        return sortConfig.direction === 'asc' 
                                            ? aVal.localeCompare(bVal, undefined, { numeric: true, sensitivity: 'base' })
                                            : bVal.localeCompare(aVal, undefined, { numeric: true, sensitivity: 'base' });
                                    } else if (sortConfig.key === 'bagsCount') {
                                        aVal = getBagsForVoucher(a).filter(b => !isBagReusable(b)).length;
                                        bVal = getBagsForVoucher(b).filter(b => !isBagReusable(b)).length;
                                    } else if (sortConfig.key === 'weight') {
                                        aVal = (a.produced || []).reduce((sum, p) => sum + Number(p.quantity || 0), 0);
                                        bVal = (b.produced || []).reduce((sum, p) => sum + Number(p.quantity || 0), 0);
                                    }

                                    if (aVal < bVal) return sortConfig.direction === 'asc' ? -1 : 1;
                                    if (aVal > bVal) return sortConfig.direction === 'asc' ? 1 : -1;
                                    return 0;
                                });

                            const totalVouchersCount = sortedJournals.length;
                            const totalWeightProduced = sortedJournals.reduce((acc, sj) => {
                                const producedWt = (sj.produced || []).reduce((sum, p) => sum + Number(p.quantity || 0), 0);
                                return acc + producedWt;
                            }, 0);
                            const totalBagsProduced = sortedJournals.reduce((acc, sj) => acc + getBagsForVoucher(sj).filter(b => !isBagReusable(b)).length, 0);

                            const SortIcon = ({ column }) => {
                                if (sortConfig.key !== column) return <span className="ml-1 opacity-20">↕</span>;
                                return sortConfig.direction === 'asc' ? <span className="ml-1 text-white">↑</span> : <span className="ml-1 text-white">↓</span>;
                            };

                            return (
                                <div className="w-full h-full p-0 flex flex-col">
                                    <div className="bg-white border-none shadow-none overflow-hidden flex flex-col h-full">
                                        <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-[10px] font-black uppercase tracking-widest">
                                            <div className="flex items-center gap-3">
                                                <span className="bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full border border-blue-200">{totalVouchersCount} Vouchers</span>
                                                <span className="bg-violet-100 text-violet-700 px-2 py-0.5 rounded-full border border-violet-200">{totalBagsProduced} {packageLabel}</span>
                                                <span className="bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full border border-emerald-200">{formatWeight(totalWeightProduced)} KG Produced</span>
                                            </div>
                                            <button
                                                onClick={() => setShowManufSummary(true)}
                                                className="flex items-center gap-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[9px] font-black px-4 py-2 rounded-xl transition-all border border-blue-500/20 shadow-md shadow-blue-500/10 cursor-pointer active:scale-95 uppercase tracking-widest"
                                            >
                                                <FileSpreadsheet size={12} />
                                                Summary Report
                                            </button>
                                        </div>
                                        <div className="overflow-x-auto flex-1">
                                            <table className="w-full text-left border-collapse">
                                                <thead>
                                                    <tr className="bg-[#1e3264] text-white select-none">
                                                        <th 
                                                            className="px-6 py-4 text-[10px] font-black uppercase tracking-widest cursor-pointer hover:bg-[#2b458a] transition-colors"
                                                            onClick={() => requestSort('date')}
                                                        >
                                                            Date <SortIcon column="date" />
                                                        </th>
                                                        <th 
                                                            className="px-6 py-4 text-[10px] font-black uppercase tracking-widest cursor-pointer hover:bg-[#2b458a] transition-colors"
                                                            onClick={() => requestSort('voucher')}
                                                        >
                                                            Voucher No. (Ref) <SortIcon column="voucher" />
                                                        </th>
                                                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest">Produced Products</th>
                                                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest">Consumed Materials</th>
                                                        <th 
                                                            className="px-6 py-4 text-center text-[10px] font-black uppercase tracking-widest cursor-pointer hover:bg-[#2b458a] transition-colors"
                                                            onClick={() => requestSort('bagsCount')}
                                                        >
                                                            <div className="text-white mb-1 text-[26px] font-bold leading-tight tracking-tighter text-center">{totalBagsProduced}</div>
                                                            {packageLabel} <SortIcon column="bagsCount" />
                                                        </th>
                                                        <th 
                                                            className="px-6 py-4 text-right text-[10px] font-black uppercase tracking-widest cursor-pointer hover:bg-[#2b458a] transition-colors"
                                                            onClick={() => requestSort('weight')}
                                                        >
                                                            <div className="text-white mb-1 text-[26px] font-bold leading-tight tracking-tighter text-right">{formatWeight(totalWeightProduced)}</div>
                                                            Weight Produced (KG) <SortIcon column="weight" />
                                                        </th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100 text-xs">
                                                    {sortedJournals.map((sj, idx) => {
                                                        const producedWt = (sj.produced || []).reduce((sum, p) => sum + Number(p.quantity || 0), 0);
                                                        const mfgBags = getBagsForVoucher(sj).filter(b => !isBagReusable(b));
                                                        const isExpanded = expandedVchId === sj.id;
                                                        
                                                        return (
                                                            <React.Fragment key={sj.id || idx}>
                                                                <tr 
                                                                    onClick={() => setExpandedVchId(isExpanded ? null : sj.id)}
                                                                    className="hover:bg-slate-50/80 transition-colors cursor-pointer"
                                                                >
                                                                    <td className="px-6 py-3 text-[11px] font-bold text-slate-500">{normalizeDate(sj.date)}</td>
                                                                    <td className="px-6 py-3 text-[11px] font-black text-[#1e3264] uppercase tracking-tight">{sj.refNo || 'N/A'}</td>
                                                                    <td className="px-6 py-3">
                                                                        <div className="flex flex-col gap-0.5">
                                                                            {(sj.produced || []).map((p, i) => (
                                                                                <span key={i} className="font-black text-slate-700">
                                                                                    {getProductName(p.productId)} ({formatWeight(p.quantity)} units)
                                                                                </span>
                                                                            ))}
                                                                        </div>
                                                                    </td>
                                                                    <td className="px-6 py-3">
                                                                        <div className="flex flex-col gap-0.5 opacity-80">
                                                                            {(sj.consumed || []).map((c, i) => (
                                                                                <span key={i} className="text-slate-500 font-medium">
                                                                                    {getProductName(c.productId)} ({formatWeight(c.quantity)} units)
                                                                                </span>
                                                                            ))}
                                                                        </div>
                                                                    </td>
                                                                    <td className="px-6 py-3 text-center" onClick={(e) => e.stopPropagation()}>
                                                                        {mfgBags.length > 0 ? (
                                                                            <button 
                                                                                onClick={() => setViewBagListVch(sj)}
                                                                                className="bg-blue-50 text-blue-700 px-3 py-1 rounded-full text-[9px] font-black border border-blue-100 hover:bg-blue-100 uppercase transition-colors"
                                                                            >
                                                                                {mfgBags.length} {packageLabel}
                                                                            </button>
                                                                        ) : (
                                                                            <span className="text-slate-400 text-[10px] font-bold">-</span>
                                                                        )}
                                                                    </td>
                                                                    <td className="px-6 py-3 text-right text-[12px] font-black text-slate-900">{formatWeight(producedWt)}</td>
                                                                </tr>
                                                                
                                                                {isExpanded && (
                                                                    <tr className="bg-slate-50/50">
                                                                        <td colSpan="6" className="px-8 py-4 border-l-4 border-blue-500">
                                                                            <div className="flex flex-col gap-3">
                                                                                <div className="text-[10px] font-black text-blue-600 uppercase tracking-widest">
                                                                                    Voucher {packageLabelSingular} Association Details
                                                                                </div>
                                                                                {mfgBags.length > 0 ? (
                                                                                    <div className="flex flex-wrap gap-2">
                                                                                        {mfgBags.map((bag, bIdx) => (
                                                                                            <div key={bIdx} className="bg-white border border-slate-200 rounded-xl px-3 py-2 flex items-center gap-2 shadow-sm">
                                                                                                <span className="bg-blue-100 text-blue-800 text-[8px] font-black px-1.5 py-0.5 rounded">
                                                                                                    #{bag.bagNo || 'N/A'}
                                                                                                </span>
                                                                                                <span className="text-[10px] font-bold text-slate-700">
                                                                                                    {getProductName(bag.productId)}
                                                                                                </span>
                                                                                                <span className="text-[10px] font-black text-[#1e3264]">
                                                                                                    {formatWeight(bag.qty)} KG
                                                                                                </span>
                                                                                            </div>
                                                                                        ))}
                                                                                    </div>
                                                                                ) : (
                                                                                    <div className="text-[10px] text-slate-400 font-bold uppercase italic">
                                                                                        No raw {packageLabel.toLowerCase()} individually serialized in this voucher.
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                        </td>
                                                                    </tr>
                                                                )}
                                                            </React.Fragment>
                                                        );
                                                    })}
                                                    {sortedJournals.length === 0 && (
                                                        <tr>
                                                            <td colSpan="6" className="px-6 py-20 text-center text-slate-400 font-bold uppercase tracking-widest italic">
                                                                No Manufacturing Journals Found for this period
                                                            </td>
                                                        </tr>
                                                    )}
                                                </tbody>
                                                <tfoot className="bg-slate-50 sticky bottom-0 border-t border-slate-200">
                                                     <tr>
                                                         <td colSpan="5" className="px-6 py-4 text-right text-[10px] font-black text-slate-500 uppercase tracking-widest">
                                                             Total Weight Manufactured ({totalVouchersCount} Vouchers):
                                                         </td>
                                                         <td className="px-6 py-4 text-right text-[16px] font-black text-[#1e3264]">{formatWeight(totalWeightProduced)}</td>
                                                     </tr>
                                                </tfoot>
                                            </table>
                                        </div>
                                    </div>
                                </div>
                            );
                        })() : viewingDetail === 'reusable_bags' ? (() => {
                            // DEACTIVATED TAB shows only reusable bags that were made and then closed/deactivated.
                            const filteredReusable = reusableBags.filter(rb => {
                                if (reusableSubTab === 'deactivated' && rb.status !== 'closed') return false;
                                const search = searchTerm.toLowerCase();
                                return (rb.bagNo || '').toLowerCase().includes(search);
                            }).sort((a, b) => (a.bagNo || '').localeCompare(b.bagNo || '', undefined, { numeric: true }));

                            return (
                                <div className="w-full h-full p-6 flex flex-col gap-4">
                                    {/* Header row with button */}
                                    <div className="flex items-center justify-between mb-2">
                                        <div>
                                            <h3 className="text-base font-black text-[#1e3264] uppercase tracking-tight flex items-center gap-2">
                                                <Recycle size={18} className="text-teal-500" />
                                                {REUSABLE_CONTAINER_LABEL} Registry
                                            </h3>
                                            <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mt-0.5">
                                                Dustbins approved for multiple reuses — select in manufacturing allocation
                                            </p>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <button
                                                onClick={handleFixSpoofedReusableBags}
                                                disabled={spoofFixLoading}
                                                className="flex items-center gap-2 px-4 py-2.5 bg-slate-700 hover:bg-slate-800 text-white text-[11px] font-black rounded-xl shadow-lg shadow-slate-700/20 active:scale-95 transition-all uppercase tracking-widest disabled:opacity-60"
                                                title="Detect dustbins wrongly shown in sellable inventory that belong to the reusable registry, mark them reusable and deactivate them"
                                            >
                                                <AlertCircle size={15} />
                                                {spoofFixLoading ? 'Fixing...' : 'Detect & Fix Spoofed Dustbins'}
                                            </button>
                                            <button
                                                onClick={() => setShowMakeReusableModal(true)}
                                                className="flex items-center gap-2 px-5 py-2.5 bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-black rounded-xl shadow-lg shadow-teal-600/20 active:scale-95 transition-all uppercase tracking-widest"
                                            >
                                                <Plus size={15} />
                                                Make Reusable Dustbins
                                            </button>
                                        </div>
                                    </div>

                                    {/* SUB-TABS: All / Deactivated */}
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <button
                                            onClick={() => setReusableSubTab('all')}
                                            className={`px-4 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${reusableSubTab === 'all' ? 'bg-teal-700 text-white shadow-lg shadow-teal-700/20' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}
                                        >
                                            All Reusable Dustbins ({reusableBags.length})
                                        </button>
                                        <button
                                            onClick={() => setReusableSubTab('deactivated')}
                                            className={`px-4 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${reusableSubTab === 'deactivated' ? 'bg-slate-700 text-white shadow-lg shadow-slate-700/20' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}
                                            title="Show reusable dustbins that were made and then deactivated"
                                        >
                                            Deactivated Reusable Dustbins ({reusableBags.filter(rb => rb.status === 'closed').length})
                                        </button>
                                    </div>

                                    {/* MANUAL FIX BY EXACT BAG NUMBER */}
                                    <div className="flex flex-wrap items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                                        <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Manual Fix:</span>
                                        <input
                                            type="text"
                                            value={manualBagNosInput}
                                            onChange={(e) => setManualBagNosInput(e.target.value)}
                                            onKeyDown={(e) => e.key === 'Enter' && handleManualFixBags()}
                                            placeholder="e.g. 1CAPS2026, 1FINES2026, 1LABELS2026, 1WASTE2026"
                                            className="flex-1 min-w-[220px] px-3 py-1.5 rounded-lg border border-slate-200 text-[11px] font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-400"
                                        />
                                        <button
                                            onClick={handleManualFixBags}
                                            disabled={spoofFixLoading}
                                            className="px-4 py-1.5 bg-slate-800 hover:bg-slate-900 text-white text-[10px] font-black uppercase tracking-widest rounded-lg transition-all disabled:opacity-60"
                                            title="Mark these exact dustbin numbers as reusable (removed from sellable) and deactivate their registry entries"
                                        >
                                            {spoofFixLoading ? 'Fixing...' : 'Fix Specified Dustbins'}
                                        </button>
                                    </div>

                                    {/* Table */}
                                    <div className="bg-white rounded-2xl shadow-md overflow-hidden flex-1">
                                        <div className="overflow-x-auto h-full">
                                            <table className="w-full text-left border-collapse">
                                                <thead>
                                                    <tr className="bg-teal-800 text-white">
                                                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest">#</th>
                                                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest">Dustbin Number</th>
                                                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest text-right">Weight (KG)</th>
                                                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest">Allowed to Reuse in {packageLabelSingular} Allocation?</th>
                                                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest">Status</th>
                                                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest">Start Date</th>
                                                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest">Last Date</th>
                                                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest text-center">Action</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100">
                                                    {filteredReusable.map((rb, idx) => (
                                                        <tr key={rb.id} className="hover:bg-slate-50/80 transition-colors">
                                                            <td className="px-6 py-3 text-[11px] font-bold text-slate-400">{idx + 1}</td>
                                                            <td className="px-6 py-3">
                                                                <button
                                                                    onClick={() => setSelectedReusableBag(rb)}
                                                                    className="bg-teal-50 text-teal-700 px-3 py-1 rounded-full text-[11px] font-black border border-teal-100 uppercase tracking-tighter hover:bg-teal-100 transition-colors cursor-pointer underline decoration-dotted underline-offset-2"
                                                                    title="Open reuse history"
                                                                >
                                                                    #{rb.bagNo}
                                                                </button>
                                                            </td>
                                                            <td className="px-6 py-3 text-right text-[11px] font-black text-slate-700">
                                                                {formatWeight(
                                                                    Number(rb.totalWeight || 0) ||
                                                                    (Array.isArray(rb.usageHistory)
                                                                        ? rb.usageHistory.reduce((s, h) => s + Number(h.qty || 0), 0)
                                                                        : 0)
                                                                )}
                                                            </td>
                                                            <td className="px-6 py-3 text-[11px] font-bold">
                                                                {reusableSubTab === 'deactivated' ? (
                                                                    <span className="text-teal-700 flex items-center gap-1"><Recycle size={13} /> Reused {rb.refillCount || (Array.isArray(rb.usageHistory) ? rb.usageHistory.reduce((s, h) => s + Number(h.fillCount || 1), 0) : 0)} time(s)</span>
                                                                ) : rb.status === 'active' ? (
                                                                    <span className="text-emerald-600 flex items-center gap-1"><Check size={13} /> YES — Active &amp; Refillable</span>
                                                                ) : (
                                                                    <span className="text-slate-400 flex items-center gap-1"><X size={13} /> NO — Closed</span>
                                                                )}
                                                            </td>
                                                            <td className="px-6 py-3">
                                                                <span className={`px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-tighter border ${rb.status === 'active' ? 'bg-emerald-50 text-emerald-700 border-emerald-100' : 'bg-slate-100 text-slate-500 border-slate-200'}`}>
                                                                    {rb.status === 'active' ? 'Active' : 'Closed'}
                                                                </span>
                                                            </td>
                                                            <td className="px-6 py-3 text-[11px] font-bold text-slate-500">{rb.startDate || '—'}</td>
                                                            <td className="px-6 py-3 text-[11px] font-bold text-slate-500">{rb.lastDate || '—'}</td>
                                                            <td className="px-6 py-3 text-center">
                                                                <button
                                                                    onClick={() => handleToggleReusableStatus(rb)}
                                                                    className={`px-4 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all active:scale-95 ${rb.status === 'active' ? 'bg-red-50 text-red-600 hover:bg-red-100 border border-red-100' : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-100'}`}
                                                                >
                                                                    {rb.status === 'active' ? 'Close' : 'Reactivate'}
                                                                </button>
                                                            </td>
                                                        </tr>
                                                    ))}
                                                    {filteredReusable.length === 0 && (
                                                        <tr>
                                                            <td colSpan="8" className="px-6 py-20 text-center text-slate-400 font-bold uppercase tracking-widest italic">
                                                                {reusableSubTab === 'deactivated' ? 'No deactivated reusable dustbins found.' : 'No reusable dustbins registered yet.'}
                                                                <br/>
                                                                <span className="text-[10px] opacity-60">{reusableSubTab === 'deactivated' ? 'Close an active reusable dustbin and it will appear here.' : 'Click "Make Reusable Dustbins" to add one.'}</span>
                                                            </td>
                                                        </tr>
                                                    )}
                                                </tbody>
                                                <tfoot className="bg-slate-50 sticky bottom-0 border-t-2 border-slate-200">
                                                    <tr>
                                                        <td colSpan="4" className="px-6 py-4 text-[10px] font-black text-slate-500 uppercase tracking-widest">
                                                            {reusableBags.filter(rb => rb.status === 'active').length} Active &nbsp;·&nbsp; {reusableBags.filter(rb => rb.status === 'closed').length} Closed &nbsp;·&nbsp; {reusableBags.length} Total
                                                        </td>
                                                        <td colSpan="4" className="px-6 py-4 text-right text-[10px] font-black text-teal-700 uppercase tracking-widest">
                                                            Total Reusable Weight: {formatWeight(reusableBags.reduce((s, rb) => {
                                                                const fallback = Array.isArray(rb.usageHistory)
                                                                    ? rb.usageHistory.reduce((t, h) => t + Number(h.qty || 0), 0)
                                                                    : 0;
                                                                return s + (Number(rb.totalWeight || 0) || fallback);
                                                            }, 0))} KG
                                                        </td>
                                                    </tr>
                                                </tfoot>
                                            </table>
                                        </div>
                                    </div>
                                </div>
                            );
                        })() : null}

                        {/* Reusable Bag History Popup */}
                        {selectedReusableBag && (
                            <div className="fixed inset-0 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-300" style={{ zIndex: zIndex + 20 }}>
                                <div className="bg-white w-full max-w-2xl rounded-3xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-300">
                                    <div className="bg-gradient-to-r from-teal-500 to-cyan-600 px-6 py-4 flex items-center justify-between text-white">
                                        <div>
                                            <div className="text-white font-black uppercase text-sm tracking-tight">
                                                Reusable Dustbin Details: #{selectedReusableBag.bagNo}
                                            </div>
                                            <div className="text-white/70 text-[10px] font-bold uppercase tracking-widest mt-0.5">
                                                Filled {selectedReusableBag.refillCount || (selectedReusableBag.usageHistory || []).reduce((s, h) => s + Number(h.fillCount || 1), 0)} time(s)
                                            </div>
                                        </div>
                                        <button onClick={() => setSelectedReusableBag(null)} className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-all">
                                            <X size={18} />
                                        </button>
                                    </div>
                                    <div className="max-h-[520px] overflow-y-auto">
                                        <table className="w-full text-left border-collapse">
                                            <thead className="bg-slate-50 sticky top-0">
                                                <tr className="text-[10px] font-black text-slate-500 uppercase tracking-widest border-b border-slate-100">
                                                    <th className="px-6 py-3">#</th>
                                                    <th className="px-6 py-3">Date</th>
                                                    <th className="px-6 py-3">Manufacturing Ref No.</th>
                                                    <th className="px-6 py-3">Item Name</th>
                                                    <th className="px-6 py-3 text-right">Qty</th>
                                                    <th className="px-6 py-3 text-center">Fills</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100">
                                                {((selectedReusableBag.usageHistory || [])
                                                    .slice()
                                                    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
                                                ).map((h, idx) => (
                                                    <tr key={`${selectedReusableBag.id}-h-${idx}`} className="hover:bg-slate-50/80 transition-colors">
                                                        <td className="px-6 py-3 text-[11px] font-bold text-slate-400">{idx + 1}</td>
                                                        <td className="px-6 py-3 text-[11px] font-bold text-slate-600">{h.date || '-'}</td>
                                                        <td className="px-6 py-3">
                                                            <span className="inline-flex items-center px-3 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-100 text-[10px] font-black uppercase tracking-wider">
                                                                {h.manufacturingRefNo || '-'}
                                                            </span>
                                                        </td>
                                                        <td className="px-6 py-3 text-[11px] font-bold text-slate-700">
                                                            {(() => {
                                                                if (Array.isArray(h.productNames) && h.productNames.length > 0) return h.productNames.join(', ');
                                                                if (Array.isArray(h.productIds) && h.productIds.length > 0) {
                                                                    return h.productIds.map(pid => getProductName(pid)).join(', ');
                                                                }
                                                                if (h.itemName) return h.itemName;
                                                                return '-';
                                                            })()}
                                                        </td>
                                                        <td className="px-6 py-3 text-right text-[11px] font-black text-slate-700">{formatWeight(h.qty || 0)}</td>
                                                        <td className="px-6 py-3 text-center text-[11px] font-black text-emerald-700">{h.fillCount || 1}</td>
                                                    </tr>
                                                ))}
                                                {(selectedReusableBag.usageHistory || []).length === 0 && (
                                                    <tr>
                                                        <td colSpan="6" className="px-6 py-20 text-center text-slate-400 font-bold uppercase tracking-widest italic">
                                                            No reuse history yet for this reusable dustbin.
                                                        </td>
                                                    </tr>
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                    <div className="bg-slate-50 px-6 py-4 border-t border-slate-100 flex justify-between items-center">
                                        <div className="text-[10px] font-black text-slate-500 uppercase tracking-widest">
                                            Last Ref: {selectedReusableBag.lastRefNo || '-'} · Last Date: {selectedReusableBag.lastDate || '-'}
                                        </div>
                                        <button onClick={() => setSelectedReusableBag(null)} className="px-6 py-2 bg-teal-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest shadow-lg shadow-teal-900/20 active:scale-95 transition-all">
                                            Close
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* BAG LIST SUB-MODAL */}
                        {viewBagListVch && (
                            <div className="fixed inset-0 z-[2000] flex items-center justify-center p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200">
                                <div className="bg-white w-full max-w-2xl rounded-3xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200">
                                    <div className="bg-[#1e3264] px-6 py-4 flex items-center justify-between">
                                        <div className="flex items-center gap-3">
                                            <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center text-white">
                                                <Box size={20} />
                                            </div>
                                            <div>
                                                <div className="text-white font-black uppercase text-sm tracking-tight">{packageLabelSingular} Breakdown</div>
                                                <div className="text-white/60 text-[10px] font-bold uppercase tracking-widest">Voucher: {viewBagListVch.refNo}</div>
                                            </div>
                                        </div>
                                        <button onClick={() => setViewBagListVch(null)} className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-all">
                                            <X size={18} />
                                        </button>
                                    </div>
                                    <div className="max-h-[500px] overflow-y-auto">
                                        <table className="w-full text-left border-collapse">
                                            <thead className="bg-slate-50 sticky top-0">
                                                <tr className="text-[10px] font-black text-slate-400 uppercase tracking-widest border-b border-slate-100">
                                                    <th className="px-6 py-3">{packageLabelSingular} Number</th>
                                                    <th className="px-6 py-3">Item / Product</th>
                                                    <th className="px-6 py-3 text-right">Weight (kg)</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100">
                                                {getBagsForVoucher(viewBagListVch).map((bag, idx) => (
                                                        <tr key={idx} className="hover:bg-slate-50 transition-colors">
                                                            <td className="px-6 py-3">
                                                                <span className="bg-blue-50 text-blue-700 px-3 py-1 rounded-lg text-[11px] font-black border border-blue-100">
                                                                    #{bag.bagNo}
                                                                </span>
                                                            </td>
                                                            <td className="px-6 py-3 text-[11px] font-bold text-slate-700">
                                                                {getProductName(bag.productId)}
                                                            </td>
                                                            <td className="px-6 py-3 text-right font-mono font-black text-[#1e3264]">
                                                                {formatWeight(bag.qty)}
                                                            </td>
                                                        </tr>
                                                    ))}
                                            </tbody>
                                        </table>
                                    </div>
                                    <div className="bg-slate-50 px-6 py-4 border-t border-slate-100 flex justify-between items-center">
                                        <div className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
                                            Total {packageLabel}: {getBagsForVoucher(viewBagListVch).length}
                                        </div>

                                        <button onClick={() => setViewBagListVch(null)} className="px-6 py-2 bg-[#1e3264] text-white rounded-xl text-[10px] font-black uppercase tracking-widest shadow-lg shadow-blue-900/20 active:scale-95 transition-all">
                                            Close Breakdown
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}

                    </div>
                </div>
            </div>

            {/* ===================== MAKE REUSABLE BAG MODAL ===================== */}
            {showMakeReusableModal && (
                <div className="fixed inset-0 z-[9999] flex items-center justify-center" style={{ backgroundColor: 'rgba(0,0,0,0.6)' }}>
                    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 flex flex-col gap-4">
                        <div className="flex items-center justify-between">
                            <h3 className="text-base font-black text-[#1e3264] uppercase tracking-tight flex items-center gap-2">
                                <Recycle size={18} className="text-teal-500" />
                                Issue New Reusable Dustbin
                            </h3>
                            <button onClick={() => setShowMakeReusableModal(false)} className="text-slate-400 hover:text-red-500 transition-colors">
                                <X size={20} />
                            </button>
                        </div>
                        <div>
                            <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-1">Dustbin Number</label>
                            <input
                                type="text"
                                value={newReusableBagNo}
                                onChange={e => setNewReusableBagNo(e.target.value)}
                                onKeyDown={e => e.key === 'Enter' && handleSaveReusableBag()}
                                placeholder="e.g. R-001 or A500"
                                autoFocus
                                className="w-full border-2 border-slate-200 rounded-xl px-4 py-3 text-sm font-bold text-[#1e3264] focus:outline-none focus:border-teal-400 uppercase"
                            />
                        </div>
                        <div className="flex gap-3 justify-end">
                            <button onClick={() => setShowMakeReusableModal(false)} className="px-4 py-2 text-slate-500 font-bold text-sm rounded-xl hover:bg-slate-100">Cancel</button>
                            <button
                                onClick={handleSaveReusableBag}
                                disabled={savingReusable || !newReusableBagNo.trim()}
                                className="px-6 py-2 bg-teal-600 text-white font-black text-sm rounded-xl hover:bg-teal-700 disabled:opacity-50 flex items-center gap-2"
                            >
                                {savingReusable ? 'Saving...' : <><Plus size={14} /> Save</> }
                            </button>
                        </div>
                    </div>
                </div>
            )}
            {/* Change the finished-package name (Bags -> Pipes / Rolls / ...) */}
            {showRenameDialog && (
                <div className="fixed inset-0 flex items-center justify-center bg-slate-900/60 backdrop-blur-md animate-in fade-in duration-200" style={{ zIndex: 999999 }}>
                    <div className="bg-white rounded-2xl shadow-2xl p-6 max-w-md w-full mx-4 border border-slate-200 animate-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center gap-3 mb-4">
                            <div className="w-10 h-10 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                                <Package size={20} />
                            </div>
                            <div>
                                <div className="text-sm font-black text-[#1e3264] uppercase tracking-wide">Finished Package Name</div>
                                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                                    Current: {packageLabel}
                                </div>
                            </div>
                        </div>

                        {renameStage === 'confirm' ? (
                            <>
                                <p className="text-[12px] text-slate-600 font-semibold leading-relaxed mb-5">
                                    Your finished packages are currently called <b className="text-[#1e3264]">"{packageLabel}"</b>.
                                    Do you want to edit this name <b>everywhere in the app</b> — manufacturing voucher, sales voucher,
                                    packaging reports, stock inventory report, reconciliation section and every other place?
                                </p>
                                <p className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 font-bold mb-5">
                                    This name is saved for <b>this company only</b> ({companyProfile?.name || 'current company'}). Other companies keep their own wording.
                                </p>
                                <div className="flex gap-2 justify-end">
                                    <button
                                        type="button"
                                        onClick={() => setShowRenameDialog(false)}
                                        className="px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-600"
                                    >
                                        No
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => { setRenamePassword(''); setRenamePasswordError(''); setRenameStage('password'); }}
                                        className="px-4 py-2 rounded-lg bg-[#1e3264] hover:bg-[#2b5797] text-[11px] font-black uppercase tracking-wider text-white"
                                    >
                                        Yes, edit name
                                    </button>
                                </div>
                            </>
                        ) : renameStage === 'password' ? (
                            <>
                                <p className="text-[12px] text-slate-600 font-semibold leading-relaxed mb-3">
                                    Enter the administrator password to unlock the finished package name.
                                </p>
                                <label className="block text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">Password</label>
                                <input
                                    type="password"
                                    autoFocus
                                    value={renamePassword}
                                    onChange={(e) => { setRenamePassword(e.target.value); setRenamePasswordError(''); }}
                                    onKeyDown={(e) => {
                                        if (e.key !== 'Enter') return;
                                        if (String(renamePassword) !== PACKAGE_NAME_PASSWORD) {
                                            setRenamePasswordError('Incorrect password.');
                                            return;
                                        }
                                        setRenameValue(packageLabel);
                                        setRenameStage('edit');
                                    }}
                                    placeholder="Enter password"
                                    className={`w-full px-3 py-2.5 border rounded-xl text-sm font-black text-[#1e3264] outline-none mb-1 ${renamePasswordError ? 'border-red-400 bg-red-50' : 'border-slate-300 focus:border-[#1e3264]'}`}
                                />
                                {renamePasswordError && (
                                    <div className="text-[10px] font-black text-red-600 mb-2">{renamePasswordError}</div>
                                )}
                                <p className="text-[10px] text-slate-400 font-semibold mb-5">
                                    The name field stays locked until the correct password is entered.
                                </p>
                                <div className="flex gap-2 justify-end">
                                    <button
                                        type="button"
                                        onClick={() => { setRenameStage('confirm'); setRenamePassword(''); setRenamePasswordError(''); }}
                                        className="px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-600"
                                    >
                                        Back
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (String(renamePassword) !== PACKAGE_NAME_PASSWORD) {
                                                setRenamePasswordError('Incorrect password.');
                                                return;
                                            }
                                            setRenameValue(packageLabel);
                                            setRenameStage('edit');
                                        }}
                                        className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-[11px] font-black uppercase tracking-wider text-white"
                                    >
                                        Unlock
                                    </button>
                                </div>
                            </>
                        ) : (
                            <>
                                <label className="block text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">New name</label>
                                <input
                                    type="text"
                                    autoFocus
                                    value={renameValue}
                                    onChange={(e) => setRenameValue(e.target.value)}
                                    onKeyDown={(e) => { if (e.key === 'Enter') handleSavePackageLabel(); }}
                                    placeholder="e.g. Pipes"
                                    maxLength={20}
                                    className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm font-black text-[#1e3264] outline-none focus:border-[#1e3264] mb-2"
                                />
                                <p className="text-[10px] text-slate-400 font-semibold mb-5">
                                    This word replaces “Bags” in vouchers, registers and reports. Leave it as “{packageLabel}” to cancel.
                                </p>
                                <div className="flex gap-2 justify-end">
                                    <button
                                        type="button"
                                        onClick={() => setRenameStage('confirm')}
                                        className="px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-600"
                                    >
                                        Back
                                    </button>
                                    <button
                                        type="button"
                                        disabled={renameSaving || !String(renameValue).trim()}
                                        onClick={handleSavePackageLabel}
                                        className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-[11px] font-black uppercase tracking-wider text-white"
                                    >
                                        {renameSaving ? 'Saving…' : 'Save'}
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}
            {/* Custom Prompt Modal for Orphan Bag Deletion inside Deep Analysis */}
            {deleteBagPrompt && (
                <div className="fixed inset-0 flex items-center justify-center bg-slate-900/60 backdrop-blur-md animate-in fade-in duration-200" style={{ zIndex: 999999 }}>
                    <div className="bg-white rounded-2xl shadow-2xl p-6 max-w-sm w-full mx-4 border border-slate-200 animate-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center gap-3 mb-4 text-red-600">
                            <div className="w-10 h-10 rounded-full bg-red-50 flex items-center justify-center shrink-0">
                                <Trash2 size={20} />
                            </div>
                            <h3 className="font-black text-[14px] uppercase tracking-tight">Delete Orphan {packageLabelSingular}</h3>
                        </div>
                        <p className="text-[12px] font-bold text-slate-500 mb-2">
                            {packageLabelSingular} No: <span className="text-slate-800">{deleteBagPrompt.bagNo}</span>
                        </p>
                        <p className="text-[11px] font-medium text-slate-500 mb-6 leading-relaxed">
                            This action cannot be undone. Enter password to confirm removal.
                        </p>
                        {/* Fake inputs to stop Chrome from autofilling the search bar with email */}
                        <input type="text" name="fakeusernameremembered" style={{ display: 'none' }} aria-hidden="true" autoComplete="username" />
                        <input type="password" name="fakepasswordremembered" style={{ display: 'none' }} aria-hidden="true" autoComplete="current-password" />
                        
                        <input
                            type="password"
                            placeholder="Enter password..."
                            className="w-full px-4 py-2 border-2 border-slate-200 rounded-xl mb-6 text-[14px] font-bold outline-none focus:border-red-400 focus:ring-4 focus:ring-red-100 transition-all"
                            value={deletePassword}
                            onChange={(e) => setDeletePassword(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && confirmDeleteOrphanBag()}
                            autoFocus
                        />
                        <div className="flex items-center gap-3 justify-end">
                            <button
                                onClick={(e) => { e.stopPropagation(); setDeleteBagPrompt(null); setDeletePassword(''); }}
                                className="px-5 py-2 rounded-xl text-[11px] font-black uppercase text-slate-500 hover:bg-slate-100 transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={(e) => { e.stopPropagation(); confirmDeleteOrphanBag(); }}
                                className="px-5 py-2 rounded-xl text-[11px] font-black uppercase bg-red-500 text-white hover:bg-red-600 shadow-lg shadow-red-200 transition-all active:scale-95"
                            >
                                Confirm Delete
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* FORCE RELEASE BAG MODAL */}
            {forceReleaseBagPrompt && createPortal(
                <div className="fixed inset-0 flex items-center justify-center bg-slate-900/60 backdrop-blur-md animate-in fade-in duration-200" style={{ zIndex: 999999 }}>
                    <div className="bg-white rounded-2xl shadow-2xl p-6 max-w-sm w-full mx-4 border border-amber-200 animate-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center gap-3 mb-4 text-amber-700">
                            <div className="w-10 h-10 rounded-full bg-amber-50 flex items-center justify-center shrink-0 border border-amber-200">
                                <RefreshCw size={20} />
                            </div>
                            <h3 className="font-black text-[14px] uppercase tracking-tight">Force Release {packageLabelSingular}</h3>
                        </div>
                        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-4">
                            <p className="text-[13px] font-black text-amber-800 mb-1">{packageLabelSingular} #{forceReleaseBagPrompt.bagNo}</p>
                            <p className="text-[11px] font-medium text-amber-700 leading-relaxed">
                                This {String(packageLabelSingular).toLowerCase()} is marked SOLD in database but missing from the voucher. Releasing it will reset its status to <strong>IN STOCK</strong> so you can select it again.
                            </p>
                            {forceReleaseBagPrompt.salesRefNo && (
                                <p className="text-[10px] text-amber-600 mt-2 font-mono">Linked to: <strong>{forceReleaseBagPrompt.salesRefNo}</strong></p>
                            )}
                        </div>
                        <input type="text" style={{ display: 'none' }} autoComplete="username" />
                        <input
                            type="password"
                            placeholder="Enter password..."
                            className="w-full px-4 py-2 border-2 border-amber-200 rounded-xl mb-4 text-[14px] font-bold outline-none focus:border-amber-400 focus:ring-4 focus:ring-amber-100 transition-all"
                            value={forceReleasePassword}
                            onChange={(e) => setForceReleasePassword(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && confirmForceReleaseBag()}
                            autoFocus
                        />
                        <div className="flex items-center gap-3 justify-end">
                            <button
                                onClick={(e) => { e.stopPropagation(); setForceReleaseBagPrompt(null); setForceReleasePassword(''); }}
                                className="px-5 py-2 rounded-xl text-[11px] font-black uppercase text-slate-500 hover:bg-slate-100 transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={(e) => { e.stopPropagation(); confirmForceReleaseBag(); }}
                                disabled={forceReleaseLoading || !forceReleasePassword}
                                className="px-5 py-2 rounded-xl text-[11px] font-black uppercase bg-amber-500 text-white hover:bg-amber-600 shadow-lg shadow-amber-200 transition-all active:scale-95 disabled:opacity-50 flex items-center gap-2"
                            >
                                {forceReleaseLoading ? <><RefreshCw size={12} className="animate-spin" /> Releasing...</> : 'Release to Stock'}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* ===================== MANUFACTURING VOUCHERS SUMMARY REPORT MODAL ===================== */}

            {showManufSummary && (() => {
                const { consumedList, producedList, totalVouchers } = getManufSummaryData();
                const totalConsumedPcs = consumedList.reduce((sum, i) => sum + i.pcs, 0);
                const totalConsumedQty = consumedList.reduce((sum, i) => sum + i.quantity, 0);

                const totalProducedPcs = producedList.reduce((sum, i) => sum + i.pcs, 0);
                const totalProducedQty = producedList.reduce((sum, i) => sum + i.quantity, 0);

                return (
                    <div 
                        className="fixed inset-0 flex items-center justify-center p-0 bg-[#f8fafc] animate-in fade-in duration-300"
                        style={{ zIndex: zIndex + 150 }}
                        onClick={() => setShowManufSummary(false)}
                    >
                        <div 
                            className="bg-[#f8fafc] w-full h-full flex flex-col overflow-hidden animate-in fade-in duration-300"
                            onClick={(e) => e.stopPropagation()}
                        >
                            {/* Modal Header */}
                            <div className="bg-white px-8 py-5 border-b border-slate-200 flex items-center justify-between">
                                <div className="flex items-center gap-4">
                                    <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center shadow-inner">
                                        <FileSpreadsheet size={24} />
                                    </div>
                                    <div>
                                        <h2 className="text-xl font-black text-[#1e3264] uppercase tracking-tight">
                                            Manufacturing Vouchers Summary Report
                                        </h2>
                                        <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mt-0.5">
                                            Period: {normalizeDate(dateRange.from)} to {normalizeDate(dateRange.to)} &middot; {totalVouchers} Vouchers
                                        </p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-3">
                                    {/* Date Range Selector */}
                                    <div className="flex items-center gap-3 bg-slate-50 p-2 rounded-2xl border border-slate-200">
                                        <div className="flex flex-col px-3 border-r border-slate-200">
                                            <span className="text-[8px] font-black text-slate-400 uppercase tracking-widest">Period From</span>
                                            <input 
                                                type="date" 
                                                value={dateRange.from} 
                                                onChange={e => setDateRange(prev => ({ ...prev, from: e.target.value }))}
                                                className="bg-transparent text-[11px] font-black text-[#1e3264] outline-none"
                                            />
                                        </div>
                                        <div className="flex flex-col px-3">
                                            <span className="text-[8px] font-black text-slate-400 uppercase tracking-widest">Period To</span>
                                            <input 
                                                type="date" 
                                                value={dateRange.to} 
                                                onChange={e => setDateRange(prev => ({ ...prev, to: e.target.value }))}
                                                className="bg-transparent text-[11px] font-black text-[#1e3264] outline-none"
                                            />
                                        </div>
                                    </div>
                                    <button
                                        onClick={async () => {
                                            const { jsPDF } = await import("jspdf");
                                            const { default: autoTable } = await import("jspdf-autotable");
                                            const doc = new jsPDF('l', 'mm', 'a4'); // Landscape
                                            
                                            // Add header title
                                            doc.setFontSize(16);
                                            doc.setTextColor(30, 50, 100); // #1e3264
                                            doc.text("MANUFACTURING VOUCHERS SUMMARY REPORT", 14, 15);

                                            doc.setFontSize(9);
                                            doc.setTextColor(100);
                                            doc.text(`Period: ${normalizeDate(dateRange.from)} to ${normalizeDate(dateRange.to)} | ${totalVouchers} Vouchers`, 14, 21);

                                            // Table 1: Consumed (left side)
                                            autoTable(doc, {
                                                startY: 25,
                                                margin: { left: 14 },
                                                tableWidth: 125,
                                                head: [['Consumed Material Name', 'Pcs', 'Quantity']],
                                                body: [
                                                    ...consumedList.map(item => [
                                                        item.name,
                                                        item.pcs > 0 ? item.pcs.toLocaleString() : '-',
                                                        formatWeight(item.quantity)
                                                    ]),
                                                    ['Total:', totalConsumedPcs > 0 ? totalConsumedPcs.toLocaleString() : '-', formatWeight(totalConsumedQty)]
                                                ],
                                                theme: 'striped',
                                                headStyles: { fillColor: [239, 68, 68] }, // Red header for consumed
                                                styles: { fontSize: 8 },
                                                columnStyles: {
                                                    1: { halign: 'right' },
                                                    2: { halign: 'right' }
                                                }
                                            });

                                            // Table 2: Produced (right side)
                                            autoTable(doc, {
                                                startY: 25,
                                                margin: { left: 148 },
                                                tableWidth: 135,
                                                head: [['Produced Product Name', 'Pcs', 'Quantity', 'Percentage (%)']],
                                                body: [
                                                    ...producedList.map(item => [
                                                        item.name,
                                                        item.pcs > 0 ? item.pcs.toLocaleString() : '-',
                                                        formatWeight(item.quantity),
                                                        `${(totalConsumedQty > 0 ? (item.quantity / totalConsumedQty) * 100 : 0).toFixed(2)} %`
                                                    ]),
                                                    [
                                                        'Total:',
                                                        totalProducedPcs > 0 ? totalProducedPcs.toLocaleString() : '-',
                                                        formatWeight(totalProducedQty),
                                                        `${(totalConsumedQty > 0 ? (totalProducedQty / totalConsumedQty) * 100 : 0).toFixed(2)} %`
                                                    ]
                                                ],
                                                theme: 'striped',
                                                headStyles: { fillColor: [16, 185, 129] }, // Green header for produced
                                                styles: { fontSize: 8 },
                                                columnStyles: {
                                                    1: { halign: 'right' },
                                                    2: { halign: 'right' },
                                                    3: { halign: 'right' }
                                                }
                                            });

                                            doc.save(`manufacturing_summary_${dateRange.from}_to_${dateRange.to}.pdf`);
                                        }}
                                        className="flex items-center gap-2 bg-red-50 hover:bg-red-100 text-red-700 text-[10px] font-black px-4 py-2.5 rounded-xl transition-all border border-red-200 cursor-pointer uppercase tracking-widest"
                                    >
                                        <FileText size={14} />
                                        Download PDF
                                    </button>
                                    <button
                                        onClick={async () => {
                                            const XLSX = await import("xlsx");
                                            const rows = [];
                                            rows.push(["MANUFACTURING VOUCHERS SUMMARY REPORT"]);
                                            rows.push([`Period: ${normalizeDate(dateRange.from)} to ${normalizeDate(dateRange.to)}`]);
                                            rows.push([]); // blank line

                                            // Table headers
                                            rows.push([
                                                "Consumed Material Name", "Consumed Pcs", "Consumed Quantity",
                                                "",
                                                "Produced Product Name", "Produced Pcs", "Produced Quantity", "Percentage (%)"
                                            ]);

                                            // Find max length between consumed and produced lists
                                            const maxLen = Math.max(consumedList.length, producedList.length);

                                            for (let i = 0; i < maxLen; i++) {
                                                const cItem = consumedList[i];
                                                const pItem = producedList[i];
                                                
                                                const row = [
                                                    cItem ? cItem.name : "",
                                                    cItem ? (cItem.pcs > 0 ? cItem.pcs : "") : "",
                                                    cItem ? cItem.quantity : "",
                                                    "", // gap
                                                    pItem ? pItem.name : "",
                                                    pItem ? (pItem.pcs > 0 ? pItem.pcs : "") : "",
                                                    pItem ? pItem.quantity : "",
                                                    pItem ? `${(totalConsumedQty > 0 ? (pItem.quantity / totalConsumedQty) * 100 : 0).toFixed(2)}%` : ""
                                                ];
                                                rows.push(row);
                                            }

                                            // Add Total rows
                                            rows.push([
                                                "Total Consumed:",
                                                totalConsumedPcs > 0 ? totalConsumedPcs : 0,
                                                totalConsumedQty,
                                                "", // gap
                                                "Total Produced:",
                                                totalProducedPcs > 0 ? totalProducedPcs : 0,
                                                totalProducedQty,
                                                `${(totalConsumedQty > 0 ? (totalProducedQty / totalConsumedQty) * 100 : 0).toFixed(2)}%`
                                            ]);

                                            const ws = XLSX.utils.aoa_to_sheet(rows);
                                            const wb = XLSX.utils.book_new();
                                            XLSX.utils.book_append_sheet(wb, ws, "Summary Report");
                                            XLSX.writeFile(wb, `manufacturing_summary_${dateRange.from}_to_${dateRange.to}.xlsx`);
                                        }}
                                        className="flex items-center gap-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[10px] font-black px-4 py-2.5 rounded-xl transition-all border border-emerald-200 cursor-pointer uppercase tracking-widest"
                                    >
                                        <FileSpreadsheet size={14} />
                                        Download XLSX
                                    </button>
                                    <button 
                                        onClick={() => setShowManufSummary(false)}
                                        className="w-10 h-10 rounded-full hover:bg-red-50 hover:text-red-500 text-slate-400 flex items-center justify-center transition-all active:scale-90"
                                    >
                                        <X size={24} />
                                    </button>
                                </div>
                            </div>

                            {/* Modal Content - Two Columns Side-by-side (fit to page) */}
                            <div className="flex-1 flex gap-6 p-6 overflow-hidden min-h-0">
                                {/* Left Column: Consumed Items */}
                                <div className="flex-1 bg-white rounded-3xl border border-slate-200/60 shadow-sm flex flex-col overflow-hidden">
                                    <div className="bg-slate-50 px-6 py-4 border-b border-slate-200/60 flex items-center justify-between">
                                        <h3 className="text-xs font-black text-slate-600 uppercase tracking-widest flex items-center gap-2">
                                            <span className="w-2.5 h-2.5 rounded-full bg-red-500"></span>
                                            Total Consumed Materials (Used Items)
                                        </h3>
                                        <span className="bg-red-50 text-red-700 text-[9px] font-black px-2.5 py-0.5 rounded-full border border-red-100">
                                            {consumedList.length} Items
                                        </span>
                                    </div>
                                    <div className="flex-1 overflow-y-auto">
                                        <table className="w-full text-left border-collapse">
                                            <thead className="bg-slate-50/50 sticky top-0 border-b border-slate-100">
                                                <tr className="text-[9px] font-black text-slate-400 uppercase tracking-widest select-none">
                                                    <th className="px-6 py-3">Material Name</th>
                                                    <th className="px-6 py-3 text-right">Pcs</th>
                                                    <th className="px-6 py-3 text-right">Quantity</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100 text-xs">
                                                {consumedList.map((item, idx) => (
                                                    <tr key={idx} className="hover:bg-slate-50/50 transition-colors">
                                                        <td className="px-6 py-3.5 font-bold text-slate-700">{item.name}</td>
                                                        <td className="px-6 py-3.5 text-right font-semibold text-slate-600">{item.pcs > 0 ? item.pcs.toLocaleString() : '-'}</td>
                                                        <td className="px-6 py-3.5 text-right font-black text-slate-800">{formatWeight(item.quantity)}</td>
                                                    </tr>
                                                ))}
                                                {consumedList.length === 0 && (
                                                    <tr>
                                                        <td colSpan="3" className="px-6 py-10 text-center text-slate-400 font-bold uppercase tracking-widest italic">
                                                            No consumed items in selected period
                                                        </td>
                                                    </tr>
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                    <div className="bg-slate-50/80 px-6 py-4 border-t border-slate-200/60 grid grid-cols-3 items-center">
                                        <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Total:</span>
                                        <span className="text-right text-xs font-black text-slate-700">{totalConsumedPcs > 0 ? totalConsumedPcs.toLocaleString() : '-'}</span>
                                        <span className="text-right text-sm font-black text-slate-800">{formatWeight(totalConsumedQty)}</span>
                                    </div>
                                </div>

                                {/* Right Column: Produced Items */}
                                <div className="flex-1 bg-white rounded-3xl border border-slate-200/60 shadow-sm flex flex-col overflow-hidden">
                                    <div className="bg-slate-50 px-6 py-4 border-b border-slate-200/60 flex items-center justify-between">
                                        <h3 className="text-xs font-black text-slate-600 uppercase tracking-widest flex items-center gap-2">
                                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500"></span>
                                            Total Produced Products
                                        </h3>
                                        <span className="bg-emerald-50 text-emerald-700 text-[9px] font-black px-2.5 py-0.5 rounded-full border border-emerald-100">
                                            {producedList.length} Items
                                        </span>
                                    </div>
                                    <div className="flex-1 overflow-y-auto">
                                        <table className="w-full text-left border-collapse">
                                            <thead className="bg-slate-50/50 sticky top-0 border-b border-slate-100">
                                                <tr className="text-[9px] font-black text-slate-400 uppercase tracking-widest select-none">
                                                    <th className="px-6 py-3">Product Name</th>
                                                    <th className="px-6 py-3 text-right">Pcs</th>
                                                    <th className="px-6 py-3 text-right">Quantity</th>
                                                    <th className="px-6 py-3 text-right">Percentage (%)</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100 text-xs">
                                                {producedList.map((item, idx) => {
                                                    const pct = totalConsumedQty > 0 ? (item.quantity / totalConsumedQty) * 100 : 0;
                                                    return (
                                                        <tr key={idx} className="hover:bg-slate-50/50 transition-colors">
                                                            <td className="px-6 py-3.5 font-bold text-slate-700">{item.name}</td>
                                                            <td className="px-6 py-3.5 text-right font-semibold text-slate-600">{item.pcs > 0 ? item.pcs.toLocaleString() : '-'}</td>
                                                            <td className="px-6 py-3.5 text-right font-black text-slate-800">{formatWeight(item.quantity)}</td>
                                                            <td className="px-6 py-3.5 text-right font-black text-blue-700">{pct.toFixed(2)} %</td>
                                                        </tr>
                                                    );
                                                })}
                                                {producedList.length === 0 && (
                                                    <tr>
                                                        <td colSpan="4" className="px-6 py-10 text-center text-slate-400 font-bold uppercase tracking-widest italic">
                                                            No produced items in selected period
                                                        </td>
                                                    </tr>
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                    <div className="bg-slate-50/80 px-6 py-4 border-t border-slate-200/60 grid grid-cols-4 items-center">
                                        <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Total:</span>
                                        <span className="text-right text-xs font-black text-slate-700">{totalProducedPcs > 0 ? totalProducedPcs.toLocaleString() : '-'}</span>
                                        <span className="text-right text-sm font-black text-slate-800">{formatWeight(totalProducedQty)}</span>
                                        <span className="text-right text-sm font-black text-blue-700">
                                            {totalConsumedQty > 0 ? ((totalProducedQty / totalConsumedQty) * 100).toFixed(2) : '0.00'} %
                                        </span>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                );
            })()}
            </>
        );
    }

    const tabs = [
        { id: 'jumbo_bags', label: `${getPackageLabelPlural()} Allocated Inventory`, icon: <Box size={16} />, status: 'Coming Soon' },
        { id: 'other_reports', label: 'Other Packaging Reports', icon: <Archive size={16} />, status: 'Coming Soon' },
        { id: 'stock_summary', label: 'Packaging Stock Summary', icon: <Layers size={16} />, status: 'Coming Soon' },
        { id: 'consumption', label: 'Consumption Analysis', icon: <TrendingUp size={16} />, status: 'Coming Soon' }
    ];

    return (
        <div 
            className="fixed inset-0 flex items-center justify-center p-4 md:p-8 animate-in fade-in duration-300"
            style={{ zIndex, backgroundColor: 'rgba(15, 23, 42, 0.85)', backdropFilter: 'blur(8px)' }}
        >
            <div className="bg-[#f8fafc] w-full max-w-6xl h-full max-h-[850px] rounded-[2rem] shadow-2xl flex flex-col overflow-hidden border border-white/20 animate-in zoom-in-95 duration-300">
                
                {/* Header Section */}
                <div className="bg-white px-8 py-6 border-b border-slate-200 flex items-center justify-between">
                    <div className="flex items-center gap-5">
                        <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#1e3264] to-[#2b5797] flex items-center justify-center text-white shadow-xl shadow-blue-900/20">
                            <Package size={28} />
                        </div>
                        <div>
                            <h2 className="text-2xl font-black text-[#1e3264] uppercase tracking-tighter leading-tight italic">
                                Finished Packages Report
                            </h2>
                            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-[0.3em] mt-1">
                                Advanced Packaging & Inventory Intelligence
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center gap-4">
                        <div className="hidden md:flex items-center gap-3 bg-slate-50 px-4 py-2 rounded-xl border border-slate-200">
                            <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div>
                            <span className="text-[10px] font-black text-slate-500 uppercase">Live Intelligence Engine</span>
                        </div>
                        <button 
                            onClick={onClose}
                            className="w-10 h-10 rounded-full hover:bg-red-50 hover:text-red-500 text-slate-400 flex items-center justify-center transition-all active:scale-90"
                        >
                            <X size={24} />
                        </button>
                    </div>
                </div>

                {/* Tab Navigation */}
                <div className="px-8 bg-white border-b border-slate-200 overflow-x-auto custom-scrollbar">
                    <div className="flex items-center gap-2">
                        {tabs.map((tab) => (
                            <button
                                key={tab.id}
                                onClick={() => setActiveTab(tab.id)}
                                className={`
                                    flex items-center gap-3 px-6 py-5 text-[11px] font-black uppercase tracking-widest transition-all relative whitespace-nowrap
                                    ${activeTab === tab.id ? 'text-[#1e3264]' : 'text-slate-400 hover:text-slate-600'}
                                `}
                            >
                                {tab.icon}
                                {tab.label}
                                {activeTab === tab.id && (
                                    <div className="absolute bottom-0 left-0 right-0 h-1 bg-[#1e3264] rounded-t-full shadow-[0_-4px_10px_rgba(30,50,100,0.3)]"></div>
                                )}
                            </button>
                        ))}
                    </div>
                </div>

                {/* Main Content Area */}
                <div className="flex-1 overflow-y-auto p-10 bg-slate-50/50">
                    <div className="h-full flex flex-col items-center justify-center text-center max-w-2xl mx-auto">
                        <div className="w-24 h-24 rounded-full bg-blue-100 flex items-center justify-center text-blue-600 mb-8 animate-bounce">
                            <Clock size={48} />
                        </div>
                        <h3 className="text-3xl font-black text-[#1e3264] mb-4">Module Under Development</h3>
                        <p className="text-slate-500 font-medium leading-relaxed mb-10">
                            We are currently building this high-performance intelligence engine. This section will feature advanced 
                            real-time tracking, lot-wise allocation, and predictive consumption analytics for your packaging materials.
                        </p>
                        
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 w-full">
                            <button 
                                onClick={() => setIsDeepAnalysing(true)}
                                className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col items-center text-center hover:shadow-xl hover:border-blue-500/50 transition-all group"
                            >
                                <div className="p-3 bg-emerald-50 rounded-xl text-emerald-600 mb-4 group-hover:scale-110 transition-transform">
                                    <FileSearch size={24} />
                                </div>
                                <div className="text-[12px] font-black text-[#1e3264] uppercase mb-2">Deep Tracking Analysis</div>
                                <p className="text-[10px] text-slate-400 font-bold uppercase leading-relaxed">
                                    Trace every {String(packageLabelSingular).toLowerCase()} from procurement to final shipping with surgical precision.
                                </p>
                            </button>
                            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col items-center text-center">
                                <div className="p-3 bg-amber-50 rounded-xl text-amber-600 mb-4">
                                    <BarChart3 size={24} />
                                </div>
                                <div className="text-[12px] font-black text-[#1e3264] uppercase mb-2">Pro Analytics</div>
                                <p className="text-[10px] text-slate-400 font-bold uppercase leading-relaxed">
                                    Visual dashboards for waste reduction and cost optimization.
                                </p>
                            </div>
                        </div>

                        <div className="mt-12 flex items-center gap-3 px-6 py-3 bg-[#1e3264] text-white rounded-full text-[10px] font-black uppercase tracking-widest shadow-xl shadow-blue-900/30">
                            <AlertCircle size={14} className="text-blue-300" />
                            Expected Release: Version {APP_VERSION}
                        </div>
                    </div>
                </div>

                {/* Footer Toolbar */}
                <div className="bg-white px-8 py-5 border-t border-slate-200 flex items-center justify-between text-slate-400">
                    <div className="text-[10px] font-black uppercase tracking-widest flex items-center gap-3">
                        <Info size={14} />
                        Accpro Intelligence Framework V{APP_VERSION}
                    </div>
                    <div className="flex gap-3">
                        <button disabled className="px-6 py-2.5 rounded-xl border border-slate-200 text-[10px] font-black uppercase tracking-widest opacity-50 cursor-not-allowed">
                            <Printer size={14} className="inline mr-2" /> Print Preview
                        </button>
                        <button disabled className="px-6 py-2.5 rounded-xl bg-slate-900 text-white text-[10px] font-black uppercase tracking-widest opacity-50 cursor-not-allowed shadow-lg">
                            <Download size={14} className="inline mr-2" /> Export Dataset
                        </button>
                    </div>
                </div>
                    {/* Custom Prompt Modal for Orphan Bag Deletion */}
                    {deleteBagPrompt && (
                        <div className="fixed inset-0 flex items-center justify-center bg-slate-900/60 backdrop-blur-md animate-in fade-in duration-200" style={{ zIndex: 999999 }}>
                            <div className="bg-white rounded-2xl shadow-2xl p-6 max-w-sm w-full mx-4 border border-slate-200 animate-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
                                <div className="flex items-center gap-3 mb-4 text-red-600">
                                    <div className="w-10 h-10 rounded-full bg-red-50 flex items-center justify-center shrink-0">
                                        <Trash2 size={20} />
                                    </div>
                                    <h3 className="font-black text-[14px] uppercase tracking-tight">Delete Orphan {packageLabelSingular}</h3>
                                </div>
                                <p className="text-[12px] font-bold text-slate-500 mb-2">
                                    {packageLabelSingular} No: <span className="text-slate-800">{deleteBagPrompt.bagNo}</span>
                                </p>
                                <p className="text-[11px] font-medium text-slate-500 mb-6 leading-relaxed">
                                    This action cannot be undone. Enter password to confirm removal.
                                </p>
                                {/* Fake inputs to stop Chrome from autofilling the search bar with email */}
                                <input type="text" name="fakeusernameremembered" style={{ display: 'none' }} aria-hidden="true" autoComplete="username" />
                                <input type="password" name="fakepasswordremembered" style={{ display: 'none' }} aria-hidden="true" autoComplete="current-password" />
                                
                                <input
                                    type="password"
                                    placeholder="Enter password..."
                                    className="w-full px-4 py-2 border-2 border-slate-200 rounded-xl mb-6 text-[14px] font-bold outline-none focus:border-red-400 focus:ring-4 focus:ring-red-100 transition-all"
                                    value={deletePassword}
                                    onChange={(e) => setDeletePassword(e.target.value)}
                                    onKeyDown={(e) => e.key === 'Enter' && confirmDeleteOrphanBag()}
                                    autoComplete="new-password"
                                    data-lpignore="true"
                                    autoFocus
                                />
                                <div className="flex items-center gap-3 justify-end">
                                    <button
                                        onClick={(e) => { e.stopPropagation(); setDeleteBagPrompt(null); setDeletePassword(''); }}
                                        className="px-5 py-2 rounded-xl text-[11px] font-black uppercase text-slate-500 hover:bg-slate-100 transition-colors"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        onClick={(e) => { e.stopPropagation(); confirmDeleteOrphanBag(); }}
                                        className="px-5 py-2 rounded-xl text-[11px] font-black uppercase bg-red-500 text-white hover:bg-red-600 shadow-lg shadow-red-200 transition-all active:scale-95"
                                    >
                                        Confirm Delete
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}
            </div>
        </div>
    );
};

export default PackagingSmartReportModal;
