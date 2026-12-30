import React, { useState, useMemo } from 'react';
import {
    X, ArrowLeft, UploadCloud, FileText, RefreshCw, CheckCircle2,
    FolderTree, Boxes, Sparkles, ShieldCheck, Clock, AlertTriangle,
    Search, Filter, HelpCircle, SkipForward, RotateCcw
} from 'lucide-react';
import {
    parseAccountGroupsXml,
    parseStockGroupsXml,
    bulkImportMasters,
    rollbackBatchImport,
    readXmlFileText
} from './utils/excelImportEngine';

const TARGET_LABEL = {
    party_groups: 'Customer / Supplier Groups (party_groups)',
    expense_groups: 'Expense Groups (expense_groups)',
    stock_groups: 'Stock Groups (stock_groups)',
    non_group_collection: 'Direct Ledger Type (no separate group table)',
    skip: 'Skip (do not import)'
};

const TARGET_SHORT = {
    party_groups: 'party_groups',
    expense_groups: 'expense_groups',
    stock_groups: 'stock_groups',
    non_group_collection: 'No group table',
    skip: 'Skipped'
};

const TARGET_BADGE = {
    party_groups: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    expense_groups: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    stock_groups: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    non_group_collection: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
    skip: 'bg-rose-500/10 text-rose-300 border-rose-500/20'
};

const TARGET_KIND = {
    party_groups: 'party_group',
    expense_groups: 'expense_group',
    stock_groups: 'stock_group'
};

