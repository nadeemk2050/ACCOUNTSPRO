import React, { useState } from 'react';
import {
    X, ArrowLeft, UploadCloud, FileText, RefreshCw, CheckCircle2, Boxes,
    Users, Sparkles, ShieldCheck, Clock, AlertTriangle
} from 'lucide-react';
import {
    parseLedgerMastersXml,
    parseStockMastersXml,
    parseAccountGroupsXml,
    parseStockGroupsXml,
    bulkImportMasters,
    rollbackBatchImport,
    readXmlFileText
} from './utils/excelImportEngine';

const COLLECTION_LABEL = {
    parties: 'Parties (Customer / Supplier)',
    accounts: 'Cash & Bank Accounts',
    expenses: 'Expenses',
    direct_expenses: 'Direct Expenses',
    income_accounts: 'Income Accounts',
    capital_accounts: 'Capital Accounts',
    asset_accounts: 'Fixed Assets',
    products: 'Stock Items',
    party_groups: 'Customer / Supplier Groups',
    expense_groups: 'Expense Groups',
    stock_groups: 'Stock Groups',
    units: 'Units of Measure'
};

/**
 * Tally master importer — "Masters of Accounts" (ledgers) and "Masters of Stock" (stock items).
 */
/**
 * Step-by-step Tally ERP 9 / Prime export guide.
 * Written from real 6.5.x menu labels; alternatives given where Tally builds differ.
 */
function TallyExportGuide({ isStock }) {
    const step = (n, text) => (
        <li key={n} className="flex gap-2">
            <span className="shrink-0 w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-black flex items-center justify-center">{n}</span>
            <span>{text}</span>
        </li>
    );

    return (
        <div className="rounded-2xl border border-white/10 bg-black/30 p-5 md:p-6 space-y-5 text-xs text-slate-300">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
                <FileText size={16} className="text-emerald-400" />
                How to export this file from Tally
            </div>

            {/* STOCK */}
            <div className={`rounded-xl border p-4 space-y-2 ${isStock ? 'border-cyan-500/40 bg-cyan-500/5' : 'border-white/10 bg-white/[0.02]'}`}>
                <div className="font-black text-cyan-300 uppercase tracking-wider text-[11px]">A · Stock Masters (items + groups + units)</div>
                <ol className="space-y-1.5 list-none">
                    {step(1, <>Gateway of Tally → <b className="text-white">Display More Reports</b> → <b className="text-white">List of Accounts</b>.</>)}
                    {step(2, <>Open the <b className="text-white">Items</b> tab (List of Stock Items). If your build shows it separately: <b className="text-white">Display More Reports → Statements of Inventory → List of Stock Items</b>.</>)}
                    {step(3, <>Press <b className="text-white">E: Export</b> (or <b className="text-white">Ctrl + E</b>).</>)}
                    {step(4, <>Format → <b className="text-amber-300">XML (Data Interchange)</b>. Never choose Excel / ASCII — this importer reads XML only.</>)}
                    {step(5, <>Type of Masters → <b className="text-white">Stock Items</b> (use <b className="text-white">All Inventory Masters</b> to get stock groups + units in the same file).</>)}
                    {step(6, <>Include dependent masters → <b className="text-emerald-300">Yes</b> — required, otherwise the groups/units are missing and items land under “Primary”.</>)}
                    {step(7, <>Language → <b className="text-white">Default (All Languages)</b>.</>)}
                    {step(8, <>Export Location → <b className="text-white">Desktop</b> or <b className="text-white">Documents</b> (avoid Program Files — Windows may block the write). Output file name e.g. <span className="font-mono text-cyan-300">stock_master.xml</span>.</>)}
                    {step(9, <>Press <b className="text-white">Enter</b> on “Open Exported Folder” only after the export finishes, then upload that file in <b>Import Masters of Stock from XML</b>.</>)}
                </ol>
            </div>

            {/* ACCOUNTS */}
            <div className={`rounded-xl border p-4 space-y-2 ${!isStock ? 'border-emerald-500/40 bg-emerald-500/5' : 'border-white/10 bg-white/[0.02]'}`}>
                <div className="font-black text-emerald-300 uppercase tracking-wider text-[11px]">B · Accounts / Ledger Masters (groups + ledgers)</div>
                <ol className="space-y-1.5 list-none">
                    {step(1, <>Same screen → <b className="text-white">Ledgers</b> list (from List of Accounts).</>)}
                    {step(2, <>Press <b className="text-white">E: Export</b> → Format <b className="text-amber-300">XML (Data Interchange)</b>.</>)}
                    {step(3, <>Type of Masters → <b className="text-white">Ledgers</b> · Include dependent masters → <b className="text-emerald-300">Yes</b> (this is what brings the <span className="font-mono">&lt;GROUP&gt;</span> records so ledgers file under the right group).</>)}
                    {step(4, <>Output file name e.g. <span className="font-mono text-emerald-300">account_master.xml</span> → upload in <b>Import Masters of Accounts from XML</b>.</>)}
                </ol>
            </div>

            {/* ALL MASTERS */}
            <div className="rounded-xl border border-purple-500/30 bg-purple-500/5 p-4 space-y-2">
                <div className="font-black text-purple-300 uppercase tracking-wider text-[11px]">C · Everything in one file (recommended)</div>
                <p>Type of Masters → <b className="text-white">All Masters</b> · Include dependent masters → <b className="text-emerald-300">Yes</b>. One file (e.g. <span className="font-mono">Master.xml</span>) works in <b>both</b> the Accounts and the Stock importer.</p>
            </div>

            {/* SETTINGS TABLE */}
            <div className="space-y-2">
                <div className="font-black text-white uppercase tracking-wider text-[11px]">Settings that actually matter</div>
                <div className="overflow-x-auto rounded-xl border border-white/10">
                    <table className="w-full text-left text-[11px]">
                        <thead className="bg-white/5 text-slate-400 uppercase text-[10px]">
                            <tr>
                                <th className="py-2 px-3">Option</th>
                                <th className="py-2 px-3">Must be</th>
                                <th className="py-2 px-3">Why</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5">
                            <tr><td className="py-1.5 px-3">Format</td><td className="py-1.5 px-3 text-amber-300 font-bold">XML (Data Interchange)</td><td className="py-1.5 px-3 text-slate-400">Excel/ASCII exports cannot be read.</td></tr>
                            <tr><td className="py-1.5 px-3">Include dependent masters</td><td className="py-1.5 px-3 text-emerald-300 font-bold">Yes</td><td className="py-1.5 px-3 text-slate-400">Adds the &lt;GROUP&gt; / &lt;STOCKGROUP&gt; / &lt;UNIT&gt; records.</td></tr>
                            <tr><td className="py-1.5 px-3">Export Closing Balances as Opening</td><td className="py-1.5 px-3 text-emerald-300 font-bold">No</td><td className="py-1.5 px-3 text-slate-400">Yes doubles your opening stock/balances.</td></tr>
                            <tr><td className="py-1.5 px-3">Language</td><td className="py-1.5 px-3 text-slate-200">Default (All Languages)</td><td className="py-1.5 px-3 text-slate-400">Avoids translated field names.</td></tr>
                            <tr><td className="py-1.5 px-3">Export Location</td><td className="py-1.5 px-3 text-slate-200">Desktop / Documents</td><td className="py-1.5 px-3 text-slate-400">Program Files needs admin rights.</td></tr>
                        </tbody>
                    </table>
                </div>
            </div>

            {/* VERIFY block removed per user request to keep the guide short and clear */}

            <div className="text-[11px] text-slate-500">
                Tip: the period selected on the report does not limit masters — but always export <b className="text-slate-300">all</b> items/ledgers, not a filtered/grouped view, otherwise only the visible rows are written.
            </div>
        </div>
    );
}

