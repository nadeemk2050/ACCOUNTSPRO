import React, { useState, useEffect, useMemo, useDeferredValue } from 'react';
import { X, Search, FileText, User, RefreshCw, Plus, ArrowLeft, ChevronDown, ChevronRight, Pencil, Trash2, Check, ArrowRightLeft, Loader2, ArrowUpAZ, ArrowDownZA } from 'lucide-react';
import BankDetailsEditor from './BankDetailsEditor';
import { GROUP_TAB_COLOR_OPTIONS, STOCK_GROUP_COLOR_KEYS, FLAG_TO_COLOR_KEY, getGroupTabColorConfig, ColorSwatchBox, GroupColorSelect } from './groupColorOptions';
import { db } from './firebase';
import { collection, query, where, getDocs, addDoc, serverTimestamp } from 'firebase/firestore';

// 'Primary' is prepended to every group option list, but a group may itself be
// named "Primary" - de-duplicate case-insensitively so React keys stay unique.
const withPrimary = (groups) => {
    const seen = new Set();
    const out = [];
    ['Primary', ...(groups || [])].forEach(v => {
        const k = String(v ?? '').trim().toLowerCase();
        if (!k || seen.has(k)) return;
        seen.add(k);
        out.push(v);
    });
    return out;
};

// Opening Qty / Opening Value come from different fields per master type.
// Anything absent or blank is treated as "not set" so the list can show a dash
// instead of a misleading 0.
const toNumOrNull = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

const formatOpening = (v, maxDigits = 3) => {
    if (v === null || v === undefined) return '—';
    return Number(v).toLocaleString(undefined, {
        minimumFractionDigits: 0,
        maximumFractionDigits: maxDigits
    });
};