export default function ImportMasterGroupsXmlModal({
    isOpen,
    onClose,
    onBack,
    mode = 'account_groups', // 'account_groups' | 'stock_groups'
    user,
    dataOwnerId,
    effectiveName = 'Admin',
    existingPartyGroups = [],
    existingExpenseGroups = [],
    existingStockGroups = [],
    showToast
}) {
    const isStock = mode === 'stock_groups';
    const [activeTab, setActiveTab] = useState('upload'); // 'upload' | 'solution' | 'ready' | 'help'
    const [fileName, setFileName] = useState('');
    const [isParsing, setIsParsing] = useState(false);
    const [isImporting, setIsImporting] = useState(false);
    const [rows, setRows] = useState([]);
    const [meta, setMeta] = useState(null);
    const [result, setResult] = useState(null);
    const [systemErrors, setSystemErrors] = useState([]); // XML parse / save errors routed to Solution Centre
    const [search, setSearch] = useState('');
    const [typeFilter, setTypeFilter] = useState('ALL');
    const [solutionFilter, setSolutionFilter] = useState('ALL'); // 'ALL' | 'ERROR' | 'WARNING'

    const handleFile = async (file) => {
        if (!file) return;
        if (!(file.name || '').toLowerCase().endsWith('.xml')) {
            setSystemErrors([{
                id: `SYS_${Date.now()}`,
                code: 'INVALID_FILE_TYPE',
                severity: 'ERROR',
                message: `Selected file "${file.name}" is not an .xml file. Export Tally masters in XML (Data Interchange) format.`
            }]);
            setActiveTab('solution');
            return;
        }
        setFileName(file.name);
        setIsParsing(true);
        setResult(null);
        setRows([]);
        setMeta(null);
        setSystemErrors([]);
        try {
            const text = await readXmlFileText(file);
            const parsed = isStock
                ? parseStockGroupsXml(text, { existingStockGroups })
                : parseAccountGroupsXml(text, { existingPartyGroups, existingExpenseGroups });

            setRows(parsed.rows || []);
            setMeta({
                total: parsed.total,
                duplicateCount: parsed.duplicateCount || 0,
                duplicateNames: parsed.duplicateNames || [],
                nonGroupCount: parsed.nonGroupCount || 0,
                existingCount: parsed.existingCount || 0
            });

            if (showToast) {
                showToast({
                    type: parsed.issueCount > 0 ? 'warning' : 'success',
                    title: 'Groups Detected',
                    message: `${parsed.total} ${isStock ? 'stock' : 'account'} group(s) found in ${file.name}${parsed.issueCount > 0 ? ` · ${parsed.issueCount} need review in Solution Centre` : ''}.`
                });
            }
        } catch (err) {
            console.error('[MasterGroupsImport] Parse error:', err);
            setSystemErrors([{
                id: `SYS_${Date.now()}`,
                code: 'PARSE_ERROR',
                severity: 'ERROR',
                message: `Failed to read "${file.name}": ${err.message}`
            }]);
            setActiveTab('solution');
            if (showToast) {
                showToast({
                    type: 'error',
                    title: 'XML Error',
                    message: 'Sent to Solution Centre for details.'
                });
            }
        } finally {
            setIsParsing(false);
        }
    };

    // Update target collection / group type for an account group row
    const handleChangeTarget = (rowId, nextTarget) => {
        setRows(prev => prev.map(r => {
            if (r.id !== rowId) return r;
            const supported = nextTarget === 'party_groups' || nextTarget === 'expense_groups' || nextTarget === 'stock_groups';
            const remainingIssues = (r.issues || []).filter(i => i.code !== 'UNMAPPED_TYPE');
            return {
                ...r,
                targetCollection: nextTarget,
                collection: supported ? nextTarget : '',
                kind: TARGET_KIND[nextTarget] || '',
                isGroupTableSupported: supported,
                skippedByUser: nextTarget === 'skip',
                issues: nextTarget === 'skip' ? [] : remainingIssues
            };
        }));
    };

    // Update parent group for a row (e.g. fixing missing parent or circular parent)
    const handleChangeParent = (rowId, nextParent) => {
        const cleanParent = String(nextParent || '').trim() || 'Primary';
        setRows(prev => prev.map(r => {
            if (r.id !== rowId) return r;
            const remainingIssues = (r.issues || []).filter(i => i.code !== 'MISSING_PARENT' && i.code !== 'CIRCULAR_PARENT');
            return {
                ...r,
                parent: cleanParent,
                issues: remainingIssues
            };
        }));
    };

    const handleToggleSkip = (rowId) => {
        setRows(prev => prev.map(r => {
            if (r.id !== rowId) return r;
            return { ...r, skippedByUser: !r.skippedByUser };
        }));
    };

    const handleAcceptAllWarnings = () => {
        setRows(prev => prev.map(r => {
            const hasOnlyWarnings = (r.issues || []).length > 0 && (r.issues || []).every(i => i.severity === 'WARNING');
            if (!hasOnlyWarnings) return r;
            return { ...r, issues: [] };
        }));
    };

    const handleResetRow = (rowId) => {
        setRows(prev => prev.map(r => {
            if (r.id !== rowId) return r;
            return { ...r, skippedByUser: false, parent: r.originalParent || r.treeRoot || 'Primary' };
        }));
    };

    // Live derived buckets
    const existingSet = useMemo(() => {
        const map = {
            party_groups: new Set((existingPartyGroups || []).map(g => String(g?.name || '').trim().toLowerCase())),
            expense_groups: new Set((existingExpenseGroups || []).map(g => String(g?.name || '').trim().toLowerCase())),
            stock_groups: new Set((existingStockGroups || []).map(g => String(g?.name || '').trim().toLowerCase()))
        };
        return map;
    }, [existingPartyGroups, existingExpenseGroups, existingStockGroups]);

    const parentOptions = useMemo(() => {
        const set = new Set(['Primary']);
        if (isStock) {
            (existingStockGroups || []).forEach(g => { if (g?.name) set.add(g.name); });
        } else {
            (existingPartyGroups || []).forEach(g => { if (g?.name) set.add(g.name); });
            (existingExpenseGroups || []).forEach(g => { if (g?.name) set.add(g.name); });
        }
        rows.forEach(r => { if (r.name) set.add(r.name); });
        return Array.from(set).sort((a, b) => a === 'Primary' ? -1 : b === 'Primary' ? 1 : a.localeCompare(b));
    }, [isStock, existingStockGroups, existingPartyGroups, existingExpenseGroups, rows]);

    const solutionRows = useMemo(() => {
        return rows.filter(r => !r.skippedByUser && (r.issues || []).length > 0);
    }, [rows]);

    const filteredSolutionRows = useMemo(() => {
        return solutionRows.filter(r => {
            if (solutionFilter !== 'ALL') {
                const matchSev = (r.issues || []).some(i => i.severity === solutionFilter);
                if (!matchSev) return false;
            }
            if (search) {
                const q = search.toLowerCase();
                if (!`${r.name} ${r.parent} ${r.groupTypeLabel} ${r.path}`.toLowerCase().includes(q)) return false;
            }
            return true;
        });
    }, [solutionRows, solutionFilter, search]);

    const readyRows = useMemo(() => {
        return rows.filter(r => {
            if (r.skippedByUser) return false;
            if (!r.isGroupTableSupported || !r.kind || !r.collection) return false;
            if ((r.issues || []).some(i => i.severity === 'ERROR')) return false;
            if (existingSet[r.collection]?.has(String(r.name || '').trim().toLowerCase())) return false;
            return true;
        });
    }, [rows, existingSet]);

    const readyCounts = useMemo(() => {
        const c = {};
        readyRows.forEach(r => { c[r.collection] = (c[r.collection] || 0) + 1; });
        return c;
    }, [readyRows]);

    const filteredPreviewRows = useMemo(() => {
        return rows.filter(r => {
            if (typeFilter !== 'ALL') {
                if (typeFilter === 'READY' && !(readyRows.some(x => x.id === r.id))) return false;
                else if (typeFilter === 'ISSUES' && (r.issues || []).length === 0) return false;
                else if (typeFilter === 'EXISTS' && !r.alreadyExists) return false;
                else if (typeFilter !== 'READY' && typeFilter !== 'ISSUES' && typeFilter !== 'EXISTS' && r.targetCollection !== typeFilter) return false;
            }
            if (search) {
                const q = search.toLowerCase();
                if (!`${r.name} ${r.parent} ${r.groupTypeLabel} ${r.path}`.toLowerCase().includes(q)) return false;
            }
            return true;
        });
    }, [rows, typeFilter, search, readyRows]);

    const totalIssues = solutionRows.length + systemErrors.length;
    const errorCount = systemErrors.length + solutionRows.filter(r => (r.issues || []).some(i => i.severity === 'ERROR')).length;
    const existingCount = rows.filter(r => r.alreadyExists).length;
    const nonGroupCount = rows.filter(r => r.targetCollection === 'non_group_collection').length;

    const handleImport = async () => {
        if (readyRows.length === 0) return;
        setIsImporting(true);
        setResult(null);
        try {
            // Order parent groups before child sub-groups
            const payload = readyRows
                .slice()
                .sort((a, b) => (a.depth - b.depth) || a.name.localeCompare(b.name))
                .map(r => ({
                    name: r.name,
                    parent: r.parent || r.treeRoot || 'Primary',
                    treeRoot: r.treeRoot || r.parent || 'Primary',
                    kind: r.kind,
                    collection: r.collection,
                    groupLabel: r.groupTypeLabel
                }));

            const res = await bulkImportMasters(payload, { user, dataOwnerId, effectiveName });
            setResult(res);
            if (showToast) {
                showToast({
                    type: res.totalCreated > 0 ? 'success' : 'info',
                    title: 'Groups Imported',
                    message: `${res.totalCreated} group(s) created · ${res.totalSkipped} already existed.`
                });
            }
        } catch (err) {
            console.error('[MasterGroupsImport] Import error:', err);
            setSystemErrors(prev => [
                {
                    id: `IMP_${Date.now()}`,
                    code: 'IMPORT_ERROR',
                    severity: 'ERROR',
                    message: `Import failed while saving groups: ${err.message}`
                },
                ...prev
            ]);
            setActiveTab('solution');
            if (showToast) {
                showToast({
                    type: 'error',
                    title: 'Import Failed',
                    message: 'Error details added to Solution Centre.'
                });
            }
        } finally {
            setIsImporting(false);
        }
    };

    const handleRollback = async () => {
        if (!result?.batchImportId) return;
        if (!confirm('Undo this groups import? Every group created by this batch will be deleted.')) return;
        try {
            const res = await rollbackBatchImport(result.batchImportId, { user, dataOwnerId, effectiveName });
            setResult(null);
            if (showToast) showToast({ type: 'success', title: 'Import Undone', message: `${res.deletedCount} group(s) removed.` });
        } catch (err) {
            setSystemErrors(prev => [
                {
                    id: `RB_${Date.now()}`,
                    code: 'ROLLBACK_ERROR',
                    severity: 'ERROR',
                    message: `Undo failed: ${err.message}`
                },
                ...prev
            ]);
            setActiveTab('solution');
        }
    };

    if (!isOpen) return null;

    const tabs = [
        { id: 'upload', label: '1. Upload & Group Preview', icon: UploadCloud },
        { id: 'solution', label: '2. Solution Centre', icon: AlertTriangle, badge: totalIssues, badgeColor: errorCount > 0 ? 'bg-rose-500 text-white' : 'bg-amber-500 text-slate-950' },
        { id: 'ready', label: '3. Ready to Import', icon: CheckCircle2, badge: readyRows.length, badgeColor: 'bg-emerald-500 text-slate-950' },
        { id: 'help', label: 'Instructions', icon: HelpCircle }
    ];

    const accentIcon = isStock
        ? 'bg-cyan-500/10 border border-cyan-500/20 text-cyan-300'
        : 'bg-purple-500/10 border border-purple-500/20 text-purple-300';

    return (
        <div className="fixed inset-0 z-[100] bg-gradient-to-br from-[#090d16] via-[#0f172a] to-[#090d16] text-white font-sans flex flex-col">
            {/* HEADER */}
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
                        <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${accentIcon}`}>
                            {isStock ? <Boxes size={22} /> : <FolderTree size={22} />}
                        </div>
                        <div>
                            <h1 className="text-base font-bold tracking-tight">
                                {isStock ? 'IMPORT STOCK MASTER GROUPS FROM XML' : 'IMPORT ACCOUNT MASTER GROUPS FROM XML'}
                            </h1>
                            <p className="text-[11px] text-slate-400 mt-0.5">
                                {isStock
                                    ? 'Preview parent-child stock groups, fix errors in Solution Centre, then save to stock_groups'
                                    : 'Preview each Tally group type & target collection before importing, fix errors in Solution Centre'}
                            </p>
                        </div>
                    </div>
                </div>
                <div className="flex items-center gap-3">
                    {fileName && (
                        <div className="hidden lg:flex items-center gap-2 px-3 py-1 rounded-xl bg-white/5 border border-white/10 text-xs font-mono text-emerald-300">
                            <FileText size={14} /> {fileName}
                        </div>
                    )}
                    <button onClick={onClose} className="text-slate-400 hover:text-white"><X size={20} /></button>
                </div>
            </div>

            {/* TABS */}
            <div className="px-6 pt-3 pb-0 bg-black/20 border-b border-white/5 flex items-center gap-2 overflow-x-auto shrink-0">
                {tabs.map(t => {
                    const Icon = t.icon;
                    const active = activeTab === t.id;
                    return (
                        <button
                            key={t.id}
                            onClick={() => setActiveTab(t.id)}
                            className={`px-4 py-2.5 rounded-t-xl text-[11px] font-black uppercase tracking-wide flex items-center gap-2 whitespace-nowrap transition-all ${active ? 'bg-white/10 text-white border-x border-t border-white/20' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                        >
                            <Icon size={13} />
                            {t.label}
                            {t.badge > 0 && (
                                <span className={`ml-1 px-1.5 py-0.5 rounded-full text-[9px] font-black ${t.badgeColor || 'bg-amber-500 text-slate-950'}`}>
                                    {t.badge}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>

            {/* BODY */}
            <div className="flex-1 overflow-y-auto p-6 md:p-8 space-y-6">
                {/* ---------------- TAB 1: UPLOAD & GROUP TYPE PREVIEW ---------------- */}
                {activeTab === 'upload' && (
                    <>
                        <div className="rounded-2xl bg-gradient-to-r from-purple-950/30 via-slate-900/60 to-cyan-950/30 border border-white/10 p-6">
                            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 text-[10px] font-black uppercase tracking-wider mb-2">
                                <Sparkles size={12} /> Pre-Import Group Mapping &amp; Validation
                            </div>
                            <h2 className="text-xl font-bold tracking-tight">
                                {isStock
                                    ? 'Import Tally Stock Groups before Stock Items'
                                    : 'Import Tally Account / Ledger Groups before Ledgers'}
                            </h2>
                            <p className="text-xs text-slate-400 max-w-3xl mt-1">
                                {isStock
                                    ? 'Every <STOCKGROUP> is mapped under its parent hierarchy (Primary → Parent → Sub-Group). Review the full mapping table below before importing. Any missing parent or circular loop goes to the Solution Centre.'
                                    : 'Every <GROUP> is classified by its Tally primary group ancestry so you can see exactly which type it is and which AccPro collection (party_groups or expense_groups) it will save into — before importing. Any unmapped group, missing parent, circular loop, or import error goes to the Solution Centre.'}
                            </p>
                        </div>

                        <div
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files?.[0]) handleFile(e.dataTransfer.files[0]); }}
                            className="border-2 border-dashed border-white/10 hover:border-emerald-500/50 rounded-3xl p-8 bg-white/[0.02] flex flex-col items-center text-center transition-all cursor-pointer"
                            onClick={() => document.getElementById(`groups-file-input-${mode}`)?.click()}
                        >
                            <input
                                id={`groups-file-input-${mode}`}
                                type="file"
                                accept=".xml"
                                className="hidden"
                                onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); e.target.value = ''; }}
                            />
                            <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-300 mb-3">
                                {isParsing ? <RefreshCw className="animate-spin" size={26} /> : <UploadCloud size={28} />}
                            </div>
                            <h3 className="text-sm font-bold mb-1">
                                {isParsing ? 'Analyzing groups & hierarchy…' : 'Click to browse or drop the Tally XML'}
                            </h3>
                            <p className="text-xs text-slate-400">
                                {isStock ? 'Stock Groups export, Stock Masters export, or All Masters XML · .xml only' : 'Account Groups export, Ledger Masters export, or All Masters XML · .xml only'}
                            </p>
                        </div>

                        {rows.length > 0 && (
                            <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 space-y-4">
                                {/* KPI Summary */}
                                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                                    <div className="rounded-xl bg-white/5 border border-white/10 p-3">
                                        <div className="text-[10px] uppercase font-black text-slate-400">Total Found</div>
                                        <div className="text-2xl font-black text-white">{rows.length}</div>
                                        {meta?.duplicateCount > 0 && (
                                            <div className="text-[10px] text-amber-300">{meta.duplicateCount} duplicate skipped</div>
                                        )}
                                    </div>
                                    <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/20 p-3">
                                        <div className="text-[10px] uppercase font-black text-emerald-300">Ready to Save</div>
                                        <div className="text-2xl font-black text-emerald-300">{readyRows.length}</div>
                                        <div className="text-[10px] text-emerald-200/70">Mapped &amp; valid</div>
                                    </div>
                                    <div className="rounded-xl bg-amber-500/10 border border-amber-500/20 p-3">
                                        <div className="text-[10px] uppercase font-black text-amber-300">Solution Centre</div>
                                        <div className="text-2xl font-black text-amber-300">{totalIssues}</div>
                                        <div className="text-[10px] text-amber-200/70">{errorCount} error(s)</div>
                                    </div>
                                    <div className="rounded-xl bg-cyan-500/10 border border-cyan-500/20 p-3">
                                        <div className="text-[10px] uppercase font-black text-cyan-300">Already Exists</div>
                                        <div className="text-2xl font-black text-cyan-300">{existingCount}</div>
                                        <div className="text-[10px] text-cyan-200/70">Will be skipped</div>
                                    </div>
                                    {!isStock && (
                                        <div className="rounded-xl bg-slate-500/10 border border-slate-500/20 p-3">
                                            <div className="text-[10px] uppercase font-black text-slate-300">Direct Ledger Types</div>
                                            <div className="text-2xl font-black text-slate-200">{nonGroupCount}</div>
                                            <div className="text-[10px] text-slate-400">No group table needed</div>
                                        </div>
                                    )}
                                </div>

                                {/* Action bar */}
                                <div className="flex flex-wrap items-center gap-3">
                                    {totalIssues > 0 && (
                                        <button
                                            onClick={() => setActiveTab('solution')}
                                            className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase tracking-wider flex items-center gap-2"
                                        >
                                            <AlertTriangle size={14} /> Open Solution Centre ({totalIssues})
                                        </button>
                                    )}
                                    <button
                                        onClick={() => setActiveTab('ready')}
                                        disabled={readyRows.length === 0}
                                        className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-black text-xs uppercase tracking-wider flex items-center gap-2"
                                    >
                                        <ShieldCheck size={14} /> Review &amp; Import {readyRows.length} Group(s)
                                    </button>
                                </div>

                                {/* Search & filter */}
                                <div className="flex flex-wrap items-center gap-2">
                                    <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-black/40 border border-white/10 flex-1 min-w-[200px]">
                                        <Search size={13} className="text-slate-400" />
                                        <input
                                            value={search}
                                            onChange={(e) => setSearch(e.target.value)}
                                            placeholder="Search group name, parent or type…"
                                            className="bg-transparent text-xs text-white w-full focus:outline-none"
                                        />
                                    </div>
                                    <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-black/40 border border-white/10">
                                        <Filter size={13} className="text-slate-400" />
                                        <select
                                            value={typeFilter}
                                            onChange={(e) => setTypeFilter(e.target.value)}
                                            className="bg-transparent text-xs text-white focus:outline-none"
                                        >
                                            <option value="ALL" className="bg-slate-900">All groups ({rows.length})</option>
                                            <option value="READY" className="bg-slate-900">Ready to Import ({readyRows.length})</option>
                                            <option value="ISSUES" className="bg-slate-900">Needs Attention ({solutionRows.length})</option>
                                            <option value="EXISTS" className="bg-slate-900">Already Exists ({existingCount})</option>
                                            {!isStock && <option value="party_groups" className="bg-slate-900">Customer / Supplier Groups</option>}
                                            {!isStock && <option value="expense_groups" className="bg-slate-900">Expense Groups</option>}
                                            {!isStock && <option value="non_group_collection" className="bg-slate-900">Direct Ledger Types</option>}
                                        </select>
                                    </div>
                                </div>

                                {/* Pre-Import Group Mapping Table */}
                                <div className="max-h-[420px] overflow-y-auto rounded-xl border border-white/10">
                                    <table className="w-full text-left text-xs">
                                        <thead className="sticky top-0 bg-slate-900 text-slate-400 uppercase text-[10px] z-10">
                                            <tr>
                                                <th className="py-2.5 px-3">Group Name &amp; Hierarchy</th>
                                                <th className="py-2.5 px-3">Tally Parent</th>
                                                <th className="py-2.5 px-3">Detected Group Type</th>
                                                <th className="py-2.5 px-3">Will Save In (Target Type)</th>
                                                <th className="py-2.5 px-3 text-right">Status</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-white/5">
                                            {filteredPreviewRows.slice(0, 400).map(r => {
                                                const hasErr = (r.issues || []).some(i => i.severity === 'ERROR');
                                                const hasWarn = (r.issues || []).some(i => i.severity === 'WARNING');
                                                const isReady = readyRows.some(x => x.id === r.id);
                                                return (
                                                    <tr key={r.id} className={hasErr ? 'bg-rose-500/5 hover:bg-rose-500/10' : hasWarn ? 'bg-amber-500/5 hover:bg-amber-500/10' : 'hover:bg-white/[0.03]'}>
                                                        <td className="py-2 px-3">
                                                            <div className="font-semibold text-white">{r.name}</div>
                                                            {r.path && r.path !== r.name && (
                                                                <div className="text-[10px] text-slate-500 mt-0.5">{r.path}</div>
                                                            )}
                                                        </td>
                                                        <td className="py-2 px-3 text-slate-300">{r.parent || 'Primary'}</td>
                                                        <td className="py-2 px-3">
                                                            <span className="text-slate-200 font-medium">{r.groupTypeLabel}</span>
                                                            {r.detectedPrimary && r.detectedPrimary !== r.groupTypeLabel && (
                                                                <div className="text-[10px] text-slate-500">Root: {r.detectedPrimary}</div>
                                                            )}
                                                        </td>
                                                        <td className="py-2 px-3">
                                                            {isStock ? (
                                                                <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold border ${TARGET_BADGE.stock_groups}`}>
                                                                    {TARGET_SHORT.stock_groups}
                                                                </span>
                                                            ) : (
                                                                <select
                                                                    value={r.skippedByUser ? 'skip' : r.targetCollection}
                                                                    onChange={(e) => handleChangeTarget(r.id, e.target.value)}
                                                                    className={`px-2 py-1 rounded-lg text-[10px] font-bold border bg-slate-900 focus:outline-none ${TARGET_BADGE[r.skippedByUser ? 'skip' : r.targetCollection] || TARGET_BADGE.skip}`}
                                                                >
                                                                    <option value="party_groups" className="bg-slate-900 text-emerald-300">Customer / Supplier → party_groups</option>
                                                                    <option value="expense_groups" className="bg-slate-900 text-amber-300">Expense → expense_groups</option>
                                                                    <option value="non_group_collection" className="bg-slate-900 text-slate-300">No separate group table</option>
                                                                    <option value="skip" className="bg-slate-900 text-rose-300">Skip</option>
                                                                </select>
                                                            )}
                                                        </td>
                                                        <td className="py-2 px-3 text-right whitespace-nowrap">
                                                            {r.skippedByUser ? (
                                                                <span className="px-2 py-0.5 rounded text-[9px] font-black uppercase bg-slate-500/20 text-slate-400">Skipped</span>
                                                            ) : hasErr ? (
                                                                <button
                                                                    onClick={() => setActiveTab('solution')}
                                                                    className="px-2 py-0.5 rounded text-[9px] font-black uppercase bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30"
                                                                >
                                                                    Error · Fix
                                                                </button>
                                                            ) : hasWarn ? (
                                                                <button
                                                                    onClick={() => setActiveTab('solution')}
                                                                    className="px-2 py-0.5 rounded text-[9px] font-black uppercase bg-amber-500/20 text-amber-300 border border-amber-500/40 hover:bg-amber-500/30"
                                                                >
                                                                    Warning · Review
                                                                </button>
                                                            ) : r.alreadyExists ? (
                                                                <span className="px-2 py-0.5 rounded text-[9px] font-black uppercase bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">Exists</span>
                                                            ) : isReady ? (
                                                                <span className="px-2 py-0.5 rounded text-[9px] font-black uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">Ready</span>
                                                            ) : (
                                                                <span className="px-2 py-0.5 rounded text-[9px] font-black uppercase bg-white/5 text-slate-400 border border-white/10">Info</span>
                                                            )}
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                                {filteredPreviewRows.length > 400 && (
                                    <p className="text-[11px] text-slate-500">Showing first 400 of {filteredPreviewRows.length} rows — all valid groups will be imported.</p>
                                )}
                            </div>
                        )}
                    </>
                )}

                {/* ---------------- TAB 2: SOLUTION CENTRE ---------------- */}
                {activeTab === 'solution' && (
                    <div className="space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                                <h2 className="text-lg font-bold flex items-center gap-2">
                                    <AlertTriangle size={18} className="text-amber-400" />
                                    Solution Centre: {totalIssues} Issue(s)
                                </h2>
                                <p className="text-xs text-slate-400 mt-0.5">
                                    Fix unmapped group types, missing parent groups, circular loops, or XML/import errors before saving.
                                </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <select
                                    value={solutionFilter}
                                    onChange={(e) => setSolutionFilter(e.target.value)}
                                    className="px-3 py-1.5 rounded-xl bg-black/40 border border-white/10 text-xs text-white focus:outline-none"
                                >
                                    <option value="ALL" className="bg-slate-900">All issues</option>
                                    <option value="ERROR" className="bg-slate-900">Errors only</option>
                                    <option value="WARNING" className="bg-slate-900">Warnings only</option>
                                </select>
                                {solutionRows.some(r => (r.issues || []).every(i => i.severity === 'WARNING')) && (
                                    <button
                                        onClick={handleAcceptAllWarnings}
                                        className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30 text-xs font-bold"
                                    >
                                        Accept All Warnings
                                    </button>
                                )}
                            </div>
                        </div>

                        {/* System / Parse / Save Errors */}
                        {systemErrors.length > 0 && (
                            <div className="space-y-2">
                                {systemErrors.map(err => (
                                    <div key={err.id} className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 flex items-start justify-between gap-3">
                                        <div className="flex items-start gap-2.5">
                                            <AlertTriangle size={16} className="text-rose-400 shrink-0 mt-0.5" />
                                            <div>
                                                <div className="text-xs font-black text-rose-300 uppercase tracking-wider">{err.code}</div>
                                                <div className="text-xs text-rose-100 mt-0.5">{err.message}</div>
                                            </div>
                                        </div>
                                        <button
                                            onClick={() => setSystemErrors(prev => prev.filter(x => x.id !== err.id))}
                                            className="text-rose-300 hover:text-white text-xs px-2 py-1 rounded-lg bg-white/5"
                                        >
                                            Dismiss
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}

                        {filteredSolutionRows.length === 0 && systemErrors.length === 0 ? (
                            <div className="rounded-2xl border border-emerald-500/20 bg-emerald-950/20 p-10 text-center space-y-2">
                                <CheckCircle2 size={32} className="text-emerald-400 mx-auto" />
                                <div className="text-sm font-bold text-emerald-300">All clear — no unresolved issues!</div>
                                <p className="text-xs text-slate-400">
                                    {readyRows.length > 0
                                        ? `${readyRows.length} group(s) are ready to import.`
                                        : 'Upload a Tally XML file to check its groups.'}
                                </p>
                                {readyRows.length > 0 && (
                                    <button
                                        onClick={() => setActiveTab('ready')}
                                        className="mt-2 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs uppercase"
                                    >
                                        Go to Ready to Import
                                    </button>
                                )}
                            </div>
                        ) : (
                            <div className="space-y-3">
                                {filteredSolutionRows.map(r => {
                                    const hasErr = (r.issues || []).some(i => i.severity === 'ERROR');
                                    return (
                                        <div key={r.id} className={`rounded-2xl border p-4 space-y-3 ${hasErr ? 'border-rose-500/30 bg-rose-500/5' : 'border-amber-500/30 bg-amber-500/5'}`}>
                                            <div className="flex flex-wrap items-start justify-between gap-2">
                                                <div>
                                                    <div className="flex items-center gap-2">
                                                        <span className="font-bold text-white text-sm">{r.name}</span>
                                                        <span className="text-[10px] px-2 py-0.5 rounded bg-white/10 text-slate-300">
                                                            Parent: {r.parent || 'Primary'}
                                                        </span>
                                                        <span className="text-[10px] px-2 py-0.5 rounded bg-white/5 text-slate-400">
                                                            Detected: {r.groupTypeLabel}
                                                        </span>
                                                    </div>
                                                    <div className="mt-1.5 space-y-1">
                                                        {(r.issues || []).map((iss, idx) => (
                                                            <div key={idx} className={`text-xs flex items-center gap-1.5 ${iss.severity === 'ERROR' ? 'text-rose-300' : 'text-amber-300'}`}>
                                                                <span className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${iss.severity === 'ERROR' ? 'bg-rose-500/20' : 'bg-amber-500/20'}`}>
                                                                    {iss.severity}
                                                                </span>
                                                                <span>{iss.message}</span>
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <button
                                                        onClick={() => handleToggleSkip(r.id)}
                                                        className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 text-[11px] font-bold flex items-center gap-1"
                                                    >
                                                        <SkipForward size={12} /> Skip
                                                    </button>
                                                    <button
                                                        onClick={() => handleResetRow(r.id)}
                                                        className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-400 text-[11px] flex items-center gap-1"
                                                        title="Reset to original parent"
                                                    >
                                                        <RotateCcw size={12} />
                                                    </button>
                                                </div>
                                            </div>

                                            <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-white/10 text-xs">
                                                {/* Fix Parent */}
                                                <label className="flex items-center gap-2 text-slate-300">
                                                    <span className="text-[10px] uppercase font-bold text-slate-400">Set Parent:</span>
                                                    <select
                                                        value={r.parent || 'Primary'}
                                                        onChange={(e) => handleChangeParent(r.id, e.target.value)}
                                                        className="px-2.5 py-1 rounded-lg bg-slate-900 border border-white/15 text-xs text-white focus:outline-none focus:border-emerald-500 max-w-[240px]"
                                                    >
                                                        {!parentOptions.includes(r.parent) && r.parent && (
                                                            <option value={r.parent}>{r.parent} (missing)</option>
                                                        )}
                                                        {parentOptions.filter(p => p !== r.name).map(p => (
                                                            <option key={p} value={p}>{p}</option>
                                                        ))}
                                                    </select>
                                                </label>

                                                {/* Fix Target Collection (for account groups) */}
                                                {!isStock && (
                                                    <label className="flex items-center gap-2 text-slate-300">
                                                        <span className="text-[10px] uppercase font-bold text-slate-400">Save In Type:</span>
                                                        <select
                                                            value={r.targetCollection}
                                                            onChange={(e) => handleChangeTarget(r.id, e.target.value)}
                                                            className="px-2.5 py-1 rounded-lg bg-slate-900 border border-white/15 text-xs text-white focus:outline-none focus:border-emerald-500"
                                                        >
                                                            <option value="party_groups">Customer / Supplier Group (party_groups)</option>
                                                            <option value="expense_groups">Expense Group (expense_groups)</option>
                                                            <option value="non_group_collection">Direct Ledger Type (no group table)</option>
                                                            <option value="skip">Skip this group</option>
                                                        </select>
                                                    </label>
                                                )}

                                                {/* Quick Keep As-Is for warning-only */}
                                                {(r.issues || []).every(i => i.severity === 'WARNING') && (
                                                    <button
                                                        onClick={() => setRows(prev => prev.map(x => x.id === r.id ? { ...x, issues: [] } : x))}
                                                        className="ml-auto px-3 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 text-[11px] font-bold"
                                                    >
                                                        Keep as-is &amp; Approve
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}

                {/* ---------------- TAB 3: READY TO IMPORT ---------------- */}
                {activeTab === 'ready' && (
                    <div className="space-y-4">
                        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 flex flex-wrap items-center justify-between gap-4">
                            <div>
                                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                                    <CheckCircle2 size={18} className="text-emerald-400" />
                                    {readyRows.length} Group(s) Ready to Save
                                </h2>
                                <div className="flex flex-wrap gap-2 mt-2">
                                    {Object.entries(readyCounts).map(([coll, n]) => (
                                        <span key={coll} className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold ${TARGET_BADGE[coll] || 'bg-white/5 text-slate-300 border-white/10'}`}>
                                            {TARGET_LABEL[coll] || coll}: <b>{n}</b>
                                        </span>
                                    ))}
                                </div>
                            </div>
                            <button
                                onClick={handleImport}
                                disabled={isImporting || readyRows.length === 0}
                                className="px-6 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-black text-xs uppercase tracking-wider flex items-center gap-2"
                            >
                                {isImporting ? <RefreshCw className="animate-spin" size={15} /> : <ShieldCheck size={15} />}
                                {isImporting ? 'Saving groups…' : `Import ${readyRows.length} Group(s)`}
                            </button>
                        </div>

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
                                            {TARGET_LABEL[coll] || coll}: <b className="text-emerald-300">{s.created}</b> created · {s.skipped} skipped
                                        </span>
                                    ))}
                                </div>
                            </div>
                        )}

                        {readyRows.length > 0 && (
                            <div className="max-h-[420px] overflow-y-auto rounded-xl border border-white/10">
                                <table className="w-full text-left text-xs">
                                    <thead className="sticky top-0 bg-slate-900 text-slate-400 uppercase text-[10px]">
                                        <tr>
                                            <th className="py-2 px-3">Order</th>
                                            <th className="py-2 px-3">Group Name</th>
                                            <th className="py-2 px-3">Parent Group</th>
                                            <th className="py-2 px-3">Group Type</th>
                                            <th className="py-2 px-3">Saves To</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-white/5">
                                        {readyRows.slice(0, 400).map((r, idx) => (
                                            <tr key={r.id} className="hover:bg-white/[0.03]">
                                                <td className="py-1.5 px-3 text-slate-500 font-mono">{idx + 1}</td>
                                                <td className="py-1.5 px-3 font-semibold text-white">{r.name}</td>
                                                <td className="py-1.5 px-3 text-slate-300">{r.parent || 'Primary'}</td>
                                                <td className="py-1.5 px-3 text-slate-300">{r.groupTypeLabel}</td>
                                                <td className="py-1.5 px-3">
                                                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${TARGET_BADGE[r.collection] || ''}`}>
                                                        {r.collection}
                                                    </span>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                )}

                {/* ---------------- TAB 4: INSTRUCTIONS ---------------- */}
                {activeTab === 'help' && (
                    <div className="rounded-2xl border border-white/10 bg-black/30 p-6 space-y-4 text-xs text-slate-300">
                        <h3 className="text-base font-bold text-white flex items-center gap-2">
                            <FileText size={16} className="text-emerald-400" />
                            How to export {isStock ? 'Stock Groups' : 'Account Groups'} from Tally
                        </h3>
                        <ol className="space-y-2 list-decimal list-inside">
                            <li>Open Tally ERP 9 / Prime → <b className="text-white">Display More Reports</b> → <b className="text-white">List of Accounts</b>.</li>
                            <li>
                                {isStock
                                    ? <>Choose <b className="text-white">Stock Groups</b> (or <b className="text-white">All Inventory Masters</b>).</>
                                    : <>Choose <b className="text-white">Groups</b> (or <b className="text-white">All Masters</b>).</>}
                            </li>
                            <li>Press <b className="text-white">E: Export</b> (or <b className="text-white">Ctrl + E</b>).</li>
                            <li>Set Format to <b className="text-amber-300">XML (Data Interchange)</b>.</li>
                            <li>Set Include dependent masters to <b className="text-emerald-300">Yes</b> so every parent chain is preserved.</li>
                            <li>Upload the exported <span className="font-mono text-cyan-300">.xml</span> file here, inspect the group type mapping preview, fix any errors in the <b className="text-amber-300">Solution Centre</b>, then import.</li>
                            <li>After importing groups, open <b className="text-white">{isStock ? 'Import Masters of Stock from XML' : 'Import Masters of Accounts from XML'}</b> — every master will link cleanly under its parent group.</li>
                        </ol>
                    </div>
                )}
            </div>

            <div className="h-10 bg-black/40 border-t border-white/5 px-6 flex items-center justify-between text-[10px] text-slate-500 shrink-0">
                <div className="flex items-center gap-2">
                    <Clock size={11} />
                    <span>Tally Group Master Import · Solution Centre active · deduplicated</span>
                </div>
                <div>{isStock ? 'Stock Groups → stock_groups' : 'Account Groups → party_groups / expense_groups'}</div>
            </div>
        </div>
    );
}