export default function ImportMastersXmlModal({
    isOpen,
    onClose,
    onBack,
    mode = 'accounts', // 'accounts' | 'stock' | 'account_groups' | 'stock_groups'
    user,
    dataOwnerId,
    effectiveName = 'Admin',
    currencySymbol = 'AED',
    showToast
}) {
    const isStock = mode === 'stock';
    const isAccountGroups = mode === 'account_groups';
    const isStockGroups = mode === 'stock_groups';
    const isGroupMode = isAccountGroups || isStockGroups;
    const [fileName, setFileName] = useState('');
    const [isParsing, setIsParsing] = useState(false);
    const [isImporting, setIsImporting] = useState(false);
    const [parsed, setParsed] = useState(null);
    const [result, setResult] = useState(null);
    const [search, setSearch] = useState('');
    const [showHelp, setShowHelp] = useState(false);
    const [solutionFilter, setSolutionFilter] = useState('ALL'); // 'ALL' | 'ISSUES' | 'READY'
    const [importErrors, setImportErrors] = useState([]);

    const modalTitle = isAccountGroups
        ? 'IMPORT ACCOUNT MASTER GROUPS (XML)'
        : isStockGroups
            ? 'IMPORT STOCK MASTER GROUPS (XML)'
            : isStock
                ? 'IMPORT MASTERS OF STOCK FROM XML'
                : 'IMPORT MASTERS OF ACCOUNTS FROM XML';

    const modalSubtitle = isAccountGroups
        ? 'Preview every Tally account group, verify its target AccPro type & resolve issues before importing'
        : isStockGroups
            ? 'Preview every Tally stock group and its parent hierarchy before importing'
            : isStock
                ? 'Creates stock items with group, unit and opening quantity'
                : 'Creates customers, suppliers, bank/cash, expense, income and capital ledgers';

    const handleFile = async (file) => {
        if (!file) return;
        if (!(file.name || '').toLowerCase().endsWith('.xml')) {
            alert('This section imports Tally XML only. Use the Backup / Restore tools for spreadsheets.');
            return;
        }
        setFileName(file.name);
        setIsParsing(true);
        setResult(null);
        setParsed(null);
        setImportErrors([]);
        setSolutionFilter('ALL');
        try {
            const text = await readXmlFileText(file);
            const p = isAccountGroups
                ? parseAccountGroupsXml(text)
                : isStockGroups
                    ? parseStockGroupsXml(text)
                    : isStock
                        ? parseStockMastersXml(text, { baseCurrencySymbol: currencySymbol })
                        : parseLedgerMastersXml(text, { baseCurrencySymbol: currencySymbol });
            setParsed(p);
            if (showToast) {
                showToast({
                    type: p.issueCount > 0 ? 'info' : 'success',
                    title: isGroupMode ? 'Groups Detected' : 'Masters Detected',
                    message: isGroupMode
                        ? `${p.total} group(s) found · ${p.readyCount} ready${p.issueCount > 0 ? ` · ${p.issueCount} need review in Solution Centre` : ''}.`
                        : `${p.total} master record(s) found in ${file.name}.`
                });
            }
        } catch (err) {
            console.error('[MastersImport] Parse error:', err);
            setImportErrors([{ name: file.name, message: err.message || 'Failed to read XML.' }]);
        } finally {
            setIsParsing(false);
        }
    };

    // Update a single group row inside preview (target collection, parent, or include checkbox)
    const updateGroupRow = (rowId, patch) => {
        setParsed(prev => {
            if (!prev) return prev;
            const nextMasters = prev.masters.map(m => {
                if (m.id !== rowId) return m;
                const updated = { ...m, ...patch };
                if (patch.saveTarget) {
                    updated.saveTarget = patch.saveTarget;
                    if (patch.saveTarget === 'party_groups') {
                        updated.collection = 'party_groups';
                        updated.kind = 'party_group';
                        updated.groupLabel = 'Customer / Supplier Group';
                        updated.include = true;
                    } else if (patch.saveTarget === 'indirect_expense_groups') {
                        updated.collection = 'expense_groups';
                        updated.kind = 'expense_group';
                        updated.groupLabel = 'Indirect Expenses';
                        updated.treeRoot = 'Indirect Expenses';
                        updated.include = true;
                    } else if (patch.saveTarget === 'direct_expense_groups' || patch.saveTarget === 'expense_groups') {
                        updated.collection = 'expense_groups';
                        updated.kind = 'expense_group';
                        updated.groupLabel = 'Direct Expenses';
                        updated.treeRoot = 'Direct Expenses';
                        updated.include = true;
                    } else if (patch.saveTarget === 'cash_bank_groups') {
                        updated.collection = 'skip';
                        updated.groupLabel = 'Cash & Bank Accounts';
                        updated.include = false;
                    } else if (patch.saveTarget === 'income_groups') {
                        updated.collection = 'skip';
                        updated.groupLabel = 'Income Accounts';
                        updated.include = false;
                    } else if (patch.saveTarget === 'capital_groups') {
                        updated.collection = 'skip';
                        updated.groupLabel = 'Capital Accounts';
                        updated.include = false;
                    } else if (patch.saveTarget === 'asset_groups') {
                        updated.collection = 'skip';
                        updated.groupLabel = 'Fixed Assets';
                        updated.include = false;
                    } else if (patch.saveTarget === 'stock_groups') {
                        updated.collection = 'stock_groups';
                        updated.kind = 'stock_group';
                        updated.groupLabel = 'Stock Group';
                        updated.include = true;
                    } else if (patch.saveTarget === 'skip') {
                        updated.collection = 'skip';
                        updated.include = false;
                    }
                } else if (patch.collection) {
                    if (patch.collection === 'party_groups') {
                        updated.saveTarget = 'party_groups';
                        updated.kind = 'party_group';
                        updated.groupLabel = 'Customer / Supplier Group';
                        updated.include = true;
                    } else if (patch.collection === 'expense_groups') {
                        updated.saveTarget = updated.saveTarget || 'indirect_expense_groups';
                        updated.kind = 'expense_group';
                        updated.groupLabel = updated.saveTarget === 'direct_expense_groups' ? 'Direct Expenses' : 'Indirect Expenses';
                        updated.include = true;
                    } else if (patch.collection === 'stock_groups') {
                        updated.saveTarget = 'stock_groups';
                        updated.kind = 'stock_group';
                        updated.groupLabel = 'Stock Group';
                        updated.include = true;
                    } else if (patch.collection === 'skip') {
                        updated.saveTarget = 'skip';
                        updated.include = false;
                    }
                }
                // Recalculate issue list after edits
                const remainingIssues = [];
                if (updated.collection === 'skip' && updated.issueType === 'unmapped_type') {
                    // User intentionally skipped unmapped type — keep as resolved info
                } else if (!updated.collection) {
                    remainingIssues.push('Choose a target group type.');
                }
                const parentChangedToPrimary = String(updated.parent || '').trim().toLowerCase() === 'primary';
                if (!parentChangedToPrimary && updated.originalParent !== updated.parent) {
                    // User manually edited the parent
                } else if (!parentChangedToPrimary && (m.issues || []).some(i => i.startsWith('Parent '))) {
                    remainingIssues.push(`Parent group "${updated.parent}" is not present in this XML file.`);
                }
                updated.issues = remainingIssues;
                updated.needsReview = remainingIssues.length > 0;
                return updated;
            });
            const counts = {};
            nextMasters.forEach(m => {
                if (m.include && m.collection && m.collection !== 'skip') {
                    counts[m.collection] = (counts[m.collection] || 0) + 1;
                }
            });
            return {
                ...prev,
                masters: nextMasters,
                counts,
                readyCount: nextMasters.filter(m => !m.needsReview && m.include && m.collection !== 'skip').length,
                issueCount: nextMasters.filter(m => m.needsReview).length
            };
        });
    };

    const applyBulkFix = (action) => {
        setParsed(prev => {
            if (!prev) return prev;
            const nextMasters = prev.masters.map(m => {
                if (action === 'fix_missing_parents' && (m.issues || []).some(i => i.startsWith('Parent '))) {
                    const remaining = (m.issues || []).filter(i => !i.startsWith('Parent '));
                    return { ...m, parent: 'Primary', issues: remaining, needsReview: remaining.length > 0 };
                }
                if (action === 'unmapped_to_party' && m.issueType === 'unmapped_type') {
                    const remaining = (m.issues || []).filter(i => i.startsWith('Parent '));
                    return { ...m, collection: 'party_groups', saveTarget: 'party_groups', kind: 'party_group', groupLabel: 'Customer / Supplier Group', include: true, issues: remaining, needsReview: remaining.length > 0 };
                }
                if (action === 'unmapped_to_indirect_expense' && m.issueType === 'unmapped_type') {
                    const remaining = (m.issues || []).filter(i => i.startsWith('Parent '));
                    return { ...m, collection: 'expense_groups', saveTarget: 'indirect_expense_groups', kind: 'expense_group', groupLabel: 'Indirect Expenses', treeRoot: 'Indirect Expenses', include: true, issues: remaining, needsReview: remaining.length > 0 };
                }
                if (action === 'skip_unmapped' && m.issueType === 'unmapped_type') {
                    return { ...m, collection: 'skip', saveTarget: 'skip', include: false, issues: [], needsReview: false };
                }
                return m;
            });
            const counts = {};
            nextMasters.forEach(m => {
                if (m.include && m.collection && m.collection !== 'skip') {
                    counts[m.collection] = (counts[m.collection] || 0) + 1;
                }
            });
            return {
                ...prev,
                masters: nextMasters,
                counts,
                readyCount: nextMasters.filter(m => !m.needsReview && m.include && m.collection !== 'skip').length,
                issueCount: nextMasters.filter(m => m.needsReview).length
            };
        });
    };

    const handleImport = async () => {
        if (!parsed) return;
        const payload = isGroupMode
            ? parsed.masters.filter(m => m.include && m.collection && m.collection !== 'skip')
            : parsed.masters;
        if (payload.length === 0) {
            setImportErrors([{ name: 'Selection', message: 'No groups are selected to import. Select at least one group and assign its target type.' }]);
            return;
        }
        setIsImporting(true);
        setResult(null);
        setImportErrors([]);
        try {
            const res = await bulkImportMasters(payload, { user, dataOwnerId, effectiveName });
            setResult(res);
            if (showToast) {
                showToast({
                    type: res.totalCreated > 0 ? 'success' : 'info',
                    title: isGroupMode ? 'Groups Imported' : 'Masters Imported',
                    message: `${res.totalCreated} created · ${res.totalSkipped} already existed.`
                });
            }
        } catch (err) {
            console.error('[MastersImport] Error:', err);
            setImportErrors([{ name: fileName || 'Import', message: err.message || 'Import failed.' }]);
        } finally {
            setIsImporting(false);
        }
    };

    const handleRollback = async () => {
        if (!result?.batchImportId) return;
        if (!confirm('Undo this masters import? Every master created by this batch will be deleted.')) return;
        try {
            const res = await rollbackBatchImport(result.batchImportId, { user, dataOwnerId, effectiveName });
            setResult(null);
            setParsed(null);
            if (showToast) showToast({ type: 'success', title: 'Import Undone', message: `${res.deletedCount} master(s) removed.` });
        } catch (err) {
            setImportErrors([{ name: 'Undo', message: err.message || 'Undo failed.' }]);
        }
    };

    if (!isOpen) return null;

    const baseRows = (parsed?.masters || []).filter(m => {
        const matchesSearch = !search || `${m.name} ${m.parent || m.group || ''} ${m.detectedType || ''}`.toLowerCase().includes(search.toLowerCase());
        if (!matchesSearch) return false;
        if (!isGroupMode) return true;
        if (solutionFilter === 'ISSUES') return m.needsReview;
        if (solutionFilter === 'READY') return !m.needsReview && m.include && m.collection !== 'skip';
        return true;
    });
    const rows = isGroupMode ? baseRows.slice(0, 500) : baseRows.slice(0, 300);

    const groupCount = (parsed?.masters || []).filter(m => String(m.kind || '').endsWith('_group')).length;
    const entryCount = (parsed?.masters || []).length - groupCount;
    const selectedToImportCount = isGroupMode
        ? (parsed?.masters || []).filter(m => m.include && m.collection && m.collection !== 'skip').length
        : (parsed?.total || 0);
    const unmappedCount = isGroupMode
        ? (parsed?.masters || []).filter(m => m.issueType === 'unmapped_type' && m.needsReview).length
        : 0;
    const missingParentCount = isGroupMode
        ? (parsed?.masters || []).filter(m => (m.issues || []).some(i => i.startsWith('Parent '))).length
        : 0;

    return (
        <div className="fixed inset-0 z-[100] bg-gradient-to-br from-[#090d16] via-[#0f172a] to-[#090d16] text-white font-sans flex flex-col">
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
                        <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${isStock || isStockGroups ? 'bg-cyan-500/10 border border-cyan-500/20 text-cyan-300' : isAccountGroups ? 'bg-amber-500/10 border border-amber-500/20 text-amber-300' : 'bg-emerald-500/10 border border-emerald-500/20 text-emerald-300'}`}>
                            {isStock || isStockGroups ? <Boxes size={22} /> : <Users size={22} />}
                        </div>
                        <div>
                            <h1 className="text-base font-bold tracking-tight">{modalTitle}</h1>
                            <p className="text-[11px] text-slate-400 mt-0.5">{modalSubtitle}</p>
                        </div>
                    </div>
                </div>
                <button onClick={onClose} className="text-slate-400 hover:text-white">
                    <X size={20} />
                </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 md:p-8 space-y-6">
                <div className={`rounded-2xl border p-6 ${isAccountGroups ? 'bg-gradient-to-r from-amber-950/35 via-slate-900/60 to-amber-950/25 border-amber-500/25' : isStockGroups ? 'bg-gradient-to-r from-cyan-950/35 via-slate-900/60 to-cyan-950/25 border-cyan-500/25' : 'bg-gradient-to-r from-emerald-950/40 via-slate-900/60 to-emerald-950/30 border-emerald-500/20'}`}>
                    <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 text-[10px] font-black uppercase tracking-wider mb-2">
                        <Sparkles size={12} /> Tally Master Sync
                    </div>
                    <h2 className="text-xl font-bold tracking-tight">
                        {isAccountGroups
                            ? 'Import Account Master Groups before Ledgers'
                            : isStockGroups
                                ? 'Import Stock Master Groups before Stock Items'
                                : isStock
                                    ? 'Bring your Tally stock items into AccPro'
                                    : 'Bring your Tally ledgers into AccPro'}
                    </h2>
                    <p className="text-xs text-slate-400 max-w-2xl mt-1">
                        {isAccountGroups
                            ? 'Reads every <GROUP> record from Tally XML, detects its primary Tally type (Sundry Debtors, Sundry Creditors, Indirect/Direct Expenses, etc.) and shows exactly which AccPro group collection it will save into. Review or fix any issue in the Solution Centre below before saving.'
                            : isStockGroups
                                ? 'Reads every <STOCKGROUP> record from Tally XML along with its parent group hierarchy. Review missing parents in the Solution Centre before saving so your stock items land under the right groups.'
                                : isStock
                                    ? 'Reads every <STOCKGROUP> and <STOCKITEM> master: groups are created first (with their parent), then each item with its group, base unit and opening quantity / rate / value. Existing names are skipped (match ignores case and spaces).'
                                    : 'Reads every <GROUP> and <LEDGER> master along with opening balances (including foreign currency opening balances). Groups are created first, then each ledger is attached to its Tally sub-group and saved with its opening balance (Dr positive, Cr negative). Existing names are skipped.'}
                    </p>
                    <button
                        onClick={() => setShowHelp(v => !v)}
                        className={`mt-4 px-3.5 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider border flex items-center gap-2 transition-all ${showHelp ? 'bg-white/15 border-white/30 text-white' : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10 hover:text-white'}`}
                    >
                        <FileText size={13} />
                        {showHelp ? 'Hide export instructions' : 'Instructions: how to export from Tally'}
                    </button>
                </div>

                {showHelp && <TallyExportGuide isStock={isStock || isStockGroups} />}

                <div
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files?.[0]) handleFile(e.dataTransfer.files[0]); }}
                    className="border-2 border-dashed border-white/10 hover:border-emerald-500/50 rounded-3xl p-10 bg-white/[0.02] flex flex-col items-center text-center transition-all cursor-pointer"
                    onClick={() => document.getElementById('masters-file-input')?.click()}
                >
                    <input
                        id="masters-file-input"
                        type="file"
                        accept=".xml"
                        className="hidden"
                        onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); }}
                    />
                    <div className="w-16 h-16 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-300 mb-4">
                        {isParsing ? <RefreshCw className="animate-spin" size={28} /> : <UploadCloud size={32} />}
                    </div>
                    <h3 className="text-base font-bold mb-1">
                        {isParsing ? 'Reading XML…' : 'Click to browse or drop the Tally XML'}
                    </h3>
                    <p className="text-xs text-slate-400">
                        {isGroupMode ? 'Export Groups / All Masters from Tally in XML (Data Interchange) format · .xml only' : 'Masters export or full Day Book export — both work · .xml only'}
                    </p>
                    {fileName && (
                        <div className="mt-4 px-3 py-1 rounded-lg bg-white/5 border border-white/10 text-[11px] font-mono text-emerald-300 flex items-center gap-2">
                            <FileText size={12} /> {fileName}
                        </div>
                    )}
                </div>

                {/* SOLUTION CENTRE — shows parse/import errors & group mapping issues */}
                {(importErrors.length > 0 || (isGroupMode && parsed && parsed.issueCount > 0)) && (
                    <div className="rounded-2xl border border-amber-500/40 bg-amber-950/25 p-5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-2 text-sm font-black text-amber-300 uppercase tracking-wide">
                                <AlertTriangle size={16} />
                                Solution Centre — {importErrors.length + (parsed?.issueCount || 0)} issue(s) need attention
                            </div>
                            {isGroupMode && (
                                <div className="flex flex-wrap gap-2">
                                    {missingParentCount > 0 && (
                                        <button
                                            onClick={() => applyBulkFix('fix_missing_parents')}
                                            className="px-3 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/40 text-[11px] font-bold"
                                        >
                                            Set {missingParentCount} missing parent(s) → Primary
                                        </button>
                                    )}
                                    {unmappedCount > 0 && (
                                        <>
                                            <button
                                                onClick={() => applyBulkFix('unmapped_to_party')}
                                                className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/40 text-[11px] font-bold"
                                            >
                                                Map {unmappedCount} unmapped → Party Groups
                                            </button>
                                            <button
                                                onClick={() => applyBulkFix('unmapped_to_indirect_expense')}
                                                className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 text-[11px] font-bold"
                                            >
                                                Map {unmappedCount} unmapped → Indirect Expenses
                                            </button>
                                            <button
                                                onClick={() => applyBulkFix('skip_unmapped')}
                                                className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-slate-200 border border-white/20 text-[11px] font-bold"
                                            >
                                                Skip all {unmappedCount} unmapped
                                            </button>
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                        {importErrors.length > 0 && (
                            <div className="space-y-1.5">
                                {importErrors.map((err, idx) => (
                                    <div key={idx} className="px-3 py-2 rounded-lg bg-rose-950/50 border border-rose-500/30 text-xs text-rose-200">
                                        <b className="text-rose-300">{err.name}:</b> {err.message}
                                    </div>
                                ))}
                            </div>
                        )}
                        {isGroupMode && parsed?.issueCount > 0 && (
                            <p className="text-xs text-amber-100/80">
                                {unmappedCount > 0 ? `${unmappedCount} group(s) belong to Tally types without a separate AccPro group collection (e.g. Bank, Cash, Assets, Capital, Income). ` : ''}
                                {missingParentCount > 0 ? `${missingParentCount} group(s) point to a parent not found in this XML. ` : ''}
                                You can fix each row directly in the table below or use the one-click buttons above before saving.
                            </p>
                        )}
                    </div>
                )}

                {parsed && (
                    <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-2 text-sm font-bold">
                                <CheckCircle2 size={16} className="text-emerald-400" />
                                {isGroupMode ? (
                                    <>
                                        {parsed.total} group(s) found — <span className="text-emerald-300">{selectedToImportCount} selected to import</span>
                                        {parsed.issueCount > 0 ? <span className="text-amber-300"> · {parsed.issueCount} need review</span> : <span className="text-cyan-300"> · all ready</span>}
                                    </>
                                ) : (
                                    <>
                                        {parsed.total} record(s) found — <span className="text-cyan-300">{groupCount} group(s)</span> + <span className="text-emerald-300">{entryCount} {isStock ? 'item(s)' : 'ledger(s)'}</span>{isStock && parsed.unitCount ? <span className="text-slate-400"> · {parsed.unitCount} unit(s)</span> : null}{parsed.openingBalanceCount > 0 ? <span className="text-amber-300"> · {parsed.openingBalanceCount} with opening {isStock ? 'stock' : 'balance'}{parsed.foreignOpeningCount > 0 ? ` (${parsed.foreignOpeningCount} foreign currency)` : ''}</span> : null}
                                    </>
                                )}
                            </div>
                            <button
                                onClick={handleImport}
                                disabled={isImporting || (isGroupMode && selectedToImportCount === 0)}
                                className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black text-xs uppercase tracking-wider flex items-center gap-2"
                            >
                                {isImporting ? <RefreshCw className="animate-spin" size={14} /> : <ShieldCheck size={14} />}
                                {isImporting ? 'Importing…' : `Import ${selectedToImportCount} ${isGroupMode ? 'Group(s)' : 'Master(s)'}`}
                            </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            {Object.entries(parsed.counts || {}).map(([coll, n]) => (
                                <span key={coll} className="px-2.5 py-1 rounded-lg bg-white/5 border border-white/10 text-[11px] font-bold text-slate-300">
                                    {COLLECTION_LABEL[coll] || coll}: <b className="text-emerald-300">{n}</b>
                                </span>
                            ))}
                            {isGroupMode && (
                                <div className="ml-auto flex items-center gap-1 bg-black/30 p-1 rounded-lg border border-white/10">
                                    {[['ALL', `All (${parsed.total})`], ['READY', `Ready (${parsed.readyCount})`], ['ISSUES', `Issues (${parsed.issueCount})`]].map(([k, lbl]) => (
                                        <button
                                            key={k}
                                            onClick={() => setSolutionFilter(k)}
                                            className={`px-2.5 py-1 rounded-md text-[10px] font-black uppercase tracking-wide ${solutionFilter === k ? (k === 'ISSUES' ? 'bg-amber-500 text-slate-950' : 'bg-emerald-500 text-slate-950') : 'text-slate-400 hover:text-white'}`}
                                        >
                                            {lbl}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>

                        <input
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder={isGroupMode ? 'Search group name, parent or detected type…' : 'Search name or group…'}
                            className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-xs text-white focus:outline-none focus:border-emerald-500"
                        />

                        <div className="max-h-[420px] overflow-y-auto rounded-xl border border-white/10">
                            {isGroupMode ? (
                                <table className="w-full text-left text-xs">
                                    <thead className="sticky top-0 bg-slate-900 text-slate-400 uppercase text-[10px] z-10">
                                        <tr>
                                            <th className="py-2 px-3 w-10">Save</th>
                                            <th className="py-2 px-3">Group Name</th>
                                            <th className="py-2 px-3">Under Parent</th>
                                            <th className="py-2 px-3">Detected Tally Type</th>
                                            <th className="py-2 px-3">Save In (AccPro Type)</th>
                                            <th className="py-2 px-3">Status / Issue</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-white/5">
                                        {rows.map((m) => (
                                            <tr key={m.id} className={m.needsReview ? 'bg-amber-500/10' : !m.include || m.collection === 'skip' ? 'opacity-55 bg-white/[0.01]' : 'hover:bg-white/[0.03]'}>
                                                <td className="py-2 px-3">
                                                    <input
                                                        type="checkbox"
                                                        checked={Boolean(m.include && m.collection !== 'skip')}
                                                        onChange={(e) => updateGroupRow(m.id, { include: e.target.checked, collection: e.target.checked && m.collection === 'skip' ? (isStockGroups ? 'stock_groups' : 'party_groups') : m.collection })}
                                                        className="w-4 h-4 accent-emerald-500 cursor-pointer"
                                                    />
                                                </td>
                                                <td className="py-2 px-3 font-bold text-white">{m.name}</td>
                                                <td className="py-2 px-3">
                                                    <input
                                                        value={m.parent || 'Primary'}
                                                        onChange={(e) => updateGroupRow(m.id, { parent: e.target.value })}
                                                        className="w-full min-w-[140px] px-2 py-1 rounded-lg bg-black/40 border border-white/10 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
                                                    />
                                                </td>
                                                <td className="py-2 px-3">
                                                    <span className="px-2 py-0.5 rounded bg-white/5 border border-white/10 text-[10px] font-bold text-cyan-200">
                                                        {m.detectedType}
                                                    </span>
                                                </td>
                                                <td className="py-2 px-3">
                                                    <select
                                                        value={m.saveTarget || m.collection}
                                                        onChange={(e) => updateGroupRow(m.id, isStockGroups ? { collection: e.target.value, saveTarget: e.target.value } : { saveTarget: e.target.value })}
                                                        className="px-2 py-1 rounded-lg bg-slate-900 border border-white/15 text-xs font-bold text-white focus:outline-none focus:border-emerald-500"
                                                    >
                                                        {isStockGroups ? (
                                                            <>
                                                                <option value="stock_groups">Stock Groups (stock_groups)</option>
                                                                <option value="skip">Skip (do not import)</option>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <option value="party_groups">Customer / Supplier Groups</option>
                                                                <option value="indirect_expense_groups">Indirect Expenses</option>
                                                                <option value="direct_expense_groups">Direct Expenses</option>
                                                                <option value="cash_bank_groups">Cash & Bank Accounts</option>
                                                                <option value="income_groups">Income Accounts</option>
                                                                <option value="capital_groups">Capital Accounts</option>
                                                                <option value="asset_groups">Fixed Assets</option>
                                                                <option value="skip">Skip (do not import)</option>
                                                            </>
                                                        )}
                                                    </select>
                                                </td>
                                                <td className="py-2 px-3">
                                                    {m.needsReview ? (
                                                        <div className="space-y-1">
                                                            <span className="inline-block px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[9px] font-black uppercase">Review</span>
                                                            <div className="text-[10px] text-amber-200/90 leading-snug">{m.issues.join(' ')}</div>
                                                        </div>
                                                    ) : !m.include || m.collection === 'skip' ? (
                                                        <span className="px-1.5 py-0.5 rounded bg-slate-500/20 text-slate-300 text-[9px] font-black uppercase">Skipped</span>
                                                    ) : (
                                                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-[9px] font-black uppercase">Ready</span>
                                                    )}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            ) : (
                            <table className="w-full text-left text-xs">
                                <thead className="sticky top-0 bg-slate-900 text-slate-400 uppercase text-[10px]">
                                    <tr>
                                        <th className="py-2 px-3">Type</th>
                                        <th className="py-2 px-3">Name</th>
                                        <th className="py-2 px-3">{isStock ? 'Group' : 'Tally Group'}</th>
                                        <th className="py-2 px-3">{isStock ? 'Unit / Opening Qty' : 'Maps To'}</th>
                                        <th className="py-2 px-3 text-right">{isStock ? 'Opening Value' : 'Opening Balance'}</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-white/5">
                                    {rows.map((m, i) => {
                                        const isGroup = String(m.kind || '').endsWith('_group');
                                        const isUnit = m.kind === 'unit';
                                        const ob = Number(isStock ? m.openingValue : m.openingBalance) || 0;
                                        const obFx = Number(m.openingBalanceForeign) || 0;
                                        const drCr = (v) => v > 0 ? 'Dr' : 'Cr';
                                        const ccy = m.openingBalanceCurrency || m.currency || currencySymbol;
                                        return (
                                            <tr key={`${m.name}-${i}`} className={isGroup ? 'bg-cyan-500/5 hover:bg-cyan-500/10' : 'hover:bg-white/[0.03]'}>
                                                <td className="py-1.5 px-3">
                                                    <span className={`px-2 py-0.5 rounded text-[9px] font-black uppercase ${isGroup ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30' : 'bg-white/5 text-slate-400 border border-white/10'}`}>
                                                        {isGroup ? 'GROUP' : (isUnit ? 'UNIT' : (isStock ? 'ITEM' : 'LEDGER'))}
                                                    </span>
                                                </td>
                                                <td className="py-1.5 px-3 font-semibold text-white">{m.name}</td>
                                                <td className="py-1.5 px-3 text-slate-400">{m.parent || m.group}</td>
                                                <td className="py-1.5 px-3 text-slate-300">
                                                    {isGroup
                                                        ? (COLLECTION_LABEL[m.collection] || m.collection)
                                                        : isUnit
                                                            ? 'Unit of Measure'
                                                            : isStock
                                                                ? `${m.unit || '—'} · ${m.openingQty || 0}${m.openingRate ? ` @ ${m.openingRate}` : ''}`
                                                                : (COLLECTION_LABEL[m.collection] || m.collection)}
                                                </td>
                                                <td className="py-1.5 px-3 text-right font-mono whitespace-nowrap">
                                                    {isGroup || isUnit || (ob === 0 && obFx === 0) ? (
                                                        <span className="text-slate-600">—</span>
                                                    ) : m.isForeignOpening ? (
                                                        <span className="text-amber-300">
                                                            {ccy} {Math.abs(obFx).toFixed(2)}{!isStock ? ` ${drCr(obFx)}` : ''}
                                                            {m.baseCurrency && ob !== obFx && (
                                                                <span className="text-[10px] text-slate-400 ml-1">
                                                                    ({m.baseCurrency} {Math.abs(ob).toFixed(2)})
                                                                </span>
                                                            )}
                                                        </span>
                                                    ) : (
                                                        <span className={isStock || ob > 0 ? 'text-emerald-300' : 'text-rose-300'}>
                                                            {ccy} {Math.abs(ob).toFixed(2)}{!isStock ? ` ${drCr(ob)}` : ''}
                                                        </span>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                            )}
                        </div>
                        {parsed.total > (isGroupMode ? 500 : 300) && (
                            <p className="text-[11px] text-slate-500">Preview limited to the first {isGroupMode ? 500 : 300} rows — all {selectedToImportCount} selected will be imported.</p>
                        )}
                    </div>
                )}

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

                <div className="text-[11px] text-slate-500 flex items-start gap-2">
                    <AlertTriangle size={13} className="mt-0.5 text-amber-400 shrink-0" />
                    Duplicate protection: names are compared ignoring capitals, spaces and punctuation, so re-importing the same export will not create duplicates.
                </div>
            </div>

            <div className="h-10 bg-black/40 border-t border-white/5 px-6 flex items-center justify-between text-[10px] text-slate-500">
                <div className="flex items-center gap-2">
                    <Clock size={11} />
                    <span>Tally Master Import · deduplicated</span>
                </div>
                <div>Batch Engine v2.7.1</div>
            </div>
        </div>
    );
}