const ChartOfMastersModal = ({
    isOpen,
    onClose,
    products = [],
    lots = [],
    parties = [],
    expenses = [],
    directExpenses = [],
    incomeAccounts = [],
    capitalAccounts = [],
    accounts = [],
    assetAccounts = [],
    invoices = [],
    payments = [],
    journalVouchers = [],
    stockJournals = [],
    stockGroups = [],
    partyGroups = [],
    expenseGroups = [],
    locations = [],
    taxRates = [],
    staff = [],
    units = [],
    dataOwnerId,
    user,
    onChartCreate,
    onChartGroupCreate,
    onChartUpdate,
    onChartDelete,
    onChartMove,
    onChartGroupRename,
    onChartGroupMove,
    autoEditCollection,
    autoEditId,
    onAutoEditHandled,
    onAutoEditRequest,
    onVerifyAdminPassword
}) => {
    const [activeTab, setActiveTab] = useState('ITEMS');
    const [searchTerm, setSearchTerm] = useState('');
    const [auditLogs, setAuditLogs] = useState({});
    const [isDetailedView, setIsDetailedView] = useState(false);
    const [expandedGroups, setExpandedGroups] = useState(new Set());
    const [loadingLogs, setLoadingLogs] = useState(false);

    // "List of All Masters" — one flat list of every master in every type,
    // with its own power filter (name / type / group) and A→Z sorting.
    const [allMastersSearch, setAllMastersSearch] = useState('');
    const [allMastersSort, setAllMastersSort] = useState('asc'); // 'asc' | 'desc'
    const [allMastersType, setAllMastersType] = useState('ALL'); // type filter chip
    // Keep typing responsive while the (possibly long) flat list re-filters.
    const deferredAllMastersSearch = useDeferredValue(allMastersSearch);

    // Row editor for the flat list. Opened by clicking a row, but only after the
    // admin password (abcd) has been verified - the fields stay locked otherwise.
    const [allEditKey, setAllEditKey] = useState(null);   // `${typeId}::${id}` currently unlocked
    const [allEditForm, setAllEditForm] = useState({});
    const [allEditSaving, setAllEditSaving] = useState(false);
    const [allEditMsg, setAllEditMsg] = useState(null);

    useEffect(() => {
        setExpandedGroups(new Set());
        setBulkEditMode(false);
        setBulkSelected({});
        setBulkProgress('');
    }, [activeTab]);

    // ─── INLINE MASTER EDITOR ────────────────────────────────────────────────
    // Fast in-table editing. Every write is delegated to App-level handlers so
    // the logic stays identical to Manage Masters (duplicate guard, stock/balance
    // delta, group-rename cascade, referential-integrity checks, audit logs).
    // Each of those handlers asks for the admin password before writing.
    const [editingRowId, setEditingRowId] = useState(null);
    const [editForm, setEditForm] = useState({});
    const [moveType, setMoveType] = useState('');
    const [savingRow, setSavingRow] = useState(false);
    const [rowMsg, setRowMsg] = useState(null);

    // ─── BULK EDIT MODE ───────────────────────────────────────────────────────
    // Toggleable from the 2nd top bar inside any master section. Shows a checkbox
    // on every master row; checking a row reveals inline Move Type + Opening Balance
    // fields right on that row, and Save applies every change with a single password prompt.
    const [bulkEditMode, setBulkEditMode] = useState(false);
    const [bulkSelected, setBulkSelected] = useState({}); // { [id]: { openingBalance, moveType, origBalance, item } }
    const [bulkSaving, setBulkSaving] = useState(false);
    const [bulkProgress, setBulkProgress] = useState('');

    // Type-a-letter jump (scroll + flash the first record matching the search)
    const listScrollRef = React.useRef(null);
    const lastJumpTermRef = React.useRef('');
    const [flashRowId, setFlashRowId] = useState(null);

    // Group row editing (stock / party / expense groups)
    const [editingGroupName, setEditingGroupName] = useState(null);
    const [groupEditForm, setGroupEditForm] = useState({});
    const [groupMoveType, setGroupMoveType] = useState('');

    // "Add full details" expansion inside the create dialog
    const [quickAddShowAll, setQuickAddShowAll] = useState(false);
    const [quickAddForm, setQuickAddForm] = useState({});

    // Field definitions mirror the Manage Masters forms exactly.
    const editFields = useMemo(() => ({
        ITEMS: [
            { key: 'name', label: 'Item Name', type: 'text', required: true },
            { key: 'hscode', label: 'HS Code', type: 'text' },
            { key: 'group', label: 'Under Group', type: 'select', options: withPrimary([...(stockGroups || []).map(g => g.name), ...(products || []).map(p => p.group)]) },
            { key: 'openingStock', label: 'Opening Qty', type: 'number' },
            { key: 'openingRate', label: 'Opening Rate', type: 'number' },
            { key: 'openingBalance', label: 'Opening Value', type: 'number' }
        ],
        LOTNUMBERS: [
            { key: 'name', label: 'Lot No / Batch No', type: 'text', required: true },
            { key: 'description', label: 'Description / Remarks', type: 'text' },
            { key: 'status', label: 'Status', type: 'select', options: ['Open', 'Closed'] }
        ],
        CUSTOMERS: [
            { key: 'name', label: 'Party Name', type: 'text', required: true },
            { key: 'group', label: 'Under Group', type: 'select', options: withPrimary([...(partyGroups || []).map(g => g.name), ...(parties || []).map(p => p.group)]) },
            { key: 'openingBalance', label: 'Opening Balance', type: 'number' },
            { key: 'trn', label: 'TRN Number', type: 'text' },
            { key: 'email', label: 'Email Address', type: 'email' },
            { key: 'address', label: 'Company Address', type: 'text' },
            { key: 'mobile', label: 'Mobile', type: 'tel' }
        ],
        INDIRECT_EXPENSES: [
            { key: 'name', label: 'Indirect Expense Name', type: 'text', required: true },
            { key: 'group', label: 'Under Group', type: 'select', options: withPrimary([...(expenseGroups || []).map(g => g.name), ...(expenses || []).map(e => e.group), ...(directExpenses || []).map(e => e.group)]) }
        ],
        DIRECT_EXPENSES: [
            { key: 'name', label: 'Direct Expense Name', type: 'text', required: true },
            { key: 'group', label: 'Under Group', type: 'select', options: withPrimary([...(expenseGroups || []).map(g => g.name), ...(expenses || []).map(e => e.group), ...(directExpenses || []).map(e => e.group)]) }
        ],
        INCOME_ACCOUNTS: [
            { key: 'name', label: 'Income Account Name', type: 'text', required: true }
        ],
        CAPITAL_ACCOUNTS: [
            { key: 'name', label: 'Owner Name', type: 'text', required: true },
            { key: 'openingBalance', label: 'Opening Balance (Invested)', type: 'number' }
        ],
        CASH_BANK: [
            { key: 'name', label: 'Account Name', type: 'text', required: true },
            { key: 'openingBalance', label: 'Opening Balance', type: 'number' },
            { key: 'type', label: 'Account Type', type: 'select', options: ['bank', 'current_asset', 'fixed_asset', 'expense', 'other'] }
        ],
        FIXED_ASSETS: [
            { key: 'name', label: 'Asset Name', type: 'text', required: true },
            { key: 'openingBalance', label: 'Opening Balance', type: 'number' }
        ],
        LOCATIONS: [
            { key: 'name', label: 'Location Name', type: 'text', required: true }
        ],
        TAX_RATES: [
            { key: 'name', label: 'Tax Name (e.g. VAT 5%)', type: 'text', required: true },
            { key: 'percentage', label: 'Percentage (%)', type: 'number', required: true }
        ],
        STAFF: [
            { key: 'name', label: 'Name of Staff', type: 'select', required: true, options: (parties || []).map(p => p.name) },
            { key: 'basicSalary', label: 'Basic Salary', type: 'number', required: true },
            { key: 'passportNumber', label: 'Passport Number', type: 'text' },
            { key: 'passportExpiry', label: 'Passport Expiry', type: 'date' },
            { key: 'idNumber', label: 'ID Number', type: 'text' },
            { key: 'idExpiry', label: 'ID Expiry', type: 'date' },
            { key: 'firstJoiningDate', label: 'First Joining Date', type: 'date' }
        ],
        UNITS: [
            { key: 'name', label: 'Unit Name', type: 'text', required: true },
            { key: 'symbol', label: 'Symbol', type: 'text', required: true },
            { key: 'precision', label: 'Decimal Precision', type: 'select', options: ['2', '3', '4'] }
        ]
    }), [stockGroups, partyGroups, expenseGroups, products, parties, expenses, directExpenses]);

    // Group record fields - mirrors the old Create / Alter Masters group form,
    // including every quantity/value accumulation flag, with dynamic labels for
    // PARENT ITSELF (Grand Total) vs SUB-GROUP (Parent Group Total).
    const STOCK_GROUP_FLAG_KEYS = [
        'shouldQuantities', 'shouldValues',
        'addInwardQty', 'addInwardValue',
        'addOutwardQty', 'addOutwardValue',
        'addClosingQty', 'addClosingValue'
    ];

    const getStockGroupFields = (parentVal) => {
        const pStr = String(parentVal ?? '').trim().toLowerCase();
        const isSubGroup = Boolean(pStr && pStr !== 'primary');
        return [
            { key: 'name', label: 'Group Name', type: 'text', required: true },
            { key: 'parent', label: 'Parent Group', type: 'select', options: withPrimary([...(stockGroups || []).map(g => g.name), ...(products || []).map(p => p.group)]) },
            {
                key: 'shouldQuantities',
                colorKey: 'colorOpeningQty',
                label: isSubGroup ? 'Add the Opening Quantity in Parent Group Total Opening Quantity?' : 'Add Opening Quantities in Grand Total?',
                type: 'select',
                options: ['Yes', 'No']
            },
            {
                key: 'shouldValues',
                colorKey: 'colorOpeningValue',
                label: isSubGroup ? 'Add the Opening Values in Parent Group Total Opening Values?' : 'Add Opening Values in Grand Total?',
                type: 'select',
                options: ['Yes', 'No']
            },
            {
                key: 'addInwardQty',
                colorKey: 'colorInwardQty',
                label: isSubGroup ? 'Add the Inward Quantity in Parent Group Total Inward Quantity?' : 'Add Inward Qty to Grand Total?',
                type: 'select',
                options: ['Yes', 'No']
            },
            {
                key: 'addInwardValue',
                colorKey: 'colorInwardValue',
                label: isSubGroup ? 'Add the Inward Values in Parent Group Total Inward Values?' : 'Add Inward Values to Grand Total?',
                type: 'select',
                options: ['Yes', 'No']
            },
            {
                key: 'addOutwardQty',
                colorKey: 'colorOutwardQty',
                label: isSubGroup ? 'Add the Outward Quantity in Parent Group Total Outward Quantity?' : 'Add Outward Qty to Grand Total?',
                type: 'select',
                options: ['Yes', 'No']
            },
            {
                key: 'addOutwardValue',
                colorKey: 'colorOutwardValue',
                label: isSubGroup ? 'Add the Outward Values in Parent Group Total Outward Values?' : 'Add Outward Values to Grand Total?',
                type: 'select',
                options: ['Yes', 'No']
            },
            {
                key: 'addClosingQty',
                colorKey: 'colorClosingQty',
                label: isSubGroup ? 'Add the Closing Quantity in Parent Group Total Closing Quantity?' : 'Add Closing Qty to Grand Total?',
                type: 'select',
                options: ['Yes', 'No']
            },
            {
                key: 'addClosingValue',
                colorKey: 'colorClosingValue',
                label: isSubGroup ? 'Add the Closing Values in Parent Group Total Closing Values?' : 'Add Closing Values to Grand Total?',
                type: 'select',
                options: ['Yes', 'No']
            }
        ];
    };

    const groupEditFields = useMemo(() => ({
        stock_groups: getStockGroupFields('Primary'),
        party_groups: [
            { key: 'name', label: 'Group Name', type: 'text', required: true },
            { key: 'addValues', label: 'Add Values?', type: 'select', options: ['Yes', 'No'] }
        ],
        expense_groups: [
            { key: 'name', label: 'Group Name', type: 'text', required: true },
            { key: 'addValues', label: 'Add Values?', type: 'select', options: ['Yes', 'No'] }
        ]
    }), [stockGroups]);

    // Ledger-type move: same five source types as Manage Masters.
    const MOVE_SOURCE_TYPE = {
        CUSTOMERS: 'party',
        INDIRECT_EXPENSES: 'expense',
        CASH_BANK: 'account',
        CAPITAL_ACCOUNTS: 'capital',
        FIXED_ASSETS: 'asset'
    };
    const MOVE_TARGETS = [
        { value: 'party', label: 'Party' },
        { value: 'expense', label: 'Expense' },
        { value: 'account', label: 'Bank / Cash' },
        { value: 'capital', label: 'Capital Account' },
        { value: 'asset', label: 'Asset' }
    ];

    const startRowEdit = (item) => {
        const next = {};
        (editFields[activeTab] || []).forEach(field => {
            const v = item[field.key];
            next[field.key] = (v === undefined || v === null) ? '' : v;
        });
        // Parties carry a multi-bank array (same shape as the old master form)
        if (activeTab === 'CUSTOMERS') {
            next.banks = Array.isArray(item.banks) ? item.banks.map(b => ({ ...b })) : [];
        }
        setEditForm(next);
        setMoveType('');
        setRowMsg(null);
        setEditingRowId(item.id);
    };

    const cancelRowEdit = () => {
        setEditingRowId(null);
        setEditForm({});
        setMoveType('');
    };

    // ─── GROUP ROW EDITING ──────────────────────────────────────────────────
    const groupArrayFor = (collection) => (
        collection === 'stock_groups' ? (stockGroups || [])
            : collection === 'party_groups' ? (partyGroups || [])
                : collection === 'expense_groups' ? (expenseGroups || [])
                    : []
    );

    const groupFieldsFor = (collection, parentVal = 'Primary') => (
        collection === 'stock_groups' ? getStockGroupFields(parentVal) : (groupEditFields[collection] || [])
    );

    // Groups that only exist as a `group` string on member ledgers (Fixed Assets,
    // Capital, Income, Cash/Bank, Direct Expenses...) still get a name editor.
    const VIRTUAL_GROUP_FIELDS = [{ key: 'name', label: 'Group Name', type: 'text', required: true }];
    // Cash/Bank buckets are derived from the ledger `type`, not from a name field.
    const virtualGroupFieldsFor = (tabId) => (tabId === 'CASH_BANK' ? [] : VIRTUAL_GROUP_FIELDS);

    const groupRecordFor = (gName) => {
        const coll = currentTab?.groupCollection;
        if (!coll) return null;
        return groupArrayFor(coll).find(g => (g.name || '') === gName) || null;
    };

    // ─── STOCK GROUP HIERARCHY CLASSIFICATION ────────────────────────────────
    // Solid rule:
    //  • Under Nothing ("") or "Primary" -> PARENT ITSELF
    //  • Under a root group "P"          -> SUB GROUP WITH PARENT "P"
    //  • Under a sub-group "S" (root "P")-> SUB TO SUB-GROUP ("S") WITH PARENT ("P")
    const getStockGroupHierarchyInfo = (gName, explicitParent = undefined) => {
        const isPrimaryOrNothing = (val) => {
            const s = String(val ?? '').trim().toLowerCase();
            return !s || s === 'primary';
        };

        if (isPrimaryOrNothing(gName) && explicitParent === undefined) {
            return {
                depth: 0,
                type: 'primary_root',
                parentName: 'Primary',
                rootParentName: null,
                label: 'PRIMARY (DEFAULT ROOT)',
                badgeClass: 'bg-slate-100 text-slate-700 border-slate-300'
            };
        }

        const findStockGroup = (name) => {
            const target = String(name ?? '').trim().toLowerCase();
            if (!target) return null;
            return (stockGroups || []).find(g => String(g.name ?? '').trim().toLowerCase() === target) || null;
        };

        const selfRec = findStockGroup(gName);
        const directParentRaw = explicitParent !== undefined ? explicitParent : selfRec?.parent;

        if (isPrimaryOrNothing(directParentRaw)) {
            return {
                depth: 0,
                type: 'parent',
                parentName: 'Primary',
                rootParentName: null,
                label: 'PARENT ITSELF',
                badgeClass: 'bg-blue-100 text-blue-800 border-blue-300'
            };
        }

        const directParentRec = findStockGroup(directParentRaw);
        const directParentName = directParentRec?.name || String(directParentRaw).trim();

        // Walk up ancestors to check if directParent is itself a root Parent or a Sub-Group
        if (!directParentRec || isPrimaryOrNothing(directParentRec.parent)) {
            return {
                depth: 1,
                type: 'subgroup',
                parentName: directParentName,
                rootParentName: directParentName,
                label: `SUB GROUP WITH PARENT "${directParentName}"`,
                badgeClass: 'bg-purple-100 text-purple-800 border-purple-300'
            };
        }

        // directParent has a non-Primary parent -> walk up to find top-most root parent
        const visited = new Set([
            String(gName ?? '').trim().toLowerCase(),
            String(directParentName).toLowerCase()
        ]);
        let curr = directParentRec;
        let rootParentName = directParentName;
        let depth = 1;

        while (curr && !isPrimaryOrNothing(curr.parent)) {
            const nextParentRaw = String(curr.parent).trim();
            const nextKey = nextParentRaw.toLowerCase();
            if (visited.has(nextKey)) break;
            visited.add(nextKey);
            const nextRec = findStockGroup(nextParentRaw);
            rootParentName = nextRec?.name || nextParentRaw;
            depth++;
            if (!nextRec) break;
            curr = nextRec;
        }

        return {
            depth,
            type: 'sub_to_subgroup',
            parentName: directParentName,
            rootParentName,
            label: `SUB TO SUB-GROUP ("${directParentName}") WITH PARENT ("${rootParentName}")`,
            badgeClass: 'bg-amber-100 text-amber-900 border-amber-300'
        };
    };

    const isVirtualGroup = (gName) => !currentTab?.groupCollection || !groupRecordFor(gName);

    const startGroupEdit = (gName) => {
        const rec = groupRecordFor(gName);
        const coll = currentTab?.groupCollection;
        const fields = rec ? groupFieldsFor(coll, rec?.parent) : virtualGroupFieldsFor(activeTab);
        const next = {};
        fields.forEach(f => {
            const v = rec ? rec[f.key] : (f.key === 'name' ? gName : '');
            if (coll === 'stock_groups' && f.key === 'parent') {
                const rawP = String(v ?? '').trim();
                next[f.key] = (!rawP || rawP.toLowerCase() === 'primary') ? 'Primary' : rawP;
            } else if (coll === 'stock_groups' && STOCK_GROUP_FLAG_KEYS.includes(f.key)) {
                next[f.key] = v === 'No' ? 'No' : 'Yes';
                if (f.colorKey) {
                    next[f.colorKey] = (rec && rec[f.colorKey]) ? rec[f.colorKey] : 'original';
                }
            } else {
                next[f.key] = (v === undefined || v === null) ? '' : v;
            }
        });
        setGroupEditForm(next);
        setGroupMoveType('');
        setRowMsg(null);
        setEditingGroupName(gName);
        setEditingRowId(null);
    };

    const cancelGroupEdit = () => {
        setEditingGroupName(null);
        setGroupEditForm({});
        setGroupMoveType('');
    };

    const saveGroup = async (gName) => {
        const rec = groupRecordFor(gName);
        const coll = currentTab?.groupCollection;
        const fields = rec ? groupFieldsFor(coll) : virtualGroupFieldsFor(activeTab);
        const missing = fields.find(f => f.required && !String(groupEditForm[f.key] ?? '').trim());
        if (missing) { setRowMsg({ type: 'error', text: `${missing.label} is required.` }); return; }
        if (!rec && fields.length === 0) {
            setRowMsg({ type: 'error', text: 'This group is derived from the ledger type, so it cannot be renamed. Use "Move group to" instead.' });
            return;
        }

        setSavingRow(true);
        setRowMsg(null);
        try {
            if (rec && coll) {
                const normalizedForm = { ...groupEditForm };
                if (coll === 'stock_groups') {
                    const rawP = String(normalizedForm.parent ?? '').trim();
                    normalizedForm.parent = (!rawP || rawP.toLowerCase() === 'primary') ? 'Primary' : rawP;
                }
                const res = await onChartUpdate?.(coll, rec.id, normalizedForm);
                if (res?.ok) {
                    touchRowMeta(rec.id, 'UPDATED');
                    cancelGroupEdit();
                    setRowMsg({ type: 'success', text: `Group saved: "${normalizedForm.name}". Member records were re-grouped automatically.` });
                } else if (!res?.cancelled) {
                    setRowMsg({ type: 'error', text: res?.error || 'Group update failed.' });
                }
            } else {
                const newName = String(groupEditForm.name || '').trim();
                if (newName === gName) { cancelGroupEdit(); return; }
                const res = await onChartGroupRename?.(currentTab.collectionName, gName, newName);
                if (res?.ok) {
                    cancelGroupEdit();
                    setRowMsg({ type: 'success', text: `Group renamed: "${gName}" → "${newName}" (${res.updated ?? 0} ledger(s) updated).` });
                } else if (!res?.cancelled) {
                    setRowMsg({ type: 'error', text: res?.error || 'Group rename failed.' });
                }
            }
        } finally {
            setSavingRow(false);
        }
    };

    const moveGroup = async (gName) => {
        if (!groupMoveType) { setRowMsg({ type: 'error', text: 'Choose a new type for this group first.' }); return; }
        setSavingRow(true);
        setRowMsg(null);
        try {
            const res = await onChartGroupMove?.(currentTab.collectionName, gName, groupMoveType);
            if (res?.ok) {
                const label = MOVE_TARGETS.find(t => t.value === groupMoveType)?.label || groupMoveType;
                cancelGroupEdit();
                setRowMsg({ type: 'success', text: `Group "${gName}" moved to ${label}: ${res.moved ?? 0} ledger(s).${res.failed ? ` ${res.failed} failed.` : ''}` });
            } else if (!res?.cancelled) {
                setRowMsg({ type: 'error', text: res?.error || 'Group move failed.' });
            }
        } finally {
            setSavingRow(false);
        }
    };

    const removeGroup = async (gName) => {
        const rec = groupRecordFor(gName);
        const coll = currentTab?.groupCollection;
        if (!rec || !coll) return;
        setSavingRow(true);
        setRowMsg(null);
        try {
            const res = await onChartDelete?.(coll, rec.id, `Group ${rec.name}`);
            if (res?.ok) {
                if (editingGroupName === gName) cancelGroupEdit();
                setRowMsg({ type: 'success', text: `Group deleted: "${rec.name}"` });
            } else if (!res?.cancelled) {
                setRowMsg({ type: 'error', text: res?.error || 'Group delete was blocked.' });
            }
        } finally {
            setSavingRow(false);
        }
    };

    // Opening Qty * Rate = Value (same auto-calc as Manage Items)
    const setEditFieldSmart = (key, value) => {
        setEditForm(prev => {
            const next = { ...prev, [key]: value };
            if (activeTab === 'ITEMS') {
                const qty = Number(key === 'openingStock' ? value : prev.openingStock) || 0;
                const rate = Number(key === 'openingRate' ? value : prev.openingRate) || 0;
                if (key === 'openingStock' || key === 'openingRate') {
                    if (qty && rate) next.openingBalance = String(Number((qty * rate).toFixed(2)));
                } else if (key === 'openingBalance') {
                    const val = Number(value) || 0;
                    if (qty) next.openingRate = String(Number((val / qty).toFixed(4)));
                }
            }
            return next;
        });
    };

    const handleEditorKey = (e, item) => {
        if (e.key === 'Enter') { e.preventDefault(); saveRow(item); }
        else if (e.key === 'Escape') { e.preventDefault(); cancelRowEdit(); }
    };

    // ─── FLAT LIST ("LIST OF ALL MASTERS") ROW EDITOR ────────────────────────
    // Clicking a row asks for the admin password (abcd) first. Only after it is
    // accepted do the fields become editable - otherwise nothing unlocks.

    const cancelAllMasterEdit = () => {
        setAllEditKey(null);
        setAllEditForm({});
        setAllEditMsg(null);
    };

    const openAllMasterEditor = async (row) => {
        if (!row?.collectionName) return;

        // Clicking the already-open row closes it.
        if (allEditKey === row.key) {
            cancelAllMasterEdit();
            return;
        }

        setAllEditMsg(null);

        const verified = onVerifyAdminPassword
            ? await onVerifyAdminPassword(`Edit ${row.name}`)
            : false;
        if (!verified) return; // dismissed or wrong password - stay locked

        const fields = editFields[row.typeId] || [];
        const next = {};
        fields.forEach(field => {
            const v = row.item?.[field.key];
            next[field.key] = (v === undefined || v === null) ? '' : v;
        });
        if (row.typeId === 'CUSTOMERS') {
            next.banks = Array.isArray(row.item?.banks) ? row.item.banks.map(b => ({ ...b })) : [];
        }
        setAllEditForm(next);
        setAllEditKey(row.key);
    };

    // Opening Qty x Rate = Value, mirroring the Manage Items form.
    const setAllEditFieldSmart = (key, value, typeId) => {
        setAllEditForm(prev => {
            const next = { ...prev, [key]: value };
            if (typeId === 'ITEMS') {
                const qty = Number(key === 'openingStock' ? value : prev.openingStock) || 0;
                const rate = Number(key === 'openingRate' ? value : prev.openingRate) || 0;
                if (key === 'openingStock' || key === 'openingRate') {
                    if (qty && rate) next.openingBalance = String(Number((qty * rate).toFixed(2)));
                } else if (key === 'openingBalance') {
                    const val = Number(value) || 0;
                    if (qty) next.openingRate = String(Number((val / qty).toFixed(4)));
                }
            }
            return next;
        });
    };

    const saveAllMasterRow = async (row) => {
        const fields = editFields[row.typeId] || [];
        const missing = fields.find(f => f.required && !String(allEditForm[f.key] ?? '').trim());
        if (missing) { setAllEditMsg({ type: 'error', text: `${missing.label} is required.` }); return; }

        setAllEditSaving(true);
        setAllEditMsg(null);
        try {
            // Password was already verified when the row was unlocked.
            const res = await onChartUpdate?.(row.collectionName, row.id, allEditForm, { skipPassword: true });
            if (res?.ok) {
                const who = user?.displayName || user?.email || 'Admin';
                setAuditLogs(prev => {
                    const next = { ...prev };
                    next[row.id] = [...(next[row.id] || []), { id: `local-${Date.now()}`, userName: who, date: new Date(), action: 'UPDATED' }];
                    return next;
                });
                cancelAllMasterEdit();
                setRowMsg({ type: 'success', text: `Saved: "${allEditForm.name || row.name}"` });
            } else if (!res?.cancelled) {
                setAllEditMsg({ type: 'error', text: res?.error || 'Update failed.' });
            }
        } catch (e) {
            setAllEditMsg({ type: 'error', text: e.message });
        } finally {
            setAllEditSaving(false);
        }
    };

    // Instant metadata refresh for just the touched row - no extra cloud reads.
    const touchRowMeta = (docId, action, name) => {
        if (!docId) return;
        const who = user?.displayName || user?.email || 'Admin';
        setAuditLogs(prev => {
            const next = { ...prev };
            next[docId] = [...(next[docId] || []), { id: `local-${Date.now()}`, userName: who, date: new Date(), action }];
            return next;
        });
        if (name) setRowMsg({ type: 'success', text: `${action} saved: "${name}"` });
    };

    const saveRow = async (item) => {
        const fields = editFields[activeTab] || [];
        const missing = fields.find(f => f.required && !String(editForm[f.key] ?? '').trim());
        if (missing) { setRowMsg({ type: 'error', text: `${missing.label} is required.` }); return; }

        // If the user selected a new account type, move + save all edited fields in one step.
        if (MOVE_SOURCE_TYPE[activeTab] && moveType) {
            await moveRow(item);
            return;
        }

        setSavingRow(true);
        setRowMsg(null);
        try {
            const res = await onChartUpdate?.(currentTab.collectionName, item.id, editForm);
            if (res?.ok) {
                touchRowMeta(item.id, 'UPDATED', editForm.name);
                cancelRowEdit();
            } else if (!res?.cancelled) {
                setRowMsg({ type: 'error', text: res?.error || 'Update failed.' });
            }
        } catch (e) {
            setRowMsg({ type: 'error', text: e.message });
        } finally {
            setSavingRow(false);
        }
    };

    const removeRow = async (item) => {
        setSavingRow(true);
        setRowMsg(null);
        try {
            const res = await onChartDelete?.(currentTab.collectionName, item.id, item.name || currentTab.label);
            if (res?.ok) {
                if (editingRowId === item.id) cancelRowEdit();
                setRowMsg({ type: 'success', text: `Deleted: "${item.name}"` });
            } else if (!res?.cancelled) {
                setRowMsg({ type: 'error', text: res?.error || 'Delete was blocked.' });
            }
        } finally {
            setSavingRow(false);
        }
    };

    // ── DELETE FROM "LIST OF ALL MASTERS" ────────────────────────────────────
    // A ledger that already has transactions must not be deleted: the vouchers would
    // point at a name that no longer exists. The count is checked here for a fast,
    // clear message AND again in App.jsx so no other path can bypass it.
    const deleteAllMasterRow = async (row) => {
        if (!row?.id) return;
        const used = getVoucherCount(row.typeId, row.id);
        if (used > 0) {
            setRowMsg({
                type: 'error',
                text: `Cannot delete "${row.name}" — it is used in ${used} voucher${used === 1 ? '' : 's'}. Remove or re-number those vouchers first.`
            });
            return;
        }
        setAllEditSaving(true);
        setRowMsg(null);
        try {
            const res = await onChartDelete?.(row.collectionName, row.id, row.name);
            if (res?.ok) {
                if (allEditKey === row.key) cancelAllMasterEdit();
                setRowMsg({ type: 'success', text: `Deleted: "${row.name}"` });
            } else if (!res?.cancelled) {
                setRowMsg({ type: 'error', text: res?.error || 'Delete was blocked.' });
            }
        } catch (e) {
            setRowMsg({ type: 'error', text: e.message });
        } finally {
            setAllEditSaving(false);
        }
    };

    const moveRow = async (item) => {
        if (!moveType) { setRowMsg({ type: 'error', text: 'Choose a new ledger type first.' }); return; }
        setSavingRow(true);
        setRowMsg(null);
        try {
            const res = await onChartMove?.(currentTab.collectionName, item.id, editForm, moveType);
            if (res?.ok) {
                const label = MOVE_TARGETS.find(t => t.value === res.targetType)?.label || res.targetType;
                cancelRowEdit();
                setRowMsg({ type: 'success', text: `Moved "${item.name}" to ${label}. Its transactions were updated.` });
                // Re-open the moved record in its new tab for finalising edits
                onAutoEditRequest?.(res.targetCollection, item.id);
            } else if (!res?.cancelled) {
                setRowMsg({ type: 'error', text: res?.error || 'Move failed.' });
            }
        } finally {
            setSavingRow(false);
        }
    };

    // ─── BULK EDIT HELPERS ────────────────────────────────────────────────────
    const tabSupportsOpeningBalance = (editFields[activeTab] || []).some(f => f.key === 'openingBalance');
    const tabMoveSourceType = MOVE_SOURCE_TYPE[activeTab] || null;

    const buildBulkEntry = (item) => {
        const origBal = (item.openingBalance === undefined || item.openingBalance === null) ? '' : String(item.openingBalance);
        return {
            item,
            origBalance: origBal,
            openingBalance: origBal,
            moveType: ''
        };
    };

    const toggleBulkEditMode = (visibleGroupNames = []) => {
        if (bulkEditMode) {
            setBulkEditMode(false);
            setBulkSelected({});
            setBulkProgress('');
            return;
        }
        cancelRowEdit();
        cancelGroupEdit();
        setRowMsg(null);
        setBulkSelected({});
        setBulkProgress('');
        setBulkEditMode(true);
        // Make checkboxes immediately visible if all groups were collapsed
        if (!isDetailedView && visibleGroupNames.length > 0 && expandedGroups.size === 0) {
            setExpandedGroups(new Set(visibleGroupNames));
        }
    };

    const toggleBulkRow = (item) => {
        setBulkSelected(prev => {
            const next = { ...prev };
            if (next[item.id]) delete next[item.id];
            else next[item.id] = buildBulkEntry(item);
            return next;
        });
    };

    const toggleBulkGroup = (items) => {
        if (!items || items.length === 0) return;
        setBulkSelected(prev => {
            const allChecked = items.every(it => !!prev[it.id]);
            const next = { ...prev };
            if (allChecked) {
                items.forEach(it => { delete next[it.id]; });
            } else {
                items.forEach(it => { if (!next[it.id]) next[it.id] = buildBulkEntry(it); });
            }
            return next;
        });
    };

    const updateBulkEntry = (id, patch) => {
        setBulkSelected(prev => {
            if (!prev[id]) return prev;
            return { ...prev, [id]: { ...prev[id], ...patch } };
        });
    };

    const isBulkEntryChanged = (entry) => {
        if (!entry) return false;
        const moveChanged = Boolean(entry.moveType);
        const balChanged = tabSupportsOpeningBalance
            && String(entry.openingBalance ?? '').trim() !== String(entry.origBalance ?? '').trim();
        return moveChanged || balChanged;
    };

    const buildRowFormData = (item, newOpeningBalance) => {
        const form = {};
        (editFields[activeTab] || []).forEach(field => {
            const v = item[field.key];
            form[field.key] = (v === undefined || v === null) ? '' : v;
        });
        if (activeTab === 'CUSTOMERS') {
            form.banks = Array.isArray(item.banks) ? item.banks.map(b => ({ ...b })) : [];
        }
        if (tabSupportsOpeningBalance) {
            form.openingBalance = newOpeningBalance;
        }
        return form;
    };

    const saveBulkChanges = async () => {
        const entries = Object.values(bulkSelected).filter(isBulkEntryChanged);
        if (entries.length === 0) {
            setRowMsg({ type: 'error', text: 'No changes to save. Change a master\'s type or opening balance first.' });
            return;
        }

        const moveCount = entries.filter(e => e.moveType).length;
        const promptLabel = moveCount > 0
            ? `Bulk Edit: Save ${entries.length} master(s) (${moveCount} will be moved & transactions updated)`
            : `Bulk Edit: Save opening balance changes for ${entries.length} master(s)`;

        const verified = onVerifyAdminPassword ? await onVerifyAdminPassword(promptLabel) : true;
        if (!verified) return;

        setBulkSaving(true);
        setRowMsg(null);
        let moved = 0;
        let updated = 0;
        const failed = {};
        let firstError = '';

        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const item = entry.item;
            setBulkProgress(`Saving ${i + 1} / ${entries.length}: ${item.name}`);
            try {
                const formData = buildRowFormData(item, entry.openingBalance);
                let res;
                if (entry.moveType) {
                    res = await onChartMove?.(currentTab.collectionName, item.id, formData, entry.moveType, { skipPassword: true });
                    if (res?.ok) {
                        moved++;
                        touchRowMeta(item.id, 'MOVED', null);
                    }
                } else {
                    res = await onChartUpdate?.(currentTab.collectionName, item.id, formData, { skipPassword: true });
                    if (res?.ok) {
                        updated++;
                        touchRowMeta(item.id, 'UPDATED', null);
                    }
                }
                if (!res?.ok) {
                    failed[item.id] = entry;
                    if (!firstError) firstError = res?.error || (res?.cancelled ? 'Cancelled' : 'Failed');
                }
            } catch (err) {
                failed[item.id] = entry;
                if (!firstError) firstError = err.message || 'Unknown error';
            }
        }

        setBulkSaving(false);
        setBulkProgress('');

        const failCount = Object.keys(failed).length;
        if (failCount === 0) {
            setBulkSelected({});
            setBulkEditMode(false);
            const parts = [];
            if (moved > 0) parts.push(`${moved} moved`);
            if (updated > 0) parts.push(`${updated} opening balance${updated === 1 ? '' : 's'} updated`);
            setRowMsg({ type: 'success', text: `Bulk Edit complete: ${parts.join(', ')}.` });
        } else {
            setBulkSelected(failed);
            setRowMsg({
                type: 'error',
                text: `Bulk Edit partial: ${moved} moved, ${updated} updated, ${failCount} failed (${firstError}). Failed rows remain selected.`
            });
        }
    };

    // Quick Add Modal States
    const [quickAddType, setQuickAddType] = useState(null); // 'group' | 'ledger'
    const [quickAddTargetGroup, setQuickAddTargetGroup] = useState('');
    const [quickAddName, setQuickAddName] = useState('');
    const [savingQuickAdd, setSavingQuickAdd] = useState(false);

    // Clear the create dialog's extra fields whenever it closes
    // (must sit AFTER the quickAdd state declarations above).
    useEffect(() => {
        if (!quickAddType) {
            setQuickAddShowAll(false);
            setQuickAddForm({});
        }
    }, [quickAddType]);


    // Fetch Audit Logs to resolve Creator & Last Modified User info
    const fetchLogs = async () => {
        if (!isOpen || !dataOwnerId) return;
        setLoadingLogs(true);
        try {
            const q = query(
                collection(db, 'audit_logs'),
                where('ownerId', '==', dataOwnerId)
            );
            const snap = await getDocs(q);
            const mapping = {};
            snap.docs.forEach(doc => {
                const data = doc.data();
                if (data.docId) {
                    if (!mapping[data.docId]) mapping[data.docId] = [];
                    mapping[data.docId].push({
                        id: doc.id,
                        userName: data.userName || 'System',
                        date: data.date?.toDate ? data.date.toDate() : new Date(data.date),
                        action: data.action
                    });
                }
            });
            Object.keys(mapping).forEach(docId => {
                mapping[docId].sort((a, b) => a.date - b.date);
            });
            setAuditLogs(mapping);
        } catch (err) {
            console.error("Error fetching audit logs for Chart of Masters:", err);
        } finally {
            setLoadingLogs(false);
        }
    };

    useEffect(() => {
        fetchLogs();
    }, [isOpen, dataOwnerId]);

    // Thin Tab definitions — memoised so downstream memos/effects keep a stable identity.
    const tabs = useMemo(() => ([
        { id: 'ITEMS', label: 'Items (Products)', data: products, collectionName: 'products', hasGroups: true, groupCollection: 'stock_groups' },
        { id: 'LOTNUMBERS', label: 'Lot Numbers', data: lots, collectionName: 'lots', hasGroups: false },
        { id: 'CUSTOMERS', label: 'Customers', data: parties, collectionName: 'parties', hasGroups: true, groupCollection: 'party_groups' },
        { id: 'INDIRECT_EXPENSES', label: 'Indirect Expenses', data: expenses, collectionName: 'expenses', hasGroups: true, groupCollection: 'expense_groups' },
        { id: 'DIRECT_EXPENSES', label: 'Direct Expenses', data: directExpenses, collectionName: 'direct_expenses', hasGroups: true, groupCollection: 'expense_groups' },
        { id: 'INCOME_ACCOUNTS', label: 'Income Accounts', data: incomeAccounts, collectionName: 'income_accounts', hasGroups: false },
        { id: 'CAPITAL_ACCOUNTS', label: 'Capital Accounts', data: capitalAccounts, collectionName: 'capital_accounts', hasGroups: false },
        { id: 'CASH_BANK', label: 'Cash / Bank', data: accounts, collectionName: 'accounts', hasGroups: true }, // Grouped by 'type'
        { id: 'FIXED_ASSETS', label: 'Fixed Assets', data: assetAccounts, collectionName: 'asset_accounts', hasGroups: false },
        { id: 'LOCATIONS', label: 'Locations', data: locations, collectionName: 'locations', hasGroups: false },
        { id: 'TAX_RATES', label: 'Tax Rates', data: taxRates, collectionName: 'tax_rates', hasGroups: false },
        { id: 'STAFF', label: 'Staff', data: staff, collectionName: 'staff', hasGroups: false },
        { id: 'UNITS', label: 'Units', data: units, collectionName: 'units', hasGroups: false },
        // Aggregate view (not a collection of its own)
        { id: 'ALL_MASTERS', label: 'List Of All Masters', data: [], collectionName: null, hasGroups: false, isAllList: true }
    ]), [products, lots, parties, expenses, directExpenses, incomeAccounts, capitalAccounts, accounts, assetAccounts, locations, taxRates, staff, units]);

    const currentTab = useMemo(() => tabs.find(t => t.id === activeTab), [tabs, activeTab]);

    // Voucher Count Aggregator
    const getVoucherCount = (tabId, itemId) => {
        let count = 0;
        const idLower = String(itemId).toLowerCase();

        switch (tabId) {
            case 'ITEMS':
                invoices.forEach(inv => {
                    if (inv.items?.some(i => String(i.productId).toLowerCase() === idLower)) count++;
                });
                stockJournals.forEach(sj => {
                    if (String(sj.productId).toLowerCase() === idLower) count++;
                    if (sj.items?.some(i => String(i.productId).toLowerCase() === idLower)) count++;
                    if (sj.components?.some(c => String(c.productId).toLowerCase() === idLower)) count++;
                });
                break;

            case 'LOTNUMBERS':
                invoices.forEach(inv => {
                    if (String(inv.lotId).toLowerCase() === idLower) count++;
                    if (inv.items?.some(i => String(i.lotId).toLowerCase() === idLower)) count++;
                });
                stockJournals.forEach(sj => {
                    if (String(sj.lotId).toLowerCase() === idLower) count++;
                    if (sj.items?.some(i => String(i.lotId).toLowerCase() === idLower)) count++;
                    if (sj.components?.some(c => String(c.lotId).toLowerCase() === idLower)) count++;
                });
                break;

            case 'CUSTOMERS':
                invoices.forEach(inv => {
                    if (String(inv.partyId).toLowerCase() === idLower || String(inv.addlExpCreditId).toLowerCase() === idLower) count++;
                });
                payments.forEach(pay => {
                    if (String(pay.partyId).toLowerCase() === idLower || pay.splits?.some(s => String(s.targetId).toLowerCase() === idLower)) count++;
                });
                journalVouchers.forEach(jv => {
                    if (String(jv.drId).toLowerCase() === idLower || String(jv.crId).toLowerCase() === idLower || jv.rows?.some(r => String(r.id).toLowerCase() === idLower)) count++;
                });
                break;

            case 'INDIRECT_EXPENSES':
                invoices.forEach(inv => {
                    if (String(inv.expenseId).toLowerCase() === idLower || String(inv.addlExpCreditId).toLowerCase() === idLower) count++;
                });
                payments.forEach(pay => {
                    if (String(pay.expenseId).toLowerCase() === idLower || pay.splits?.some(s => String(s.targetId).toLowerCase() === idLower)) count++;
                });
                journalVouchers.forEach(jv => {
                    if (String(jv.drId).toLowerCase() === idLower || String(jv.crId).toLowerCase() === idLower || jv.rows?.some(r => String(r.id).toLowerCase() === idLower)) count++;
                });
                break;

            case 'DIRECT_EXPENSES':
                invoices.forEach(inv => {
                    if (String(inv.directExpenseId).toLowerCase() === idLower || inv.items?.some(i => String(i.directExpenseId).toLowerCase() === idLower)) count++;
                });
                payments.forEach(pay => {
                    if (pay.splits?.some(s => String(s.targetId).toLowerCase() === idLower)) count++;
                });
                journalVouchers.forEach(jv => {
                    if (String(jv.drId).toLowerCase() === idLower || String(jv.crId).toLowerCase() === idLower || jv.rows?.some(r => String(r.id).toLowerCase() === idLower)) count++;
                });
                break;

            case 'INCOME_ACCOUNTS':
                invoices.forEach(inv => {
                    if (String(inv.incomeId).toLowerCase() === idLower || String(inv.addlExpCreditId).toLowerCase() === idLower) count++;
                });
                payments.forEach(pay => {
                    if (pay.splits?.some(s => String(s.targetId).toLowerCase() === idLower)) count++;
                });
                journalVouchers.forEach(jv => {
                    if (String(jv.drId).toLowerCase() === idLower || String(jv.crId).toLowerCase() === idLower || jv.rows?.some(r => String(r.id).toLowerCase() === idLower)) count++;
                });
                break;

            case 'CAPITAL_ACCOUNTS':
                payments.forEach(pay => {
                    if (pay.splits?.some(s => String(s.targetId).toLowerCase() === idLower)) count++;
                });
                journalVouchers.forEach(jv => {
                    if (String(jv.drId).toLowerCase() === idLower || String(jv.crId).toLowerCase() === idLower || jv.rows?.some(r => String(r.id).toLowerCase() === idLower)) count++;
                });
                break;

            case 'CASH_BANK':
                invoices.forEach(inv => {
                    if (String(inv.addlExpCreditId).toLowerCase() === idLower) count++;
                });
                payments.forEach(pay => {
                    if (String(pay.accountId).toLowerCase() === idLower || String(pay.toAccountId).toLowerCase() === idLower || pay.splits?.some(s => String(s.targetId).toLowerCase() === idLower)) count++;
                });
                journalVouchers.forEach(jv => {
                    if (String(jv.drId).toLowerCase() === idLower || String(jv.crId).toLowerCase() === idLower || jv.rows?.some(r => String(r.id).toLowerCase() === idLower)) count++;
                });
                break;

            case 'FIXED_ASSETS':
                payments.forEach(pay => {
                    if (pay.splits?.some(s => String(s.targetId).toLowerCase() === idLower)) count++;
                });
                journalVouchers.forEach(jv => {
                    if (String(jv.drId).toLowerCase() === idLower || String(jv.crId).toLowerCase() === idLower || jv.rows?.some(r => String(r.id).toLowerCase() === idLower)) count++;
                });
                break;
        }

        return count;
    };

    // Helper to resolve User and Date Metadata
    const getUserMetadata = (itemId) => {
        const logs = auditLogs[itemId] || [];
        if (logs.length === 0) return { creator: 'Admin', modifier: 'Admin', date: 'N/A', lastModified: 'Admin' };

        const creatorLog = logs.find(l => l.action === 'CREATED') || logs[0];
        const modifierLog = logs[logs.length - 1];

        return {
            creator: creatorLog.userName,
            creatorDate: creatorLog.date.toLocaleDateString(),
            modifier: modifierLog.userName,
            modifierDate: modifierLog.date.toLocaleDateString(),
            lastModified: `${modifierLog.userName} on ${modifierLog.date.toLocaleDateString()}`
        };
    };

    // Voucher-use index — ONE pass over the vouchers per tab instead of rescanning
    // every voucher for every master row. The old O(rows × vouchers) loop ran on each
    // keystroke of the search box and was the main reason Manage Masters felt slow.
    const voucherCountIndex = useMemo(() => {
        const idx = new Map();
        // Counts each *voucher* once per matched id (mirrors getVoucherCount semantics).
        const addUnique = (values) => {
            const seen = new Set();
            (values || []).forEach(v => {
                const k = String(v ?? '').toLowerCase();
                if (k) seen.add(k);
            });
            seen.forEach(k => idx.set(k, (idx.get(k) || 0) + 1));
        };

        switch (activeTab) {
            case 'ITEMS':
                invoices.forEach(inv => addUnique((inv.items || []).map(i => i.productId)));
                stockJournals.forEach(sj => {
                    addUnique([sj.productId]);
                    addUnique((sj.items || []).map(i => i.productId));
                    addUnique((sj.components || []).map(c => c.productId));
                });
                break;
            case 'LOTNUMBERS':
                invoices.forEach(inv => {
                    addUnique([inv.lotId]);
                    addUnique((inv.items || []).map(i => i.lotId));
                });
                stockJournals.forEach(sj => {
                    addUnique([sj.lotId]);
                    addUnique((sj.items || []).map(i => i.lotId));
                    addUnique((sj.components || []).map(c => c.lotId));
                });
                break;
            case 'CUSTOMERS':
                invoices.forEach(inv => addUnique([inv.partyId, inv.addlExpCreditId]));
                payments.forEach(pay => addUnique([pay.partyId, ...(pay.splits || []).map(s => s.targetId)]));
                journalVouchers.forEach(jv => addUnique([jv.drId, jv.crId, ...(jv.rows || []).map(r => r.id)]));
                break;
            case 'INDIRECT_EXPENSES':
                invoices.forEach(inv => addUnique([inv.expenseId, inv.addlExpCreditId]));
                payments.forEach(pay => addUnique([pay.expenseId, ...(pay.splits || []).map(s => s.targetId)]));
                journalVouchers.forEach(jv => addUnique([jv.drId, jv.crId, ...(jv.rows || []).map(r => r.id)]));
                break;
            case 'DIRECT_EXPENSES':
                invoices.forEach(inv => addUnique([inv.directExpenseId, ...(inv.items || []).map(i => i.directExpenseId)]));
                payments.forEach(pay => addUnique((pay.splits || []).map(s => s.targetId)));
                journalVouchers.forEach(jv => addUnique([jv.drId, jv.crId, ...(jv.rows || []).map(r => r.id)]));
                break;
            case 'INCOME_ACCOUNTS':
                invoices.forEach(inv => addUnique([inv.incomeId, inv.addlExpCreditId]));
                payments.forEach(pay => addUnique((pay.splits || []).map(s => s.targetId)));
                journalVouchers.forEach(jv => addUnique([jv.drId, jv.crId, ...(jv.rows || []).map(r => r.id)]));
                break;
            case 'CAPITAL_ACCOUNTS':
                payments.forEach(pay => addUnique((pay.splits || []).map(s => s.targetId)));
                journalVouchers.forEach(jv => addUnique([jv.drId, jv.crId, ...(jv.rows || []).map(r => r.id)]));
                break;
            case 'CASH_BANK':
                invoices.forEach(inv => addUnique([inv.addlExpCreditId]));
                payments.forEach(pay => addUnique([pay.accountId, pay.toAccountId, ...(pay.splits || []).map(s => s.targetId)]));
                journalVouchers.forEach(jv => addUnique([jv.drId, jv.crId, ...(jv.rows || []).map(r => r.id)]));
                break;
            case 'FIXED_ASSETS':
                payments.forEach(pay => addUnique((pay.splits || []).map(s => s.targetId)));
                journalVouchers.forEach(jv => addUnique([jv.drId, jv.crId, ...(jv.rows || []).map(r => r.id)]));
                break;
            default:
                break;
        }
        return idx;
    }, [activeTab, invoices, payments, journalVouchers, stockJournals]);

    // Grouping & Sorting logic
    const groupedMap = useMemo(() => {
        if (!currentTab) return {};

        const q = searchTerm.trim().toLowerCase();
        const tokens = q ? q.split(/\s+/) : [];
        const filtered = currentTab.data.filter(item => {
            if (tokens.length === 0) return true;
            const hay = `${item.name || ''} ${item.group || item.type || ''} ${item.hscode || ''} ${item.trn || ''} ${item.mobile || ''} ${item.email || ''} ${item.address || ''} ${item.description || ''} ${item.symbol || ''} ${item.passportNumber || ''} ${item.idNumber || ''}`.toLowerCase();
            return tokens.every(t => hay.includes(t));
        });

        const mapped = filtered.map(item => {
            let groupName = 'Primary';
            if (activeTab === 'CASH_BANK') {
                groupName = item.type === 'bank' ? 'Cash/Bank' : item.type ? String(item.type).toUpperCase() : 'Primary';
            } else if (item.group) {
                groupName = item.group;
            }

            const meta = getUserMetadata(item.id);
            return {
                ...item,
                groupName,
                voucherCount: voucherCountIndex.get(String(item.id).toLowerCase()) || 0,
                createdBy: meta.lastModified
            };
        });

        const groups = {};

        // Resolve and pre-populate all base groups to show empty ones
        let baseGroups = [];
        if (activeTab === 'ITEMS') {
            baseGroups = withPrimary(stockGroups.map(g => g.name));
        } else if (activeTab === 'CUSTOMERS') {
            baseGroups = withPrimary(partyGroups.map(g => g.name));
        } else if (activeTab === 'INDIRECT_EXPENSES' || activeTab === 'DIRECT_EXPENSES') {
            baseGroups = withPrimary(expenseGroups.map(g => g.name));
        } else if (activeTab === 'CASH_BANK') {
            baseGroups = ['Cash/Bank', 'CURRENT_ASSET', 'FIXED_ASSET', 'EXPENSE', 'OTHER'];
        }

        const uniqueBaseGroups = Array.from(new Set(baseGroups.filter(Boolean)));
        uniqueBaseGroups.forEach(gName => {
            const gLow = gName.toLowerCase();
            if (tokens.length === 0 || tokens.every(t => gLow.includes(t))) {
                groups[gName] = [];
            }
        });

        mapped.forEach(item => {
            if (!groups[item.groupName]) groups[item.groupName] = [];
            groups[item.groupName].push(item);
        });

        // Sort items inside each group (respecting A→Z / Z→A toggle)
        const dir = allMastersSort === 'asc' ? 1 : -1;
        Object.keys(groups).forEach(gName => {
            groups[gName].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }) * dir);
        });

        return groups;
    }, [currentTab, searchTerm, activeTab, allMastersSort, auditLogs, invoices, payments, journalVouchers, stockJournals, stockGroups, partyGroups, expenseGroups, voucherCountIndex]);

    // ── LIST OF ALL MASTERS ───────────────────────────────────────────────────
    // Flattens every tab into ONE list: master name + its type + its group name.
    // No balances are pulled here — names / groups / types only (keeps it cheap).
    const allMastersList = useMemo(() => {
        const rows = [];
        const sourceTabs = tabs.filter(t => !t.isAllList);
        for (const tab of sourceTabs) {
            for (const item of (tab.data || [])) {
                let groupName = 'Primary';
                if (tab.id === 'CASH_BANK') {
                    groupName = item.type === 'bank' ? 'Cash/Bank' : (item.type ? String(item.type).toUpperCase() : 'Primary');
                } else if (item.group) {
                    groupName = item.group;
                }
                // Everything textual on the record feeds the global search (address, TRN,
                // email, mobile, HS code, description, symbol…) — not just the name.
                const searchBlob = Object.entries(item)
                    .filter(([k, v]) => k !== 'id' && k !== 'userId' && k !== 'ownerId' && k !== 'name_lowercase' && (typeof v === 'string' || typeof v === 'number'))
                    .map(([, v]) => String(v))
                    .join(' ');
                rows.push({
                    key: `${tab.id}::${item.id}`,
                    id: item.id,
                    name: item.name || '(Unnamed)',
                    typeId: tab.id,
                    typeLabel: tab.label,
                    collectionName: tab.collectionName,
                    groupName,
                    item,
                    searchBlob,
                    openingQty: toNumOrNull(item.openingStock),
                    openingValue: toNumOrNull(item.openingBalance)
                });
            }
        }
        return rows;
    }, [products, lots, parties, expenses, directExpenses, incomeAccounts, capitalAccounts, accounts, assetAccounts, locations, taxRates, staff, units]);

    // Type chips with counts for the aggregate view
    const allMastersTypes = useMemo(() => {
        const counts = new Map();
        allMastersList.forEach(r => counts.set(r.typeId, (counts.get(r.typeId) || 0) + 1));
        return Array.from(counts.entries()).map(([id, count]) => ({
            id,
            count,
            label: tabs.find(t => t.id === id)?.label || id
        }));
    }, [allMastersList, tabs]);

    // Power filter (space-separated tokens all must match) + A→Z / Z→A sorting
    const filteredAllMasters = useMemo(() => {
        const q = deferredAllMastersSearch.trim().toLowerCase();
        const tokens = q ? q.split(/\s+/) : [];
        const rows = allMastersList.filter(r => {
            if (allMastersType !== 'ALL' && r.typeId !== allMastersType) return false;
            if (tokens.length === 0) return true;
            const hay = `${r.name} ${r.typeLabel} ${r.groupName} ${r.searchBlob || ''}`.toLowerCase();
            return tokens.every(t => hay.includes(t));
        });
        const dir = allMastersSort === 'asc' ? 1 : -1;
        rows.sort((a, b) => {
            const n = String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' });
            if (n !== 0) return n * dir;
            return String(a.typeLabel).localeCompare(String(b.typeLabel)) * dir;
        });
        return rows;
    }, [allMastersList, deferredAllMastersSearch, allMastersType, allMastersSort]);

    const renderFieldGrid = (fields, values, onChange, cols = 'grid-cols-1 sm:grid-cols-2') => (
        <div className={`grid ${cols} gap-2.5`}>
            {fields.map(field => (
                <div key={field.key} className={`block ${field.colorKey ? 'p-2.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2' : ''}`}>
                    <span className="text-[10px] font-bold uppercase tracking-wide text-slate-600 block leading-snug">
                        {field.label}{field.required ? ' *' : ''}
                    </span>
                    {field.type === 'select' ? (
                        <select
                            value={values[field.key] ?? (field.colorKey ? 'Yes' : '')}
                            onChange={(e) => onChange(field.key, e.target.value)}
                            className="mt-0.5 w-full border border-slate-200 rounded-lg px-2 py-1.5 text-sm font-medium focus:border-[#005994] outline-none bg-white"
                        >
                            <option value="">Select...</option>
                            {(field.options || []).map(opt => (
                                <option key={opt} value={opt}>{opt}</option>
                            ))}
                        </select>
                    ) : (
                        <input
                            type={field.type}
                            value={values[field.key] ?? ''}
                            onChange={(e) => onChange(field.key, e.target.value)}
                            className="mt-0.5 w-full border border-slate-200 rounded-lg px-2 py-1.5 text-sm font-semibold focus:border-[#005994] outline-none bg-white"
                        />
                    )}
                    {field.colorKey && (
                        <div className="pt-1 border-t border-slate-200/70">
                            <span className="text-[9px] font-black uppercase tracking-wider text-slate-400 block mb-1">
                                Box Background Colour:
                            </span>
                            <GroupColorSelect
                                compact
                                value={values[field.colorKey] || 'original'}
                                onChange={(v) => onChange(field.colorKey, v)}
                            />
                        </div>
                    )}
                </div>
            ))}
        </div>
    );

    // The single "type" control shown in the minimal create dialog:
    //  • ledger  -> Under Group (or Account Type for cash/bank)
    //  • group   -> Parent Group (stock groups only)
    const createTypeField = useMemo(() => {
        if (quickAddType === 'group') {
            if (currentTab?.groupCollection === 'stock_groups') {
                return { key: 'parent', label: 'Parent Group', options: withPrimary([...(stockGroups || []).map(g => g.name), ...(products || []).map(p => p.group)]) };
            }
            return null;
        }
        if (quickAddType === 'ledger') {
            if (activeTab === 'CASH_BANK') {
                return { key: 'type', label: 'Account Type', options: ['bank', 'current_asset', 'fixed_asset', 'expense', 'other'] };
            }
            if (currentTab?.groupCollection) {
                const itemGroups =
                    currentTab.groupCollection === 'stock_groups' ? (products || []).map(p => p.group)
                        : currentTab.groupCollection === 'party_groups' ? (parties || []).map(p => p.group)
                            : currentTab.groupCollection === 'expense_groups' ? [...(expenses || []).map(e => e.group), ...(directExpenses || []).map(e => e.group)]
                                : [];
                return { key: 'group', label: 'Under Group', options: withPrimary([...groupArrayFor(currentTab.groupCollection).map(g => g.name), ...itemGroups]) };
            }
        }
        return null;
    }, [quickAddType, activeTab, currentTab, stockGroups, partyGroups, expenseGroups, products, parties, expenses, directExpenses]);

    const createDetailFields = useMemo(() => {
        const selectedParentVal = quickAddForm?.parent ?? quickAddTargetGroup ?? 'Primary';
        const base = quickAddType === 'group'
            ? groupFieldsFor(currentTab?.groupCollection, selectedParentVal)
            : (editFields[activeTab] || []);
        const skip = ['name', createTypeField?.key].filter(Boolean);
        return base.filter(f => !skip.includes(f.key));
    }, [quickAddType, activeTab, currentTab, editFields, groupEditFields, createTypeField, quickAddForm?.parent, quickAddTargetGroup, stockGroups]);

    const toggleFullDetails = () => {
        const next = !quickAddShowAll;
        if (next) {
            setQuickAddForm(prev => {
                const isStockGroup = quickAddType === 'group' && currentTab?.groupCollection === 'stock_groups';
                const stockDefaults = isStockGroup
                    ? {
                        ...STOCK_GROUP_FLAG_KEYS.reduce((acc, k) => {
                            acc[k] = prev[k] === 'No' ? 'No' : 'Yes';
                            return acc;
                        }, {}),
                        ...STOCK_GROUP_COLOR_KEYS.reduce((acc, ck) => {
                            acc[ck] = prev[ck] || 'original';
                            return acc;
                        }, {})
                    }
                    : {};
                return {
                    ...prev,
                    ...stockDefaults,
                    name: quickAddName,
                    ...(createTypeField ? { [createTypeField.key]: prev[createTypeField.key] ?? quickAddTargetGroup ?? (isStockGroup ? 'Primary' : '') } : {})
                };
            });
        }
        setQuickAddShowAll(next);
    };

    // Create dialog submit:
    //  • minimal mode -> the original one-field quick-add path (unchanged behaviour)
    //  • full details -> App handlers, so the complete Create / Alter Masters rules
    //    (duplicate guard, payload build, audit log) are applied.
    const handleCreateSubmit = async (e) => {
        e.preventDefault();
        if (!quickAddShowAll) return handleQuickAddSubmit(e);

        const isGroup = quickAddType === 'group';
        const coll = isGroup ? currentTab?.groupCollection : currentTab?.collectionName;
        const name = String(quickAddForm.name ?? '').trim();
        if (!name) { setRowMsg({ type: 'error', text: 'Name is required.' }); return; }
        if (!coll) { setRowMsg({ type: 'error', text: 'This list cannot take new records.' }); return; }

        const payload = { ...quickAddForm, name };
        if (isGroup && coll === 'stock_groups') {
            const rawParent = String(payload.parent ?? quickAddTargetGroup ?? '').trim();
            payload.parent = (!rawParent || rawParent.toLowerCase() === 'primary') ? 'Primary' : rawParent;
            STOCK_GROUP_FLAG_KEYS.forEach(k => {
                payload[k] = payload[k] === 'No' ? 'No' : 'Yes';
            });
            STOCK_GROUP_COLOR_KEYS.forEach(ck => {
                payload[ck] = payload[ck] || 'original';
            });
        }
        if (isGroup && coll !== 'stock_groups' && !payload.addValues) payload.addValues = 'No';
        if (!isGroup && currentTab?.groupCollection && !payload.group) payload.group = quickAddTargetGroup || 'Primary';

        setSavingQuickAdd(true);
        setRowMsg(null);
        try {
            const res = isGroup
                ? await onChartGroupCreate?.(coll, payload)
                : await onChartCreate?.(coll, payload);
            if (res?.ok) {
                setQuickAddType(null);
                setQuickAddShowAll(false);
                setQuickAddForm({});
                setQuickAddName('');
                fetchLogs();
                setRowMsg({ type: 'success', text: `Created: "${name}"` });
            } else if (!res?.cancelled) {
                setRowMsg({ type: 'error', text: res?.error || 'Create failed.' });
            }
        } finally {
            setSavingQuickAdd(false);
        }
    };

    // Handle Quick Adding to Firestore Database
    // ‼️ This is the "save with just the name" path. It used to call addDoc() directly,
    // which bypassed the App-level duplicate guard — that is how two identical ledgers
    // (e.g. "ABBAD SALARY") could be created. It now ALWAYS goes through the same
    // handlers as the full form, so duplicate / near-duplicate rules always apply.
    const handleQuickAddSubmit = async (e) => {
        e.preventDefault();
        if (!quickAddName.trim()) return;

        setSavingQuickAdd(true);
        setRowMsg(null);
        let created = false;
        try {
            if (quickAddType === 'group') {
                // ADDING A GROUP
                const coll = currentTab.groupCollection;
                if (!coll) return;

                const rawChosenParent = String(quickAddForm.parent ?? quickAddTargetGroup ?? '').trim();
                const normalizedParent = (!rawChosenParent || rawChosenParent.toLowerCase() === 'primary') ? 'Primary' : rawChosenParent;

                const payload = {
                    name: quickAddName.trim(),
                    name_lowercase: quickAddName.trim().toLowerCase(),
                    userId: dataOwnerId,
                    ...(coll === 'stock_groups' ? {
                        parent: normalizedParent,
                        shouldQuantities: 'Yes',
                        shouldValues: 'Yes',
                        addInwardQty: 'Yes',
                        addInwardValue: 'Yes',
                        addOutwardQty: 'Yes',
                        addOutwardValue: 'Yes',
                        addClosingQty: 'Yes',
                        addClosingValue: 'Yes',
                        colorOpeningQty: 'original',
                        colorOpeningValue: 'original',
                        colorInwardQty: 'original',
                        colorInwardValue: 'original',
                        colorOutwardQty: 'original',
                        colorOutwardValue: 'original',
                        colorClosingQty: 'original',
                        colorClosingValue: 'original'
                    } : { addValues: 'No' })
                };

                const res = await onChartGroupCreate?.(coll, payload);
                if (res?.ok) {
                    created = true;
                    setQuickAddName('');
                    setQuickAddForm({});
                    setRowMsg({ type: 'success', text: `Created group: "${payload.name}"` });
                } else if (!res?.cancelled) {
                    setRowMsg({ type: 'error', text: res?.error || 'Create failed.' });
                }

            } else if (quickAddType === 'ledger') {
                // ADDING A LEDGER / ITEM
                const coll = currentTab.collectionName;
                const payload = {
                    name: quickAddName.trim(),
                    name_lowercase: quickAddName.trim().toLowerCase(),
                    userId: dataOwnerId,
                    ...(currentTab.hasGroups ? { group: quickAddTargetGroup } : {})
                };

                // Add default properties depending on Master Type
                if (coll === 'products') {
                    payload.currentStock = 0;
                    payload.openingStock = 0;
                    payload.openingRate = 0;
                    payload.openingBalance = 0;
                } else if (coll === 'parties' || coll === 'accounts') {
                    payload.openingBalance = 0;
                    payload.balance = 0;
                    if (coll === 'accounts') {
                        // Cash/bank mapping
                        payload.type = quickAddTargetGroup === 'Cash/Bank' ? 'bank' : quickAddTargetGroup.toLowerCase() || 'bank';
                    }
                } else if (coll === 'capital_accounts' || coll === 'asset_accounts') {
                    payload.openingBalance = 0;
                } else if (coll === 'lots') {
                    payload.status = 'Open';
                    payload.description = '';
                }

                // Guarded path: duplicate / near-duplicate check + audit log happen in App.
                const res = await onChartCreate?.(coll, payload);
                if (res?.ok) {
                    created = true;
                    setQuickAddName('');
                    setQuickAddForm({});
                    setRowMsg({ type: 'success', text: `Created: "${payload.name}"` });
                } else if (!res?.cancelled) {
                    setRowMsg({ type: 'error', text: res?.error || 'Create failed.' });
                }
            }

            // Keep the dialog open when the create was blocked, so the reason stays visible.
            if (created) {
                setQuickAddName('');
                setQuickAddType(null);
                // Refresh logs to fetch creation metadata immediately
                fetchLogs();
            }
        } catch (err) {
            alert("Error saving master: " + err.message);
        } finally {
            setSavingQuickAdd(false);
        }
    };

    // ── Type-a-letter jump: as soon as the search changes, scroll the first record
    // whose name starts with it into view and flash it (Tally-style jump).
    // Placed here (after groupedMap) so nothing is read before initialisation.
    useEffect(() => {
        const term = String(searchTerm || '').trim().toLowerCase();
        if (!isOpen) return;
        if (!term) { lastJumpTermRef.current = ''; return; }
        if (lastJumpTermRef.current === term) return;
        lastJumpTermRef.current = term;

        let first = null;
        Object.keys(groupedMap).some(g => {
            const hit = (groupedMap[g] || []).find(it => String(it.name || '').toLowerCase().startsWith(term));
            if (hit) { first = hit; return true; }
            return false;
        });
        if (!first || !listScrollRef.current) return;
        const el = listScrollRef.current.querySelector(`[data-row-id="${first.id}"]`);
        if (!el) return;
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        setFlashRowId(first.id);
        const t = setTimeout(() => setFlashRowId(null), 1200);
        return () => clearTimeout(t);
    }, [searchTerm, groupedMap, isOpen]);

    // ── External "open this record for editing" (e.g. after a ledger Move, or any
    // screen that wants a specific master opened in Chart of Masters).
    useEffect(() => {
        if (!isOpen || !autoEditId || !autoEditCollection) return;
        const tab = tabs.find(t => t.collectionName === autoEditCollection);
        if (!tab) { onAutoEditHandled?.(); return; }
        const record = (tab.data || []).find(r => r.id === autoEditId);
        if (!record) { onAutoEditHandled?.(); return; }

        if (tab.id !== activeTab) setActiveTab(tab.id);

        const next = {};
        (editFields[tab.id] || []).forEach(f => {
            const v = record[f.key];
            next[f.key] = (v === undefined || v === null) ? '' : v;
        });
        if (tab.id === 'CUSTOMERS') {
            next.banks = Array.isArray(record.banks) ? record.banks.map(b => ({ ...b })) : [];
        }

        let gName = 'Primary';
        if (tab.id === 'CASH_BANK') {
            gName = record.type === 'bank' ? 'Cash/Bank' : record.type ? String(record.type).toUpperCase() : 'Primary';
        } else if (record.group) {
            gName = record.group;
        }

        setExpandedGroups(prev => { const n = new Set(prev); n.add(gName); return n; });
        setEditForm(next);
        setMoveType('');
        setRowMsg(null);
        setEditingRowId(record.id);
        setEditingGroupName(null);
        onAutoEditHandled?.();
    }, [isOpen, autoEditId, autoEditCollection, activeTab, tabs, editFields, onAutoEditHandled]);

    if (!isOpen) return null;

    const sortDir = allMastersSort === 'asc' ? 1 : -1;
    const groupNamesList = Object.keys(groupedMap).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }) * sortDir);
    const sectionFilteredCount = Object.values(groupedMap).reduce((s, arr) => s + arr.length, 0);
    const topSearchValue = activeTab === 'ALL_MASTERS' ? allMastersSearch : searchTerm;
    const topFilteredCount = activeTab === 'ALL_MASTERS' ? filteredAllMasters.length : sectionFilteredCount;
    const topTotalCount = activeTab === 'ALL_MASTERS' ? allMastersList.length : (currentTab?.data?.length || 0);

    return (
        <div className="fixed inset-0 bg-white z-[1000] flex flex-col animate-in fade-in duration-200">
            <div className="w-full h-full flex flex-col overflow-hidden">
                
                {/* Header */}
                <div className="px-6 py-4 bg-[#005994] text-white flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                        <h2 className="text-xl font-bold tracking-wide uppercase truncate">
                            {activeTab === 'ALL_MASTERS' ? 'List Of All Masters' : `Manage ${currentTab?.label || ''}`}
                        </h2>
                        <p className="text-xs text-white/70 mt-0.5">
                            {activeTab === 'ALL_MASTERS'
                                ? `${allMastersList.length} masters across ${tabs.filter(t => !t.isAllList).length} sections`
                                : `${currentTab?.data?.length || 0} records · groups, voucher counts and modification logs`}
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {/* Master section selector (replaces the old tab strip) */}
                        <div className="flex items-center bg-white/10 rounded-xl px-2 py-1 border border-white/15">
                            <span className="text-[9px] font-black uppercase tracking-widest text-white/60 px-1">Master</span>
                            <select
                                value={activeTab === 'ALL_MASTERS' ? '' : activeTab}
                                onChange={(e) => {
                                    const id = e.target.value;
                                    if (!id) return;
                                    setActiveTab(id);
                                    setSearchTerm('');
                                    setAllMastersSearch('');
                                    setAllMastersType('ALL');
                                }}
                                className="bg-transparent text-white text-xs font-black uppercase tracking-wide outline-none cursor-pointer max-w-[190px] [&>option]:text-slate-900 [&>option]:bg-white"
                                title="Choose the master section to manage"
                            >
                                <option value="">Select section…</option>
                                {tabs.filter(t => !t.isAllList).map(tab => (
                                    <option key={tab.id} value={tab.id}>
                                        {tab.label} ({tab.data?.length || 0})
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Always-visible flat list of every master */}
                        <button
                            onClick={() => { setActiveTab('ALL_MASTERS'); setSearchTerm(''); }}
                            className={`px-3 py-1.5 rounded-xl text-xs font-black uppercase tracking-wide border transition-colors ${activeTab === 'ALL_MASTERS' ? 'bg-amber-400 text-amber-950 border-amber-300' : 'bg-white/10 hover:bg-white/20 text-white border-white/15'}`}
                            title="Open the list and details of all masters"
                        >
                            List Of All Masters <span className="opacity-70">{allMastersList.length}</span>
                        </button>

                        {/* Unified Power Search + Sort + Filtered Count in Top Bar */}
                        <div className="flex items-center gap-1.5 bg-white/15 rounded-xl px-2.5 py-1 border border-white/15">
                            <Search size={14} className="text-white/70 shrink-0" />
                            <input
                                type="text"
                                placeholder={activeTab === 'ALL_MASTERS' ? 'Power filter: name, type, group, details…' : `Power filter ${currentTab?.label || 'masters'}: name, group, details…`}
                                value={topSearchValue}
                                onChange={(e) => {
                                    const v = e.target.value;
                                    if (activeTab === 'ALL_MASTERS') setAllMastersSearch(v);
                                    else setSearchTerm(v);
                                }}
                                className="bg-transparent border-none text-white text-xs font-semibold focus:outline-none placeholder-white/55 w-52 sm:w-64"
                                title="Space-separated power filter across name, type, group, TRN, mobile, email, address, HS code…"
                            />
                            {topSearchValue && (
                                <button
                                    onClick={() => {
                                        if (activeTab === 'ALL_MASTERS') setAllMastersSearch('');
                                        else setSearchTerm('');
                                    }}
                                    className="hover:bg-white/15 p-0.5 rounded text-white/85"
                                    title="Clear filter"
                                >
                                    <X size={12} />
                                </button>
                            )}
                            <span className="h-4 w-px bg-white/20 mx-0.5" />
                            <button
                                onClick={() => setAllMastersSort(s => (s === 'asc' ? 'desc' : 'asc'))}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[11px] font-black uppercase tracking-wide transition-colors shrink-0"
                                title="Toggle A → Z / Z → A sorting"
                            >
                                {allMastersSort === 'asc' ? <ArrowUpAZ size={13} /> : <ArrowDownZA size={13} />}
                                <span>{allMastersSort === 'asc' ? 'A → Z' : 'Z → A'}</span>
                            </button>
                            <span
                                className="px-2 py-0.5 rounded-lg bg-white/10 text-[11px] font-black text-white/95 whitespace-nowrap tabular-nums"
                                title="Filtered results / total records"
                            >
                                {topFilteredCount} / {topTotalCount}
                            </span>
                        </div>

                        <button
                            onClick={() => {
                                setIsDetailedView(prev => !prev);
                                setExpandedGroups(new Set());
                            }}
                            className="bg-white/15 hover:bg-white/20 text-white text-xs font-black px-3 py-1.5 rounded-xl border border-white/10 transition-colors uppercase tracking-wider"
                            title="Toggle Detailed or Condensed View"
                        >
                            {isDetailedView ? 'Cond View' : 'Dtl View'}
                        </button>

                        {loadingLogs && (
                            <div className="flex items-center gap-1.5 bg-white/10 px-3 py-1 rounded-full text-xs animate-pulse">
                                <RefreshCw size={12} className="animate-spin" />
                                <span>Loading metadata...</span>
                            </div>
                        )}
                        <button 
                            onClick={onClose} 
                            className="p-2 hover:bg-white/10 rounded-full transition-colors"
                        >
                            <X size={20} />
                        </button>
                    </div>
                </div>

                {/* Details Table Content */}
                <div className="flex-1 overflow-y-auto px-6 py-4" ref={listScrollRef}>
                    {rowMsg && (
                        <div className={`mb-3 px-4 py-2 rounded-xl text-xs font-bold border ${rowMsg.type === 'error' ? 'bg-red-50 text-red-700 border-red-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}>
                            {rowMsg.text}
                        </div>
                    )}
                    {activeTab === 'ALL_MASTERS' ? (
                        /* ── LIST OF ALL MASTERS (flat, A→Z, filtered from top bar) ── */
                        <div className="flex flex-col gap-3 h-full min-h-0">
                            {/* Type chips */}
                            <div className="flex flex-wrap gap-1.5">
                                <button
                                    onClick={() => setAllMastersType('ALL')}
                                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold uppercase tracking-wide transition-colors ${allMastersType === 'ALL' ? 'bg-[#005994] text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                                >
                                    All Types <span className="opacity-70">{allMastersList.length}</span>
                                </button>
                                {allMastersTypes.map(t => (
                                    <button
                                        key={t.id}
                                        onClick={() => setAllMastersType(t.id)}
                                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold uppercase tracking-wide transition-colors ${allMastersType === t.id ? 'bg-[#005994] text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                                    >
                                        {t.label} <span className="opacity-70">{t.count}</span>
                                    </button>
                                ))}
                            </div>

                            <div className="flex-1 min-h-0 overflow-y-auto border border-slate-100 rounded-xl">
                                <table className="w-full text-left border-collapse text-sm">
                                    <thead className="sticky top-0 z-10">
                                        <tr className="bg-slate-50 border-b border-slate-100">
                                            <th className="py-2.5 px-4 font-semibold text-slate-700 w-16">S.No.</th>
                                            <th
                                                onClick={() => setAllMastersSort(s => (s === 'asc' ? 'desc' : 'asc'))}
                                                className="py-2.5 px-6 font-semibold text-slate-700 cursor-pointer select-none hover:text-[#005994]"
                                                title="Sort by name"
                                            >
                                                <span className="inline-flex items-center gap-1.5">
                                                    Master Name
                                                    {allMastersSort === 'asc' ? <ArrowUpAZ size={13} /> : <ArrowDownZA size={13} />}
                                                </span>
                                            </th>
                                            <th className="py-2.5 px-6 font-semibold text-slate-700 w-56">Type</th>
                                            <th className="py-2.5 px-6 font-semibold text-slate-700 w-56">Group Name</th>
                                            <th className="py-2.5 px-4 font-semibold text-slate-700 text-right w-32 whitespace-nowrap">Opening Qty</th>
                                            <th className="py-2.5 px-4 font-semibold text-slate-700 text-right w-36 whitespace-nowrap">Opening Value</th>
                                            <th className="py-2.5 px-6 font-semibold text-slate-700 w-28" title="Click a row to edit (admin password required)">Edit</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {filteredAllMasters.length === 0 ? (
                                            <tr>
                                                <td colSpan={7} className="py-16 text-center text-slate-400 text-sm font-medium">
                                                    No master records match this filter.
                                                </td>
                                            </tr>
                                        ) : filteredAllMasters.map((r, idx) => (
                                            <React.Fragment key={r.key}>
                                                <tr
                                                    onClick={() => openAllMasterEditor(r)}
                                                    className={`border-b border-slate-100 cursor-pointer transition-colors ${allEditKey === r.key ? 'bg-amber-50' : 'hover:bg-[#005994]/5'}`}
                                                    title={`Click to edit "${r.name}" (admin password required)`}
                                                >
                                                    <td className="py-2 px-4 text-slate-400 font-bold">{idx + 1}</td>
                                                    <td className="py-2 px-6 font-bold text-slate-800 uppercase">
                                                        <span className="inline-flex items-center gap-1.5">
                                                            {allEditKey === r.key ? <ChevronDown size={13} className="text-amber-600" /> : <ChevronRight size={13} className="text-slate-300" />}
                                                            {r.name}
                                                        </span>
                                                    </td>
                                                    <td className="py-2 px-6 text-slate-600 font-semibold">{r.typeLabel}</td>
                                                    <td className="py-2 px-6 text-slate-600 font-semibold">{r.groupName}</td>
                                                    <td className={`py-2 px-4 text-right font-mono font-bold ${r.openingQty === null ? 'text-slate-300' : 'text-slate-700'}`}>
                                                        {formatOpening(r.openingQty)}
                                                    </td>
                                                    <td className={`py-2 px-4 text-right font-mono font-bold ${r.openingValue === null ? 'text-slate-300' : (r.openingValue < 0 ? 'text-red-600' : 'text-emerald-700')}`}>
                                                        {r.openingValue === null ? '—' : formatOpening(r.openingValue, 2)}
                                                    </td>
                                                    <td className="py-2 px-6">
                                                        <div className="flex items-center gap-2">
                                                            <span className={`inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wide ${allEditKey === r.key ? 'text-amber-700' : 'text-[#005994]'}`}>
                                                                <Pencil size={12} />
                                                                {allEditKey === r.key ? 'Editing' : 'Edit'}
                                                            </span>
                                                            <button
                                                                type="button"
                                                                onClick={(e) => { e.stopPropagation(); deleteAllMasterRow(r); }}
                                                                className="inline-flex items-center justify-center rounded-md border border-red-200 bg-red-50 p-1 text-red-600 hover:bg-red-100 hover:text-red-700 transition-colors"
                                                                title={`Delete "${r.name}" (admin password required · blocked if the ledger has vouchers)`}
                                                            >
                                                                <Trash2 size={12} />
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                                {allEditKey === r.key && (
                                                    <tr className="bg-amber-50/60 border-b-2 border-amber-200">
                                                        <td colSpan={7} className="p-4">
                                                            <div className="rounded-xl border border-amber-200 bg-white p-3 shadow-sm">
                                                                <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
                                                                    <span className="text-[11px] font-black uppercase tracking-wider text-amber-700">
                                                                        Editing {r.typeLabel} — {r.name}
                                                                    </span>
                                                                    <span className="text-[10px] text-slate-400 font-semibold whitespace-nowrap">Unlocked with admin password &middot; Esc = cancel</span>
                                                                </div>

                                                                {allEditMsg && (
                                                                    <div className={`mb-2 px-3 py-1.5 rounded-lg text-xs font-bold border ${allEditMsg.type === 'error' ? 'bg-red-50 text-red-700 border-red-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}>
                                                                        {allEditMsg.text}
                                                                    </div>
                                                                )}

                                                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                                                                    {(editFields[r.typeId] || []).map(field => (
                                                                        <label key={field.key} className="block">
                                                                            <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                                                                                {field.label}{field.required ? ' *' : ''}
                                                                            </span>
                                                                            {field.type === 'select' ? (
                                                                                <select
                                                                                    value={allEditForm[field.key] ?? ''}
                                                                                    onChange={(e) => setAllEditFieldSmart(field.key, e.target.value, r.typeId)}
                                                                                    onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); cancelAllMasterEdit(); } }}
                                                                                    className="mt-0.5 w-full border border-slate-200 rounded-lg px-2 py-1.5 text-sm font-medium focus:border-[#005994] outline-none bg-white"
                                                                                >
                                                                                    <option value="">Select...</option>
                                                                                    {(field.options || []).map(opt => (
                                                                                        <option key={opt} value={opt}>{opt}</option>
                                                                                    ))}
                                                                                </select>
                                                                            ) : (
                                                                                <input
                                                                                    type={field.type}
                                                                                    value={allEditForm[field.key] ?? ''}
                                                                                    onChange={(e) => setAllEditFieldSmart(field.key, e.target.value, r.typeId)}
                                                                                    onKeyDown={(e) => {
                                                                                        if (e.key === 'Enter') { e.preventDefault(); saveAllMasterRow(r); }
                                                                                        else if (e.key === 'Escape') { e.preventDefault(); cancelAllMasterEdit(); }
                                                                                    }}
                                                                                    className="mt-0.5 w-full border border-slate-200 rounded-lg px-2 py-1.5 text-sm font-semibold focus:border-[#005994] outline-none"
                                                                                />
                                                                            )}
                                                                        </label>
                                                                    ))}
                                                                </div>

                                                                {r.typeId === 'CUSTOMERS' && (
                                                                    <div className="mt-3 border-t border-slate-100 pt-3">
                                                                        <BankDetailsEditor
                                                                            value={allEditForm.banks || []}
                                                                            onChange={(rows) => setAllEditForm(prev => ({ ...prev, banks: rows }))}
                                                                        />
                                                                    </div>
                                                                )}

                                                                <div className="flex flex-wrap items-center gap-2 mt-3">
                                                                    <button
                                                                        onClick={() => saveAllMasterRow(r)}
                                                                        disabled={allEditSaving}
                                                                        className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-3 py-1.5 rounded-lg text-xs font-bold"
                                                                    >
                                                                        {allEditSaving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                                                                        Save
                                                                    </button>
                                                                    <button
                                                                        onClick={cancelAllMasterEdit}
                                                                        className="flex items-center gap-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 px-3 py-1.5 rounded-lg text-xs font-bold"
                                                                    >
                                                                        <X size={13} />
                                                                        Cancel
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                )}
                                            </React.Fragment>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    ) : groupNamesList.length === 0 ? (
                        <div className="h-full flex flex-col items-center justify-center text-slate-400">
                            <FileText size={48} className="stroke-[1.5] mb-2" />
                            <p className="text-sm font-medium">No master records found matching the criteria.</p>
                            {/* Allow Quick add ledger to empty list */}
                            <button
                                onClick={() => {
                                    setQuickAddType('ledger');
                                    setQuickAddTargetGroup('Primary');
                                    setQuickAddName('');
                                }}
                                className="mt-4 flex items-center gap-1 bg-[#005994] text-white px-4 py-2 rounded-xl text-xs font-bold hover:bg-[#004878]"
                            >
                                <Plus size={14} />
                                <span>Add new ledger</span>
                            </button>
                        </div>
                    ) : (
                        <>
                        {bulkEditMode && (() => {
                            const selectedList = Object.values(bulkSelected);
                            const changedCount = selectedList.filter(isBulkEntryChanged).length;
                            return (
                                <div className="mb-3 px-4 py-2.5 rounded-xl border-2 border-orange-300 bg-orange-50 flex flex-wrap items-center justify-between gap-2 sticky top-0 z-20 shadow-sm">
                                    <div className="flex flex-wrap items-center gap-2 text-xs">
                                        <span className="font-black uppercase tracking-wide text-orange-800">
                                            Bulk Edit Active
                                        </span>
                                        <span className="px-2 py-0.5 rounded-full bg-white border border-orange-200 font-bold text-orange-700">
                                            {selectedList.length} selected
                                        </span>
                                        <span className={`px-2 py-0.5 rounded-full font-bold ${changedCount > 0 ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-600'}`}>
                                            {changedCount} changed
                                        </span>
                                        {bulkProgress && (
                                            <span className="inline-flex items-center gap-1.5 text-orange-900 font-bold">
                                                <Loader2 size={13} className="animate-spin" />
                                                {bulkProgress}
                                            </span>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <button
                                            onClick={() => setBulkSelected({})}
                                            disabled={bulkSaving || selectedList.length === 0}
                                            className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-600 border border-slate-200"
                                        >
                                            Clear Selection
                                        </button>
                                        <button
                                            onClick={saveBulkChanges}
                                            disabled={bulkSaving || changedCount === 0}
                                            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-black bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white shadow-sm"
                                        >
                                            {bulkSaving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                                            Save Changes ({changedCount})
                                        </button>
                                        <button
                                            onClick={() => toggleBulkEditMode()}
                                            disabled={bulkSaving}
                                            className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-200 hover:bg-slate-300 disabled:opacity-50 text-slate-700"
                                        >
                                            <X size={13} />
                                            Cancel
                                        </button>
                                    </div>
                                </div>
                            );
                        })()}
                        <div className="overflow-x-auto border border-slate-100 rounded-xl">
                            <table className="w-full text-left border-collapse text-sm">
                                <thead>
                                    <tr className="bg-slate-50 border-b border-slate-100">
                                        <th className="py-3 px-4 font-semibold text-slate-700 w-16">S.No.</th>
                                        <th className="py-3 px-6 font-semibold text-slate-700">
                                            <div className="flex items-center gap-1.5">
                                                <span>Group Name</span>
                                                {currentTab?.groupCollection && (
                                                    <button
                                                        onClick={() => {
                                                            setQuickAddType('group');
                                                            setQuickAddTargetGroup('');
                                                            setQuickAddName('');
                                                        }}
                                                        className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#005994]/10 hover:bg-[#005994]/20 rounded-md text-[#005994] transition-colors"
                                                        title="Add new group"
                                                    >
                                                        <Plus size={13} className="stroke-[3]" />
                                                        <span className="text-[10px] font-black uppercase tracking-wide whitespace-nowrap">Add new group</span>
                                                    </button>
                                                )}
                                            </div>
                                        </th>
                                        <th className="py-3 px-6 font-semibold text-slate-700">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                <span>Ledger Name</span>
                                                <button
                                                    onClick={() => {
                                                        setQuickAddType('ledger');
                                                        setQuickAddTargetGroup(groupNamesList[0] || 'Primary');
                                                        setQuickAddName('');
                                                    }}
                                                    className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#005994]/10 hover:bg-[#005994]/20 rounded-md text-[#005994] transition-colors"
                                                    title="Add new ledger"
                                                >
                                                    <Plus size={13} className="stroke-[3]" />
                                                    <span className="text-[10px] font-black uppercase tracking-wide whitespace-nowrap">Add new ledger</span>
                                                </button>
                                                {(tabMoveSourceType || tabSupportsOpeningBalance) && (
                                                    <button
                                                        onClick={() => toggleBulkEditMode(groupNamesList)}
                                                        disabled={bulkSaving}
                                                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md border transition-colors ${bulkEditMode ? 'bg-orange-600 text-white border-orange-700 hover:bg-orange-700' : 'bg-orange-50 hover:bg-orange-100 text-orange-700 border-orange-200'}`}
                                                        title="Bulk edit: check multiple masters to change their account type or opening balance and save together"
                                                    >
                                                        <ArrowRightLeft size={12} className="stroke-[2.5]" />
                                                        <span className="text-[10px] font-black uppercase tracking-wide whitespace-nowrap">
                                                            {bulkEditMode ? 'Exit Bulk Edit' : 'Bulk Edit'}
                                                        </span>
                                                    </button>
                                                )}
                                            </div>
                                        </th>
                                        <th className="py-3 px-6 font-semibold text-slate-700 text-center w-40">Vouchers Count</th>
                                        <th className="py-3 px-6 font-semibold text-slate-700">Last Modified By & Date</th>
                                        <th className="py-3 px-4 font-semibold text-slate-700 w-24 text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(() => {
                                        let globalIndex = 0;
                                        return groupNamesList.map(gName => {
                                            const items = groupedMap[gName] || [];
                                            const isExpanded = isDetailedView || expandedGroups.has(gName);
                                            return (
                                                <React.Fragment key={gName}>
                                                    {/* Section Group Header Row */}
                                                    <tr 
                                                        onClick={() => {
                                                            setExpandedGroups(prev => {
                                                                const next = new Set(prev);
                                                                if (next.has(gName)) {
                                                                    next.delete(gName);
                                                                } else {
                                                                    next.add(gName);
                                                                }
                                                                return next;
                                                            });
                                                        }}
                                                        className="bg-[#005994]/5 border-y border-slate-100 font-bold text-slate-700 cursor-pointer hover:bg-[#005994]/10 transition-colors select-none"
                                                    >
                                                        <td colSpan={6} className="py-2.5 px-4">
                                                            <div className="flex items-center justify-between">
                                                                <div className="flex items-center gap-2">
                                                                    {bulkEditMode && items.length > 0 && (
                                                                        <input
                                                                            type="checkbox"
                                                                            checked={items.every(it => !!bulkSelected[it.id])}
                                                                            onChange={(e) => { e.stopPropagation(); toggleBulkGroup(items); }}
                                                                            onClick={(e) => e.stopPropagation()}
                                                                            className="w-4 h-4 accent-orange-600 cursor-pointer shrink-0"
                                                                            title={`Select / deselect all ${items.length} record(s) in ${gName}`}
                                                                        />
                                                                    )}
                                                                    {isExpanded ? (
                                                                        <ChevronDown size={16} className="text-[#005994]/60" />
                                                                    ) : (
                                                                        <ChevronRight size={16} className="text-[#005994]/60" />
                                                                    )}
                                                                    <span className="text-xs uppercase tracking-wider text-slate-400">Group:</span>
                                                                    <span className="text-[#005994]">{gName}</span>
                                                                    {currentTab?.groupCollection === 'stock_groups' && (() => {
                                                                        const hInfo = getStockGroupHierarchyInfo(gName);
                                                                        return (
                                                                            <span
                                                                                className={`text-[10px] font-black uppercase tracking-wide px-2 py-0.5 rounded-full border whitespace-nowrap ${hInfo.badgeClass}`}
                                                                                title={hInfo.label}
                                                                            >
                                                                                {hInfo.label}
                                                                            </span>
                                                                        );
                                                                    })()}
                                                                    <button
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            setQuickAddType('ledger');
                                                                            setQuickAddTargetGroup(gName);
                                                                            setQuickAddName('');
                                                                        }}
                                                                        className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-white border border-slate-200 hover:bg-slate-100 rounded-md text-[#005994] transition-colors"
                                                                        title={`Add ledger under ${gName}`}
                                                                    >
                                                                        <Plus size={12} className="stroke-[3]" />
                                                                        <span className="text-[9px] font-black uppercase tracking-wide whitespace-nowrap">Add ledger</span>
                                                                    </button>
                                                                    <span className="text-[10px] bg-slate-200 text-slate-600 px-2 py-0.5 rounded-full font-medium ml-2">
                                                                        {items.length} {items.length === 1 ? 'record' : 'records'}
                                                                    </span>
                                                                    <span className="flex items-center gap-1 ml-2">
                                                                        <button
                                                                            onClick={(e) => { e.stopPropagation(); (editingGroupName === gName ? cancelGroupEdit() : startGroupEdit(gName)); }}
                                                                            className={`p-1 rounded-md transition-colors ${editingGroupName === gName ? 'bg-amber-200 text-amber-800' : 'bg-slate-200 text-[#005994] hover:bg-slate-300'}`}
                                                                            title={`Edit group "${gName}" - rename / move type (admin password required)`}
                                                                        >
                                                                            <Pencil size={12} />
                                                                        </button>
                                                                        {currentTab?.groupCollection && groupRecordFor(gName) && (
                                                                            <button
                                                                                onClick={(e) => { e.stopPropagation(); removeGroup(gName); }}
                                                                                disabled={savingRow}
                                                                                className="p-1 bg-red-50 text-red-500 hover:bg-red-100 disabled:opacity-50 rounded-md transition-colors"
                                                                                title={`Delete group "${gName}" (admin password required)`}
                                                                            >
                                                                                <Trash2 size={12} />
                                                                            </button>
                                                                        )}
                                                                    </span>
                                                                </div>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                    {editingGroupName === gName && (
                                                        <tr className="bg-amber-50/60 border-b-2 border-amber-200">
                                                            <td colSpan={6} className="p-4">
                                                                <div className="rounded-xl border border-amber-200 bg-white p-3 shadow-sm">
                                                                    <div className="flex flex-wrap items-center justify-between mb-2 gap-2">
                                                                        <div className="flex flex-wrap items-center gap-2">
                                                                            <span className="text-[11px] font-black uppercase tracking-wider text-amber-700">
                                                                                Editing Group: {gName}
                                                                            </span>
                                                                            <span className="text-[10px] font-black uppercase tracking-wide bg-[#005994]/10 text-[#005994] border border-[#005994]/20 px-2 py-0.5 rounded-full whitespace-nowrap">
                                                                                Current Type: {currentTab?.label || '-'}
                                                                            </span>
                                                                            {currentTab?.groupCollection === 'stock_groups' && (() => {
                                                                                const liveHInfo = getStockGroupHierarchyInfo(gName, groupEditForm.parent);
                                                                                return (
                                                                                    <span className={`text-[10px] font-black uppercase tracking-wide px-2 py-0.5 rounded-full border whitespace-nowrap ${liveHInfo.badgeClass}`}>
                                                                                        {liveHInfo.label}
                                                                                    </span>
                                                                                );
                                                                            })()}
                                                                            {isVirtualGroup(gName) && (
                                                                                <span className="text-[10px] font-bold text-slate-500 whitespace-nowrap">{items.length} ledger(s) in this group</span>
                                                                            )}
                                                                        </div>
                                                                        <span className="text-[10px] text-slate-400 font-semibold whitespace-nowrap">Renaming re-groups all member records - password required</span>
                                                                    </div>
                                                                    {renderFieldGrid(
                                                                        groupRecordFor(gName) ? groupFieldsFor(currentTab?.groupCollection, groupEditForm.parent) : virtualGroupFieldsFor(activeTab),
                                                                        groupEditForm,
                                                                        (k, v) => setGroupEditForm(prev => ({ ...prev, [k]: v })),
                                                                        'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
                                                                    )}
                                                                    <div className="flex flex-wrap items-center gap-2 mt-3">
                                                                        <button
                                                                            onClick={() => saveGroup(gName)}
                                                                            disabled={savingRow}
                                                                            className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-3 py-1.5 rounded-lg text-xs font-bold"
                                                                        >
                                                                            {savingRow ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                                                                            Save Group
                                                                        </button>
                                                                        <button
                                                                            onClick={cancelGroupEdit}
                                                                            className="flex items-center gap-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 px-3 py-1.5 rounded-lg text-xs font-bold"
                                                                        >
                                                                            <X size={13} />
                                                                            Cancel
                                                                        </button>
                                                                        {currentTab?.groupCollection && groupRecordFor(gName) && (
                                                                            <button
                                                                                onClick={() => removeGroup(gName)}
                                                                                disabled={savingRow}
                                                                                className="flex items-center gap-1.5 bg-red-50 hover:bg-red-100 disabled:opacity-60 text-red-600 border border-red-200 px-3 py-1.5 rounded-lg text-xs font-bold"
                                                                            >
                                                                                <Trash2 size={13} />
                                                                                Delete Group
                                                                            </button>
                                                                        )}
                                                                        {MOVE_SOURCE_TYPE[activeTab] && (
                                                                            <div className="flex items-center gap-1.5 ml-auto bg-orange-50 border border-orange-200 rounded-lg px-2 py-1">
                                                                                <ArrowRightLeft size={13} className="text-orange-600" />
                                                                                <span className="text-[10px] font-black uppercase text-orange-700">Move group to</span>
                                                                                <select
                                                                                    value={groupMoveType}
                                                                                    onChange={(e) => setGroupMoveType(e.target.value)}
                                                                                    className="text-xs border border-orange-300 rounded px-1.5 py-1 font-bold text-orange-900 bg-white"
                                                                                >
                                                                                    <option value="">Select New Type...</option>
                                                                                    {MOVE_TARGETS.filter(t => t.value !== MOVE_SOURCE_TYPE[activeTab]).map(t => (
                                                                                        <option key={t.value} value={t.value}>{t.label}</option>
                                                                                    ))}
                                                                                </select>
                                                                                <button
                                                                                    onClick={() => moveGroup(gName)}
                                                                                    disabled={savingRow}
                                                                                    className="bg-orange-600 hover:bg-orange-700 disabled:opacity-60 text-white px-2.5 py-1 rounded text-xs font-bold whitespace-nowrap"
                                                                                >
                                                                                    Move All
                                                                                </button>
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    )}

                                                    {/* Group items list */}
                                                    {isExpanded && (
                                                        items.length === 0 ? (
                                                            <tr className="hover:bg-slate-50/50 transition-colors">
                                                                <td className="py-3 px-4 text-slate-300 font-medium">-</td>
                                                                <td className="py-3 px-6 text-slate-400 text-xs font-semibold uppercase">{gName}</td>
                                                                <td className="py-3 px-6 text-slate-400 italic font-medium">Zero Ledgers</td>
                                                                <td className="py-3 px-6 text-right text-slate-300">-</td>
                                                                <td className="py-3 px-6 text-center text-slate-300">-</td>
                                                                <td className="py-3 px-6 text-slate-300 text-xs">-</td>
                                                                <td className="py-3 px-4 text-right">
                                                                    <button
                                                                        onClick={() => {
                                                                            setQuickAddType('ledger');
                                                                            setQuickAddTargetGroup(gName);
                                                                            setQuickAddName('');
                                                                        }}
                                                                        className="p-1.5 bg-slate-100 hover:bg-slate-200 rounded-lg text-[#005994]"
                                                                        title={`Add ledger under ${gName}`}
                                                                    >
                                                                        <Plus size={14} className="stroke-[3]" />
                                                                    </button>
                                                                </td>
                                                            </tr>
                                                        ) : (
                                                            items.map((item) => {
                                                                globalIndex++;
                                                                const bulkEntry = bulkSelected[item.id] || null;
                                                                const bulkDirty = isBulkEntryChanged(bulkEntry);
                                                                return [
                                                                    <tr 
                                                                        key={item.id} 
                                                                        data-row-id={item.id}
                                                                        className={`transition-colors ${bulkDirty ? 'bg-amber-50/90' : bulkEntry ? 'bg-orange-50/60' : flashRowId === item.id ? 'bg-amber-100' : 'hover:bg-slate-50/50'}`}
                                                                    >
                                                                        <td className="py-3 px-4 text-slate-400 font-medium">{globalIndex}</td>
                                                                        <td className="py-3 px-6 text-slate-400 text-xs font-semibold uppercase">{gName}</td>
                                                                        <td className="py-3 px-6 font-semibold text-slate-900">
                                                                            <div className="flex items-center gap-2 flex-wrap">
                                                                                {bulkEditMode && (
                                                                                    <input
                                                                                        type="checkbox"
                                                                                        checked={!!bulkEntry}
                                                                                        onChange={() => toggleBulkRow(item)}
                                                                                        disabled={bulkSaving}
                                                                                        className="w-4 h-4 accent-orange-600 cursor-pointer shrink-0"
                                                                                        title={`Select "${item.name}" for bulk edit`}
                                                                                    />
                                                                                )}
                                                                                <span>{item.name}</span>
                                                                                {activeTab === 'ITEMS' && item.hscode && (
                                                                                    <span className="text-[9px] bg-slate-100 border border-slate-200 text-slate-500 px-1.5 py-0.5 rounded font-bold whitespace-nowrap">HS {item.hscode}</span>
                                                                                )}
                                                                                {bulkEditMode && bulkEntry && (
                                                                                    <div className="flex flex-wrap items-center gap-2 ml-2 bg-white border border-orange-200 rounded-lg px-2 py-1 shadow-xs">
                                                                                        {tabMoveSourceType && (
                                                                                            <label className="flex items-center gap-1">
                                                                                                <ArrowRightLeft size={12} className="text-orange-600 shrink-0" />
                                                                                                <select
                                                                                                    value={bulkEntry.moveType}
                                                                                                    onChange={(e) => updateBulkEntry(item.id, { moveType: e.target.value })}
                                                                                                    disabled={bulkSaving}
                                                                                                    className={`text-xs border rounded px-1.5 py-0.5 font-bold outline-none bg-white ${bulkEntry.moveType ? 'border-orange-500 text-orange-800 ring-1 ring-orange-200' : 'border-slate-200 text-slate-600'}`}
                                                                                                    title="Move this master to another account type"
                                                                                                >
                                                                                                    <option value="">Keep: {currentTab?.label}</option>
                                                                                                    {MOVE_TARGETS.filter(t => t.value !== tabMoveSourceType).map(t => (
                                                                                                        <option key={t.value} value={t.value}>Move to: {t.label}</option>
                                                                                                    ))}
                                                                                                </select>
                                                                                            </label>
                                                                                        )}
                                                                                        {tabSupportsOpeningBalance && (
                                                                                            <label className="flex items-center gap-1">
                                                                                                <span className="text-[10px] font-black uppercase text-slate-400 whitespace-nowrap">Op. Bal</span>
                                                                                                <input
                                                                                                    type="number"
                                                                                                    value={bulkEntry.openingBalance}
                                                                                                    onChange={(e) => updateBulkEntry(item.id, { openingBalance: e.target.value })}
                                                                                                    disabled={bulkSaving}
                                                                                                    className={`w-28 text-xs border rounded px-2 py-0.5 font-bold text-right outline-none ${String(bulkEntry.openingBalance ?? '').trim() !== String(bulkEntry.origBalance ?? '').trim() ? 'border-emerald-500 text-emerald-800 ring-1 ring-emerald-200 bg-emerald-50/40' : 'border-slate-200 text-slate-800'}`}
                                                                                                    placeholder="0"
                                                                                                />
                                                                                            </label>
                                                                                        )}
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                        </td>
                                                                        <td className="py-3 px-6 text-center">
                                                                            {item.voucherCount > 0 ? (
                                                                                <span className="bg-emerald-50 text-emerald-700 px-3 py-1 rounded-full text-xs font-bold border border-emerald-100">
                                                                                    {item.voucherCount} {item.voucherCount === 1 ? 'voucher' : 'vouchers'}
                                                                                </span>
                                                                            ) : (
                                                                                <span className="text-slate-300 text-xs">No vouchers</span>
                                                                            )}
                                                                        </td>
                                                                        <td className="py-3 px-6 text-slate-600 text-xs font-medium">
                                                                            <div className="flex items-center gap-1.5">
                                                                                <User size={13} className="text-slate-400" />
                                                                                <span>{item.createdBy}</span>
                                                                            </div>
                                                                        </td>
                                                                        <td className="py-3 px-4 text-right whitespace-nowrap">
                                                                            <button
                                                                                onClick={() => (editingRowId === item.id ? cancelRowEdit() : startRowEdit(item))}
                                                                                className={`p-1.5 rounded-lg transition-colors ${editingRowId === item.id ? 'bg-amber-200 text-amber-800' : 'bg-slate-100 hover:bg-[#005994]/10 text-[#005994]'}`}
                                                                                title="Edit this record inline"
                                                                            >
                                                                                <Pencil size={14} />
                                                                            </button>
                                                                            <button
                                                                                onClick={() => removeRow(item)}
                                                                                disabled={savingRow}
                                                                                className="ml-1 p-1.5 bg-red-50 hover:bg-red-100 disabled:opacity-50 text-red-500 rounded-lg transition-colors"
                                                                                title="Delete (admin password required)"
                                                                            >
                                                                                <Trash2 size={14} />
                                                                            </button>
                                                                        </td>
                                                                    </tr>,
                                                                    editingRowId === item.id && (
                                                                        <tr key={`${item.id}-editor`} className="bg-amber-50/60 border-b-2 border-amber-200">
                                                                            <td colSpan={6} className="p-4">
                                                                                <div className="rounded-xl border border-amber-200 bg-white p-3 shadow-sm">
                                                                                    <div className="flex items-center justify-between mb-2 gap-2">
                                                                                        <span className="text-[11px] font-black uppercase tracking-wider text-amber-700">
                                                                                            Editing {currentTab?.label}
                                                                                        </span>
                                                                                        <span className="text-[10px] text-slate-400 font-semibold whitespace-nowrap">Enter = save &middot; Esc = cancel &middot; password required</span>
                                                                                    </div>

                                                                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                                                                                        {(editFields[activeTab] || []).map(field => (
                                                                                            <label key={field.key} className="block">
                                                                                                <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                                                                                                    {field.label}{field.required ? ' *' : ''}
                                                                                                </span>
                                                                                                {field.type === 'select' ? (
                                                                                                    <select
                                                                                                        value={editForm[field.key] ?? ''}
                                                                                                        onChange={(e) => setEditFieldSmart(field.key, e.target.value)}
                                                                                                        onKeyDown={(e) => handleEditorKey(e, item)}
                                                                                                        className="mt-0.5 w-full border border-slate-200 rounded-lg px-2 py-1.5 text-sm font-medium focus:border-[#005994] outline-none bg-white"
                                                                                                    >
                                                                                                        <option value="">Select...</option>
                                                                                                        {(field.options || []).map(opt => (
                                                                                                            <option key={opt} value={opt}>{opt}</option>
                                                                                                        ))}
                                                                                                    </select>
                                                                                                ) : (
                                                                                                    <input
                                                                                                        type={field.type}
                                                                                                        value={editForm[field.key] ?? ''}
                                                                                                        onChange={(e) => setEditFieldSmart(field.key, e.target.value)}
                                                                                                        onKeyDown={(e) => handleEditorKey(e, item)}
                                                                                                        className="mt-0.5 w-full border border-slate-200 rounded-lg px-2 py-1.5 text-sm font-semibold focus:border-[#005994] outline-none"
                                                                                                    />
                                                                                                )}
                                                                                            </label>
                                                                                        ))}
                                                                                    </div>

                                                                                    {activeTab === 'CUSTOMERS' && (
                                                                                        <div className="mt-3 border-t border-slate-100 pt-3">
                                                                                            <BankDetailsEditor
                                                                                                value={editForm.banks || []}
                                                                                                onChange={(rows) => setEditForm(prev => ({ ...prev, banks: rows }))}
                                                                                            />
                                                                                        </div>
                                                                                    )}

                                                                                    <div className="flex flex-wrap items-center gap-2 mt-3">
                                                                                        {!MOVE_SOURCE_TYPE[activeTab] && (
                                                                                            <button
                                                                                                onClick={() => saveRow(item)}
                                                                                                disabled={savingRow}
                                                                                                className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-3 py-1.5 rounded-lg text-xs font-bold"
                                                                                            >
                                                                                                {savingRow ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                                                                                                Save
                                                                                            </button>
                                                                                        )}
                                                                                        <button
                                                                                            onClick={cancelRowEdit}
                                                                                            className="flex items-center gap-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 px-3 py-1.5 rounded-lg text-xs font-bold"
                                                                                        >
                                                                                            <X size={13} />
                                                                                            Cancel
                                                                                        </button>
                                                                                        <button
                                                                                            onClick={() => removeRow(item)}
                                                                                            disabled={savingRow}
                                                                                            className="flex items-center gap-1.5 bg-red-50 hover:bg-red-100 disabled:opacity-60 text-red-600 border border-red-200 px-3 py-1.5 rounded-lg text-xs font-bold"
                                                                                        >
                                                                                            <Trash2 size={13} />
                                                                                            Delete
                                                                                        </button>

                                                                                        {MOVE_SOURCE_TYPE[activeTab] && (
                                                                                            <div className="flex items-center gap-1.5 ml-auto bg-orange-50 border border-orange-200 rounded-lg px-2 py-1">
                                                                                                <span className="text-[10px] font-black uppercase text-[#005994] bg-white border border-[#005994]/20 rounded px-1.5 py-0.5 whitespace-nowrap">
                                                                                                    Current Type: {currentTab?.label || '-'}
                                                                                                </span>
                                                                                                <ArrowRightLeft size={13} className="text-orange-600" />
                                                                                                <span className="text-[10px] font-black uppercase text-orange-700">Change Type</span>
                                                                                                <select
                                                                                                    value={moveType}
                                                                                                    onChange={(e) => setMoveType(e.target.value)}
                                                                                                    className="text-xs border border-orange-300 rounded px-1.5 py-1 font-bold text-orange-900 bg-white"
                                                                                                >
                                                                                                    <option value="">Keep Current Type...</option>
                                                                                                    {MOVE_TARGETS.filter(t => t.value !== MOVE_SOURCE_TYPE[activeTab]).map(t => (
                                                                                                        <option key={t.value} value={t.value}>{t.label}</option>
                                                                                                    ))}
                                                                                                </select>
                                                                                                <button
                                                                                                    onClick={() => saveRow(item)}
                                                                                                    disabled={savingRow}
                                                                                                    className={`flex items-center gap-1.5 disabled:opacity-60 text-white px-3 py-1 rounded text-xs font-bold whitespace-nowrap ${moveType ? 'bg-orange-600 hover:bg-orange-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}
                                                                                                    title="Save changes and move to the selected account type (if changed)"
                                                                                                >
                                                                                                    {savingRow ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                                                                                                    Move / Save / Update
                                                                                                </button>
                                                                                            </div>
                                                                                        )}
                                                                                    </div>
                                                                                </div>
                                                                            </td>
                                                                        </tr>
                                                                    )
                                                                ];
                                                            })
                                                        )
                                                    )}
                                                </React.Fragment>
                                            );
                                        });
                                    })()}
                                </tbody>
                            </table>
                        </div>
                        </>
                    )}
                </div>

                {/* Footer */}
                <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span><b className="text-[#005994]">Pencil</b> = edit inline (item, group, opening balance, HS code, TRN, email, address, mobile, lot status...)</span>
                        <span><b className="text-[#005994]">Trash</b> = delete</span>
                        <span><b className="text-orange-600">Move</b> = change ledger type</span>
                        <span><b className="text-[#005994]">Click a row</b> in List of All Masters = edit its fields</span>
                        <span className="text-amber-700 font-bold">Admin password required for every save</span>
                    </div>
                    <button
                        onClick={onClose}
                        className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 font-semibold rounded-xl transition-colors"
                    >
                        Close Gateway
                    </button>
                </div>

            </div>

            {/* Quick Add Overlay Dialog */}
            {quickAddType && (
                <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-[2px] z-[2000] flex items-center justify-center p-4">
                    <form 
                        onSubmit={handleCreateSubmit}
                        className={`bg-white rounded-2xl w-full ${quickAddShowAll ? 'max-w-2xl' : 'max-w-md'} p-6 shadow-2xl border border-slate-100 animate-in zoom-in-95 duration-150 max-h-[90vh] overflow-y-auto`}
                    >
                        <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
                            <h3 className="font-bold text-[#005994] flex items-center gap-2">
                                <Plus size={18} />
                                <span>{quickAddType === 'group' ? 'Create New Group' : `Add Ledger under [${quickAddTargetGroup}]`}</span>
                            </h3>
                            <button 
                                type="button" 
                                onClick={() => setQuickAddType(null)} 
                                className="p-1 hover:bg-slate-100 rounded-full text-slate-400 transition-colors"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <div className="space-y-4">
                            {/* MINIMAL: name only */}
                            <div>
                                <label className="block text-xs font-bold text-slate-400 uppercase mb-1.5">
                                    {quickAddType === 'group' ? 'Group Name' : 'Name'}
                                </label>
                                <input
                                    type="text"
                                    required
                                    placeholder={quickAddType === 'group' ? 'Enter group name...' : 'Enter name...'}
                                    value={quickAddShowAll ? (quickAddForm.name ?? '') : quickAddName}
                                    onChange={(e) => {
                                        const v = e.target.value;
                                        setQuickAddName(v);
                                        setQuickAddForm(prev => ({ ...prev, name: v }));
                                    }}
                                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#005994]/20 focus:border-[#005994] transition-all"
                                    autoFocus
                                />
                            </div>

                            {/* MINIMAL: type only (under group / parent group / account type) */}
                            {createTypeField && (
                                <div>
                                    <label className="block text-xs font-bold text-slate-400 uppercase mb-1.5">
                                        {createTypeField.label}
                                    </label>
                                    <select
                                        value={quickAddForm[createTypeField.key] ?? quickAddTargetGroup ?? ''}
                                        onChange={(e) => {
                                            const v = e.target.value;
                                            setQuickAddTargetGroup(v);
                                            setQuickAddForm(prev => ({ ...prev, [createTypeField.key]: v }));
                                        }}
                                        className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm font-medium focus:outline-none focus:ring-2 focus:ring-[#005994]/20 focus:border-[#005994] transition-all bg-white"
                                    >
                                        <option value="">Select... (None / Parent Itself)</option>
                                        {(createTypeField.options || []).map(opt => (
                                            <option key={opt} value={opt}>{opt}</option>
                                        ))}
                                    </select>
                                    {quickAddType === 'group' && currentTab?.groupCollection === 'stock_groups' && (() => {
                                        const selectedParentVal = quickAddForm[createTypeField.key] ?? quickAddTargetGroup ?? '';
                                        const liveHInfo = getStockGroupHierarchyInfo(quickAddForm.name || quickAddName || '', selectedParentVal);
                                        return (
                                            <div className="mt-2 flex items-center gap-2">
                                                <span className="text-[10px] font-bold uppercase text-slate-400">Group Classification:</span>
                                                <span className={`text-[10px] font-black uppercase tracking-wide px-2.5 py-0.5 rounded-full border ${liveHInfo.badgeClass}`}>
                                                    {liveHInfo.label}
                                                </span>
                                            </div>
                                        );
                                    })()}
                                </div>
                            )}

                            {/* Expand to the complete Create / Alter Masters field set */}
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={toggleFullDetails}
                                    className="text-[11px] font-black uppercase tracking-wide text-[#005994] underline decoration-dotted underline-offset-2 hover:text-[#004878]"
                                >
                                    {quickAddShowAll ? 'Hide full details' : '+ Add full details'}
                                </button>
                                <span className="text-[10px] text-slate-400 font-semibold">
                                    {quickAddShowAll ? '' : '(you can save with just the name)'}
                                </span>
                            </div>

                            {quickAddShowAll && (
                                <div className="border-t border-slate-100 pt-3 space-y-3">
                                    {createDetailFields.length > 0 ? renderFieldGrid(
                                        createDetailFields,
                                        quickAddForm,
                                        (k, v) => setQuickAddForm(prev => ({ ...prev, [k]: v }))
                                    ) : (
                                        <p className="text-xs text-slate-400 italic">No extra fields for this type.</p>
                                    )}
                                    {quickAddType === 'ledger' && currentTab?.collectionName === 'parties' && (
                                        <BankDetailsEditor
                                            value={quickAddForm.banks || []}
                                            onChange={(rows) => setQuickAddForm(prev => ({ ...prev, banks: rows }))}
                                        />
                                    )}
                                    {quickAddType === 'ledger' && (
                                        <p className="text-[10px] text-slate-400 font-semibold">
                                            Opening Qty, Rate and Value auto-calculate. "Change Ledger Type (Move)" is available from the row editor after saving.
                                        </p>
                                    )}
                                    {quickAddType === 'group' && currentTab?.groupCollection === 'stock_groups' && (
                                        <p className="text-[10px] text-slate-400 font-semibold">
                                            These flags decide which quantities and values are rolled up into this group's totals.
                                        </p>
                                    )}
                                </div>
                            )}
                        </div>

                        <div className="flex items-center justify-end gap-2.5 mt-6 border-t border-slate-100 pt-4">
                            <button
                                type="button"
                                onClick={() => setQuickAddType(null)}
                                className="px-4 py-2 border border-slate-200 text-slate-500 rounded-xl text-xs font-bold hover:bg-slate-50 transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={savingQuickAdd}
                                className="px-4 py-2 bg-[#005994] hover:bg-[#004878] text-white rounded-xl text-xs font-bold shadow-sm transition-colors flex items-center gap-1.5"
                            >
                                {savingQuickAdd ? (
                                    <>
                                        <RefreshCw size={12} className="animate-spin" />
                                        <span>Saving...</span>
                                    </>
                                ) : (
                                    <span>Save Record</span>
                                )}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
};

export default ChartOfMastersModal;
