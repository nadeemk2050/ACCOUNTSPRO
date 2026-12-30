import React, { useMemo, useState } from 'react';
import {
    X, ArrowLeft, UploadCloud, FileText, RefreshCw, CheckCircle2,
    Layers, Sparkles, ShieldCheck, Clock, AlertTriangle
} from 'lucide-react';
import {
    parseAllMastersXml,
    bulkImportMasters,
    rollbackBatchImport,
    readXmlFileText
} from './utils/excelImportEngine';

const COLLECTION_LABEL = {
    party_groups: 'Customer / Party Groups',
    expense_groups: 'Expense Groups (Indirect)',
    stock_groups: 'Stock Groups',
    units: 'Units of Measure',
    parties: 'Customers / Parties',
    expenses: 'Indirect Expenses',
    direct_expenses: 'Direct Expenses',
    accounts: 'Cash & Bank Accounts',
    income_accounts: 'Income Accounts',
    capital_accounts: 'Capital Accounts',
    asset_accounts: 'Fixed Assets',
    products: 'Stock Items',
    skip: 'Skipped'
};

const SECTION_BADGE = {
    account_groups: { label: 'ACC GROUP', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
    ledgers: { label: 'LEDGER', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
    stock_groups: { label: 'STK GROUP', cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30' },
    stock_items: { label: 'STOCK ITEM', cls: 'bg-blue-500/15 text-blue-300 border-blue-500/30' },
    units: { label: 'UNIT', cls: 'bg-purple-500/15 text-purple-300 border-purple-500/30' }
};

export default function ImportAllMastersXmlModal({
    isOpen,
    onClose,
    onBack,
    user,
    dataOwnerId,
    effectiveName = 'Admin',
    currencySymbol = 'AED',
    showToast
}) {
    const [fileName, setFileName] = useState('');
    const [isParsing, setIsParsing] = useState(false);
    const [isImporting, setIsImporting] = useState(false);
    const [progressText, setProgressText] = useState('');
    const [parsed, setParsed] = useState(null);
    const [result, setResult] = useState(null);
    const [sectionFilter, setSectionFilter] = useState('ALL');
    const [search, setSearch] = useState('');
    const [errors, setErrors] = useState([]);

    const handleFile = async (file) => {
        if (!file) return;
        if (!(file.name || '').toLowerCase().endsWith('.xml')) {
            setErrors([{ name: file.name, message: 'Please select a Tally XML file (.xml).' }]);
            return;
        }
        setFileName(file.name);
        setIsParsing(true);
        setParsed(null);
        setResult(null);
        setErrors([]);
        setSectionFilter('ALL');
        try {
            const text = await readXmlFileText(file);
            const p = parseAllMastersXml(text, { baseCurrencySymbol: currencySymbol });
            setParsed(p);
            if (showToast) {
                showToast({
                    type: p.issueCount > 0 ? 'info' : 'success',
                    title: 'All Masters Loaded',
                    message: `${p.total} records ready (${p.accountGroupCount} acc groups, ${p.ledgerCount} ledgers, ${p.stockGroupCount} stock groups, ${p.stockItemCount} items, ${p.unitCount} units).`
                });
            }
        } catch (err) {
            console.error('[AllMastersImport] Parse error:', err);
            setErrors([{ name: file.name, message: err.message || 'Failed to read XML.' }]);
        } finally {
            setIsParsing(false);
        }
    };

    const recomputeStats = (nextMasters) => {
        const counts = {};
        nextMasters.forEach(m => {
            if (m.include && m.collection && m.collection !== 'skip') {
                counts[m.collection] = (counts[m.collection] || 0) + 1;
            }
        });
        return {
            counts,
            issueCount: nextMasters.filter(m => m.needsReview).length
        };
    };

    const updateRow = (rowId, patch) => {
        setParsed(prev => {
            if (!prev) return prev;
            const nextMasters = prev.masters.map(m => {
                if (m.id !== rowId) return m;
                const u = { ...m, ...patch };
                if (patch.saveTarget) {
                    const t = patch.saveTarget;
                    u.saveTarget = t;
                    if (t === 'skip') {
                        u.collection = 'skip';
                        u.include = false;
                        u.issues = [];
                        u.needsReview = false;
                    } else if (m.section === 'account_groups') {
                        if (t === 'party_groups') {
                            u.include = true;
                            u.collection = 'party_groups';
                            u.kind = 'party_group';
                            u.groupLabel = 'Customer / Party Group';
                        } else if (t === 'indirect_expense_groups') {
                            u.include = true;
                            u.collection = 'expense_groups';
                            u.kind = 'expense_group';
                            u.treeRoot = 'Indirect Expenses';
                            u.groupLabel = 'Indirect Expenses';
                        } else if (t === 'direct_expense_groups') {
                            u.include = true;
                            u.collection = 'expense_groups';
                            u.kind = 'expense_group';
                            u.treeRoot = 'Direct Expenses';
                            u.groupLabel = 'Direct Expenses';
                        } else if (t === 'cash_bank_groups') {
                            // No separate group collection in AccPro — mark resolved and tag child ledgers as Cash & Bank
                            u.include = false;
                            u.collection = 'skip';
                            u.groupLabel = 'Cash & Bank Accounts';
                        } else if (t === 'income_groups') {
                            u.include = false;
                            u.collection = 'skip';
                            u.groupLabel = 'Income Accounts';
                        } else if (t === 'capital_groups') {
                            u.include = false;
                            u.collection = 'skip';
                            u.groupLabel = 'Capital Accounts';
                        } else if (t === 'asset_groups') {
                            u.include = false;
                            u.collection = 'skip';
                            u.groupLabel = 'Fixed Assets';
                        }
                        u.issues = (u.issues || []).filter(i => i.startsWith('Parent '));
                        u.needsReview = u.issues.length > 0;
                    } else if (m.section === 'ledgers') {
                        u.include = true;
                        u.collection = t;
                        if (t === 'parties') {
                            u.kind = 'party';
                            u.role = u.role || 'supplier';
                            u.groupLabel = 'Customers / Parties';
                        } else if (t === 'expenses') {
                            u.kind = 'expense';
                            u.groupLabel = 'Indirect Expenses';
                        } else if (t === 'direct_expenses') {
                            u.kind = 'direct_expense';
                            u.groupLabel = 'Direct Expenses';
                        } else if (t === 'accounts') {
                            u.kind = 'account';
                            u.groupLabel = 'Cash & Bank';
                        } else if (t === 'income_accounts') {
                            u.kind = 'income';
                            u.groupLabel = 'Income Accounts';
                        } else if (t === 'capital_accounts') {
                            u.kind = 'capital';
                            u.groupLabel = 'Capital Accounts';
                        } else if (t === 'asset_accounts') {
                            u.kind = 'asset';
                            u.groupLabel = 'Fixed Assets';
                        }
                        u.issues = [];
                        u.needsReview = false;
                    } else if (m.section === 'stock_groups') {
                        u.collection = 'stock_groups';
                        u.kind = 'stock_group';
                        u.include = true;
                    } else if (m.section === 'stock_items') {
                        u.collection = 'products';
                        u.kind = 'product';
                        u.include = true;
                    } else if (m.section === 'units') {
                        u.collection = 'units';
                        u.kind = 'unit';
                        u.include = true;
                    }
                }
                if (patch.parent !== undefined) {
                    u.group = patch.parent;
                    if (String(patch.parent).trim().toLowerCase() === 'primary') {
                        u.issues = (u.issues || []).filter(i => !i.startsWith('Parent '));
                        u.needsReview = u.issues.length > 0;
                    }
                }
                return u;
            });
            // If an account group's target was changed to Cash/Bank, Income, Capital or Asset,
            // cascade that target to its direct child ledgers so they land in the right AccPro area
            // without creating a fake ledger record for the group itself.
            const TARGET_TO_LEDGER = {
                cash_bank_groups: { collection: 'accounts', kind: 'account', groupLabel: 'Cash & Bank' },
                income_groups: { collection: 'income_accounts', kind: 'income', groupLabel: 'Income Accounts' },
                capital_groups: { collection: 'capital_accounts', kind: 'capital', groupLabel: 'Capital Accounts' },
                asset_groups: { collection: 'asset_accounts', kind: 'asset', groupLabel: 'Fixed Assets' }
            };
            const changedGroupRow = patch.saveTarget && TARGET_TO_LEDGER[patch.saveTarget]
                ? prev.masters.find(x => x.id === rowId && x.section === 'account_groups')
                : null;
            const cascadedMasters = changedGroupRow
                ? nextMasters.map(m => {
                    if (m.section !== 'ledgers') return m;
                    if (String(m.parent || '').trim().toLowerCase() !== String(changedGroupRow.name || '').trim().toLowerCase()) return m;
                    const cfg = TARGET_TO_LEDGER[patch.saveTarget];
                    return { ...m, include: true, collection: cfg.collection, saveTarget: cfg.collection, kind: cfg.kind, groupLabel: cfg.groupLabel, issues: [], needsReview: false };
                })
                : nextMasters;
            return { ...prev, masters: cascadedMasters, ...recomputeStats(cascadedMasters) };
        });
    };

    const applyBulkAction = (action) => {
        setParsed(prev => {
            if (!prev) return prev;
            const nextMasters = prev.masters.map(m => {
                if (action === 'expenses_to_indirect' && m.category === 'expense') {
                    if (m.section === 'account_groups') {
                        return { ...m, collection: 'expense_groups', saveTarget: 'indirect_expense_groups', kind: 'expense_group', treeRoot: 'Indirect Expenses', groupLabel: 'Indirect Expenses', include: true, issues: [], needsReview: false };
                    }
                    if (m.section === 'ledgers') {
                        return { ...m, collection: 'expenses', saveTarget: 'expenses', kind: 'expense', groupLabel: 'Indirect Expenses', include: true, issues: [], needsReview: false };
                    }
                }
                if (action === 'liabilities_to_parties' && m.category === 'liability') {
                    if (m.section === 'account_groups') {
                        return { ...m, collection: 'party_groups', saveTarget: 'party_groups', kind: 'party_group', groupLabel: 'Customer / Party Group', include: true, issues: [], needsReview: false };
                    }
                    if (m.section === 'ledgers') {
                        return { ...m, collection: 'parties', saveTarget: 'parties', kind: 'party', groupLabel: 'Customers / Parties', include: true, issues: [], needsReview: false };
                    }
                }
                if (action === 'missing_parents_primary' && (m.issues || []).some(i => i.startsWith('Parent '))) {
                    const rem = (m.issues || []).filter(i => !i.startsWith('Parent '));
                    return { ...m, parent: 'Primary', group: 'Primary', issues: rem, needsReview: rem.length > 0 };
                }
                if (action === 'skip_unmapped_groups' && m.section === 'account_groups' && m.issueType === 'unmapped_group') {
                    return { ...m, collection: 'skip', saveTarget: 'skip', include: false, issues: [], needsReview: false };
                }
                return m;
            });
            return { ...prev, masters: nextMasters, ...recomputeStats(nextMasters) };
        });
    };

    const handleImport = async () => {
        if (!parsed) return;
        const payload = parsed.masters.filter(m => m.include && m.collection && m.collection !== 'skip');
        if (!payload.length) {
            setErrors([{ name: 'Selection', message: 'No masters are selected to import.' }]);
            return;
        }
        setIsImporting(true);
        setResult(null);
        setErrors([]);
        setProgressText('Preparing batch...');
        try {
            const res = await bulkImportMasters(payload, {
                user,
                dataOwnerId,
                effectiveName,
                onProgress: ({ collection, done, total }) => {
                    setProgressText(`Importing ${COLLECTION_LABEL[collection] || collection}: ${done} / ${total}`);
                }
            });
            setResult(res);
            if (showToast) {
                showToast({
                    type: res.totalCreated > 0 ? 'success' : 'info',
                    title: 'All Masters Imported',
                    message: `${res.totalCreated} created · ${res.totalSkipped} already existed.`
                });
            }
        } catch (err) {
            console.error('[AllMastersImport] Error:', err);
            setErrors([{ name: fileName || 'Import', message: err.message || 'Bulk import failed.' }]);
        } finally {
            setIsImporting(false);
            setProgressText('');
        }
    };

    const handleRollback = async () => {
        if (!result?.batchImportId) return;
        if (!confirm('Undo this ALL MASTERS import? Every master created by this batch will be deleted.')) return;
        try {
            const res = await rollbackBatchImport(result.batchImportId, { user, dataOwnerId, effectiveName });
            setResult(null);
            if (showToast) showToast({ type: 'success', title: 'Import Undone', message: `${res.deletedCount} master(s) removed.` });
        } catch (err) {
            setErrors([{ name: 'Undo', message: err.message || 'Rollback failed.' }]);
        }
    };

    const filteredRows = useMemo(() => {
        if (!parsed) return [];
        const q = search.trim().toLowerCase();
        return parsed.masters.filter(m => {
            if (sectionFilter === 'ISSUES' && !m.needsReview) return false;
            if (sectionFilter !== 'ALL' && sectionFilter !== 'ISSUES' && m.section !== sectionFilter) return false;
            if (q && !`${m.name} ${m.parent || ''} ${m.detectedType || ''} ${COLLECTION_LABEL[m.collection] || ''}`.toLowerCase().includes(q)) return false;
            return true;
        });
    }, [parsed, sectionFilter, search]);

    const visibleRows = filteredRows.slice(0, 400);
    const selectedCount = useMemo(() => {
        if (!parsed) return 0;
        return parsed.masters.filter(m => m.include && m.collection && m.collection !== 'skip').length;
    }, [parsed]);
    const missingParentCount = useMemo(() => {
        if (!parsed) return 0;
        return parsed.masters.filter(m => (m.issues || []).some(i => i.startsWith('Parent '))).length;
    }, [parsed]);
    const unmappedGroupCount = useMemo(() => {
        if (!parsed) return 0;
        return parsed.masters.filter(m => m.section === 'account_groups' && m.issueType === 'unmapped_group' && m.needsReview).length;
    }, [parsed]);

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-[100] bg-gradient-to-br from-[#090d16] via-[#0f172a] to-[#090d16] text-white font-sans flex flex-col">
            {/* Header */}
            <div className="h-16 bg-black/40 backdrop-blur-md border-b border-white/10 flex items-center justify-between px-6 shrink-0">
                <div className="flex items-center gap-4">
                    <button
                        onClick={onBack || onClose}
                        className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white transition-all text-xs font-semibold"
                    >
                        <ArrowLeft size={16} className="text-emerald-400" />
                        <span>Back</span>
                    </button>
                    <div className="h-6 w-px bg-white/10" />
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                            <Layers size={22} />
                        </div>
                        <div>
                            <h1 className="text-base font-bold tracking-tight">IMPORT ALL MASTERS FROM XML</h1>
                            <p className="text-[11px] text-slate-400 mt-0.5">
                                One-file Tally sync: Account Groups + Ledgers + Stock Groups + Stock Items + Units (exact Tally groups preserved)
                            </p>
                        </div>
                    </div>
                </div>
                <button onClick={onClose} className="text-slate-400 hover:text-white">
                    <X size={20} />
                </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 md:p-8 space-y-5">
                {/* Banner */}
                <div className="rounded-2xl bg-gradient-to-r from-emerald-950/45 via-slate-900/70 to-amber-950/30 border border-emerald-500/25 p-5">
                    <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-[10px] font-black uppercase tracking-wider mb-2">
                        <Sparkles size={12} /> Smart Default Rules Applied
                    </div>
                    <h2 className="text-lg font-bold tracking-tight">Bring every Tally group, ledger & stock master in one go</h2>
                    <p className="text-xs text-slate-300/85 max-w-3xl mt-1 leading-relaxed">
                        Export <b>All Masters</b> (e.g. <span className="font-mono text-emerald-300">ALLMASTER.XML</span>) from Tally in XML (Data Interchange) format.
                        Every ledger keeps its <b>exact Tally group name</b>. By default: <b className="text-amber-300">ALL Expenses → Indirect Expenses</b>,
                        <b className="text-cyan-300"> ALL Liabilities → Customers / Parties</b>, and you can review or change <b>any row</b> before importing.
                    </p>
                </div>

                {/* Upload Dropzone */}
                <div
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files?.[0]) handleFile(e.dataTransfer.files[0]); }}
                    className="border-2 border-dashed border-white/15 hover:border-emerald-500/50 rounded-3xl p-8 bg-white/[0.02] flex flex-col items-center text-center transition-all cursor-pointer"
                    onClick={() => document.getElementById('all-masters-file-input')?.click()}
                >
                    <input
                        id="all-masters-file-input"
                        type="file"
                        accept=".xml"
                        className="hidden"
                        onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); }}
                    />
                    <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-300 mb-3">
                        {isParsing ? <RefreshCw className="animate-spin" size={26} /> : <UploadCloud size={28} />}
                    </div>
                    <h3 className="text-sm font-bold">{isParsing ? 'Reading ALL Masters XML…' : 'Click to browse or drop ALLMASTER.XML'}</h3>
                    <p className="text-xs text-slate-400 mt-0.5">Reads UTF-8 or UTF-16 Tally XML · duplicate names automatically skipped</p>
                    {fileName && (
                        <div className="mt-3 px-3 py-1 rounded-lg bg-white/5 border border-white/10 text-[11px] font-mono text-emerald-300 flex items-center gap-2">
                            <FileText size={12} /> {fileName}
                        </div>
                    )}
                </div>

                {/* Solution Centre */}
                {(errors.length > 0 || (parsed && parsed.issueCount > 0)) && (
                    <div className="rounded-2xl border border-amber-500/40 bg-amber-950/25 p-5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-sm font-black text-amber-300 uppercase tracking-wide">
                                <AlertTriangle size={16} />
                                Solution Centre — {errors.length + (parsed?.issueCount || 0)} item(s) to review
                            </div>
                            {parsed && (
                                <div className="flex flex-wrap gap-2">
                                    <button onClick={() => applyBulkAction('expenses_to_indirect')} className="px-2.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/35 text-[11px] font-bold">
                                        All Expenses → Indirect Expenses
                                    </button>
                                    <button onClick={() => applyBulkAction('liabilities_to_parties')} className="px-2.5 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/35 text-[11px] font-bold">
                                        All Liabilities → Parties
                                    </button>
                                    {missingParentCount > 0 && (
                                        <button onClick={() => applyBulkAction('missing_parents_primary')} className="px-2.5 py-1.5 rounded-lg bg-blue-500/20 hover:bg-blue-500/30 text-blue-200 border border-blue-500/35 text-[11px] font-bold">
                                            Set {missingParentCount} missing parent(s) → Primary
                                        </button>
                                    )}
                                    {unmappedGroupCount > 0 && (
                                        <button onClick={() => applyBulkAction('skip_unmapped_groups')} className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-slate-200 border border-white/20 text-[11px] font-bold">
                                            Skip {unmappedGroupCount} unmapped group(s)
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                        {errors.map((e, i) => (
                            <div key={i} className="px-3 py-2 rounded-lg bg-rose-950/50 border border-rose-500/30 text-xs text-rose-200">
                                <b className="text-rose-300">{e.name}:</b> {e.message}
                            </div>
                        ))}
                    </div>
                )}

                {/* Preview & Import Table */}
                {parsed && (
                    <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="text-sm font-bold flex flex-wrap items-center gap-2">
                                <CheckCircle2 size={16} className="text-emerald-400" />
                                <span>{parsed.total} total records</span>
                                <span className="text-emerald-300">· {selectedCount} selected to import</span>
                                {parsed.openingBalanceCount > 0 && (
                                    <span className="text-amber-300 text-xs">
                                        · {parsed.openingBalanceCount} with opening balances{parsed.foreignOpeningCount > 0 ? ` (${parsed.foreignOpeningCount} FX)` : ''}
                                    </span>
                                )}
                            </div>
                            <button
                                onClick={handleImport}
                                disabled={isImporting || selectedCount === 0}
                                className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black text-xs uppercase tracking-wider flex items-center gap-2"
                            >
                                {isImporting ? <RefreshCw className="animate-spin" size={14} /> : <ShieldCheck size={14} />}
                                {isImporting ? (progressText || 'Importing…') : `Import All ${selectedCount} Selected`}
                            </button>
                        </div>

                        {/* Section filter tabs */}
                        <div className="flex flex-wrap gap-1.5">
                            {[
                                ['ALL', `All (${parsed.total})`],
                                ['account_groups', `Account Groups (${parsed.accountGroupCount})`],
                                ['ledgers', `Ledgers (${parsed.ledgerCount})`],
                                ['stock_groups', `Stock Groups (${parsed.stockGroupCount})`],
                                ['stock_items', `Stock Items (${parsed.stockItemCount})`],
                                ['units', `Units (${parsed.unitCount})`],
                                ['ISSUES', `Solution Centre (${parsed.issueCount})`]
                            ].map(([key, label]) => (
                                <button
                                    key={key}
                                    onClick={() => setSectionFilter(key)}
                                    className={`px-3 py-1.5 rounded-lg text-[11px] font-black uppercase tracking-wide border transition-colors ${sectionFilter === key ? (key === 'ISSUES' ? 'bg-amber-500 text-slate-950 border-amber-400' : 'bg-emerald-500 text-slate-950 border-emerald-400') : 'bg-white/5 text-slate-300 border-white/10 hover:bg-white/10'}`}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>

                        {/* Target collection counts */}
                        <div className="flex flex-wrap gap-2">
                            {Object.entries(parsed.counts || {}).map(([coll, n]) => (
                                <span key={coll} className="px-2.5 py-1 rounded-lg bg-black/30 border border-white/10 text-[11px] text-slate-300">
                                    {COLLECTION_LABEL[coll] || coll}: <b className="text-emerald-300">{n}</b>
                                </span>
                            ))}
                        </div>

                        <input
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="Filter by name, Tally group, detected type or target..."
                            className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-xs text-white focus:outline-none focus:border-emerald-500"
                        />

                        <div className="max-h-[460px] overflow-y-auto rounded-xl border border-white/10">
                            <table className="w-full text-left text-xs">
                                <thead className="sticky top-0 bg-slate-900 text-slate-400 uppercase text-[10px] z-10">
                                    <tr>
                                        <th className="py-2 px-3 w-10">Save</th>
                                        <th className="py-2 px-3 w-24">Kind</th>
                                        <th className="py-2 px-3">Name</th>
                                        <th className="py-2 px-3">Tally Group / Parent</th>
                                        <th className="py-2 px-3">Detected Type</th>
                                        <th className="py-2 px-3">Save In (AccPro Type)</th>
                                        <th className="py-2 px-3 text-right">Opening</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-white/5">
                                    {visibleRows.map(m => {
                                        const badge = SECTION_BADGE[m.section] || SECTION_BADGE.ledgers;
                                        const ob = Number(m.section === 'stock_items' ? m.openingValue : m.openingBalance) || 0;
                                        const obFx = Number(m.openingBalanceForeign) || 0;
                                        const ccy = m.openingBalanceCurrency || m.currency || currencySymbol;
                                        return (
                                            <tr key={m.id} className={m.needsReview ? 'bg-amber-500/10' : !m.include || m.collection === 'skip' ? 'opacity-50' : 'hover:bg-white/[0.03]'}>
                                                <td className="py-1.5 px-3">
                                                    <input
                                                        type="checkbox"
                                                        checked={Boolean(m.include && m.collection !== 'skip')}
                                                        onChange={(e) => {
                                                            const checked = e.target.checked;
                                                            if (!checked) updateRow(m.id, { include: false, saveTarget: 'skip' });
                                                            else {
                                                                const def = m.section === 'account_groups' ? 'party_groups'
                                                                    : m.section === 'stock_groups' ? 'stock_groups'
                                                                    : m.section === 'stock_items' ? 'products'
                                                                    : m.section === 'units' ? 'units'
                                                                    : 'parties';
                                                                updateRow(m.id, { include: true, saveTarget: def });
                                                            }
                                                        }}
                                                        className="w-4 h-4 accent-emerald-500 cursor-pointer"
                                                    />
                                                </td>
                                                <td className="py-1.5 px-3">
                                                    <span className={`px-1.5 py-0.5 rounded border text-[9px] font-black uppercase whitespace-nowrap ${badge.cls}`}>
                                                        {badge.label}
                                                    </span>
                                                </td>
                                                <td className="py-1.5 px-3 font-semibold text-white">
                                                    <div>{m.name}</div>
                                                    {m.issues?.length > 0 && (
                                                        <div className="text-[10px] text-amber-300/90 font-normal mt-0.5">{m.issues.join(' ')}</div>
                                                    )}
                                                </td>
                                                <td className="py-1.5 px-3">
                                                    {m.section === 'units' ? (
                                                        <span className="text-slate-600">—</span>
                                                    ) : (
                                                        <input
                                                            value={m.parent || 'Primary'}
                                                            onChange={(e) => updateRow(m.id, { parent: e.target.value })}
                                                            className="w-full min-w-[140px] px-2 py-1 rounded bg-black/40 border border-white/10 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
                                                        />
                                                    )}
                                                </td>
                                                <td className="py-1.5 px-3">
                                                    <span className="px-2 py-0.5 rounded bg-white/5 border border-white/10 text-[10px] font-bold text-cyan-200 whitespace-nowrap">
                                                        {m.detectedType}
                                                    </span>
                                                </td>
                                                <td className="py-1.5 px-3">
                                                    <select
                                                        value={m.saveTarget || m.collection}
                                                        onChange={(e) => updateRow(m.id, { saveTarget: e.target.value })}
                                                        className="px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-xs font-bold text-white focus:outline-none focus:border-emerald-500"
                                                    >
                                                        {m.section === 'account_groups' && (
                                                            <>
                                                                <option value="party_groups">Customer / Party Groups</option>
                                                                <option value="indirect_expense_groups">Indirect Expenses</option>
                                                                <option value="direct_expense_groups">Direct Expenses</option>
                                                                <option value="cash_bank_groups">Cash & Bank Accounts</option>
                                                                <option value="income_groups">Income Accounts</option>
                                                                <option value="capital_groups">Capital Accounts</option>
                                                                <option value="asset_groups">Fixed Assets</option>
                                                                <option value="skip">Skip</option>
                                                            </>
                                                        )}
                                                        {m.section === 'ledgers' && (
                                                            <>
                                                                <option value="parties">Customers / Parties</option>
                                                                <option value="expenses">Indirect Expenses</option>
                                                                <option value="direct_expenses">Direct Expenses</option>
                                                                <option value="accounts">Cash & Bank Accounts</option>
                                                                <option value="income_accounts">Income Accounts</option>
                                                                <option value="capital_accounts">Capital Accounts</option>
                                                                <option value="asset_accounts">Fixed Assets</option>
                                                                <option value="skip">Skip</option>
                                                            </>
                                                        )}
                                                        {m.section === 'stock_groups' && (
                                                            <>
                                                                <option value="stock_groups">Stock Groups</option>
                                                                <option value="skip">Skip</option>
                                                            </>
                                                        )}
                                                        {m.section === 'stock_items' && (
                                                            <>
                                                                <option value="products">Stock Items</option>
                                                                <option value="skip">Skip</option>
                                                            </>
                                                        )}
                                                        {m.section === 'units' && (
                                                            <>
                                                                <option value="units">Units of Measure</option>
                                                                <option value="skip">Skip</option>
                                                            </>
                                                        )}
                                                    </select>
                                                </td>
                                                <td className="py-1.5 px-3 text-right font-mono whitespace-nowrap">
                                                    {m.section === 'stock_items' ? (
                                                        <span className="text-cyan-300">
                                                            {m.openingQty || 0} {m.unit || ''}
                                                            {ob > 0 ? ` · ${ccy} ${ob.toFixed(2)}` : ''}
                                                        </span>
                                                    ) : m.section === 'ledgers' && (ob !== 0 || obFx !== 0) ? (
                                                        <span className={ob > 0 ? 'text-emerald-300' : 'text-rose-300'}>
                                                            {m.isForeignOpening ? `${ccy} ${Math.abs(obFx).toFixed(2)}` : `${ccy} ${Math.abs(ob).toFixed(2)}`} {ob >= 0 ? 'Dr' : 'Cr'}
                                                        </span>
                                                    ) : (
                                                        <span className="text-slate-600">—</span>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        {filteredRows.length > 400 && (
                            <p className="text-[11px] text-slate-500">Showing first 400 of {filteredRows.length} matching rows — all {selectedCount} selected records will be imported.</p>
                        )}
                    </div>
                )}

                {/* Result */}
                {result && (
                    <div className="rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-2 text-sm font-bold text-emerald-300">
                                <CheckCircle2 size={16} /> Import complete — {result.totalCreated} created, {result.totalSkipped} already existed
                            </div>
                            {result.batchImportId && (
                                <button
                                    onClick={handleRollback}
                                    className="px-3 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 text-xs font-bold"
                                >
                                    Undo this import
                                </button>
                            )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                            {Object.entries(result.summary || {}).map(([coll, s]) => (
                                <span key={coll} className="px-2.5 py-1 rounded-lg bg-black/30 border border-white/10 text-[11px] text-slate-300">
                                    {COLLECTION_LABEL[coll] || coll}: <b className="text-emerald-300">{s.created}</b> created · {s.skipped} skipped
                                </span>
                            ))}
                        </div>
                    </div>
                )}
            </div>

            <div className="h-10 bg-black/40 border-t border-white/5 px-6 flex items-center justify-between text-[10px] text-slate-500">
                <div className="flex items-center gap-2">
                    <Clock size={11} />
                    <span>All Masters XML Sync · Units → Groups → Ledgers & Items</span>
                </div>
                <div>Safe Order & Deduplicated</div>
            </div>
        </div>
    );
}
