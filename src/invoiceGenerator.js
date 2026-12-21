// Perf: jspdf + jspdf-autotable are heavy and only needed when a PDF is actually generated,
// so they are loaded on demand instead of being part of the app boot bundle.
let __pdfLibsPromise = null;
const loadPdfLibs = async () => {
    if (!__pdfLibsPromise) {
        __pdfLibsPromise = Promise.all([import('jspdf'), import('jspdf-autotable')]).then(([jspdfMod, autoTableMod]) => ({
            jsPDF: jspdfMod.jsPDF || jspdfMod.default,
            autoTable: autoTableMod.default || autoTableMod.autoTable || autoTableMod,
        }));
    }
    return __pdfLibsPromise;
};

const formatDate = (dateStr) => {
    if (!dateStr || !dateStr.includes('-')) return dateStr || "-";
    const parts = dateStr.split('-');
    if (parts.length === 3) return `${parts[2]}-${parts[1]}-${parts[0]}`;
    return dateStr;
};

const toUpper = (str) => str ? String(str).toUpperCase() : "";
const toLower = (str) => str ? String(str).toLowerCase() : "";

const drawCheckbox = (doc, x, y, size = 3, isChecked = false) => {
    doc.setLineWidth(0.2);
    doc.rect(x, y, size, size);
    if (isChecked) {
        doc.line(x, y, x + size, y + size);
        doc.line(x, y + size, x + size, y);
    }
};

const drawDigitBoxes = (doc, x, y, boxes, w = 4, h = 6, value = '') => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    for (let i = 0; i < boxes; i++) {
        doc.rect(x + (i * w), y, w, h);
        if (value[i]) {
            doc.text(value[i], x + (i * w) + (w / 2), y + h - 1.5, { align: 'center' });
        }
    }
};

const drawBox = (doc, x, y, w, h, text = '', isBold = false, fontSize = 9, align = 'left', color = [0, 0, 0]) => {
    doc.setDrawColor(0);
    doc.setLineWidth(0.1);
    doc.rect(x, y, w, h);

    if (text) {
        doc.setFont("helvetica", isBold ? "bold" : "normal");
        doc.setFontSize(fontSize);
        doc.setTextColor(...color);

        let textX = x + 1; // padding
        if (align === 'center') textX = x + (w / 2);
        if (align === 'right') textX = x + w - 1;

        const textY = y + (h / 2) + 1;
        doc.text(text, textX, textY, { align: align, maxWidth: w - 2 });
    }
};

const drawFieldBox = (doc, x, y, w, h, label, value, labelIsTop = true) => {
    doc.rect(x, y, w, h);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    doc.setTextColor(0);

    if (labelIsTop) {
        doc.text(label, x + 1, y + 3);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(9);
        doc.text(String(value || '-'), x + (w / 2), y + 7, { align: 'center', maxWidth: w - 2 });
    } else {
        doc.text(label, x + 1, y + 3);
        doc.setFont("helvetica", "normal");
        doc.text(String(value || '-'), x + 1, y + 8, { maxWidth: w - 2 });
    }
};

function convertNumberToWords(amount) {
    const a = ['', 'One ', 'Two ', 'Three ', 'Four ', 'Five ', 'Six ', 'Seven ', 'Eight ', 'Nine ', 'Ten ', 'Eleven ', 'Twelve ', 'Thirteen ', 'Fourteen ', 'Fifteen ', 'Sixteen ', 'Seventeen ', 'Eighteen ', 'Nineteen '];
    const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

    const numToWords = (num) => {
        if ((num = num.toString()).length > 9) return 'overflow';
        const n = ('000000000' + num).substr(-9).match(/^(\d{2})(\d{2})(\d{2})(\d{1})(\d{2})$/);
        if (!n) return;
        let str = '';
        str += (n[1] != 0) ? (a[Number(n[1])] || b[n[1][0]] + ' ' + a[n[1][1]]) + 'Crore ' : '';
        str += (n[2] != 0) ? (a[Number(n[2])] || b[n[2][0]] + ' ' + a[n[2][1]]) + 'Lakh ' : '';
        str += (n[3] != 0) ? (a[Number(n[3])] || b[n[3][0]] + ' ' + a[n[3][1]]) + 'Thousand ' : '';
        str += (n[4] != 0) ? (a[Number(n[4])] || b[n[4][0]] + ' ' + a[n[4][1]]) + 'Hundred ' : '';
        str += (n[5] != 0) ? ((str != '') ? 'and ' : '') + (a[Number(n[5])] || b[n[5][0]] + ' ' + a[n[5][1]]) : '';
        return str;
    };

    const main = Math.floor(amount);
    const fils = Math.round((amount - main) * 100);

    let outcome = numToWords(main) + "Dirhams";
    if (fils > 0) outcome += " and " + numToWords(fils) + "Fils";

    return outcome;
}

// Cache decoded images so repeated live-preview renders do not re-fetch/re-decode
// the same header/stamp/signature every time.
const __imageCache = new Map();
const loadImage = (url) => {
    if (!url) return Promise.reject(new Error("No URL provided"));
    const cached = __imageCache.get(url);
    if (cached) return cached;
    const promise = new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = "anonymous"; // Case-sensitive "anonymous"

        const timeout = setTimeout(() => {
            img.src = ""; // Stop loading
            reject(new Error("Image load timeout: " + url));
        }, 12000); // 12 second timeout (increased for reliability)

        img.onload = () => {
            clearTimeout(timeout);
            resolve(img);
        };
        img.onerror = (e) => {
            clearTimeout(timeout);
            console.error("Failed to load image at:", url, e);
            reject(e);
        };
        img.src = url;
    });
    __imageCache.set(url, promise);
    promise.catch(() => { if (__imageCache.get(url) === promise) __imageCache.delete(url); });
    return promise;
};

/**
 * VAT percentage printed on the invoice.
 *
 * Some payload builders (the legacy download buttons, and vouchers saved before
 * taxPercent was carried into the document payload) only supply taxAmount plus a
 * taxable base. Fall back to deriving the rate from those numbers instead of
 * printing "VAT @ undefined%".
 */
const resolveTaxPercent = (data = {}) => {
    const stored = Number(data.taxPercent);
    if (Number.isFinite(stored) && stored > 0) return stored;

    const amount = Number(data.taxAmount) || 0;
    const base = [data.taxBase, data.itemsTotalGross, data.itemsTotal]
        .map(Number)
        .find((n) => Number.isFinite(n) && n > 0) || 0;
    if (amount > 0 && base > 0) {
        return Math.round((amount / base) * 1000000) / 10000;
    }
    return 0;
};

/** 5.0000 -> "5", 7.5000 -> "7.5" — keeps derived rates readable. */
const formatTaxPercent = (value) => String(Math.round((Number(value) || 0) * 10000) / 10000);

/** Tax heading printed on the invoice (e.g. "GST", "VAT"); falls back for older payloads. */
const resolveTaxName = (data = {}) => String(data.taxName || '').trim() || 'VAT';

export const generateInvoicePDF = async (data, action = 'download', existingDoc = null) => {
    const { jsPDF, autoTable } = await loadPdfLibs();
    const doc = existingDoc || new jsPDF();
    if (existingDoc) doc.addPage();
    const pageWidth = 210;
    const pageHeight = 297;
    const margin = 10;
    const contentWidth = pageWidth - (margin * 2);
    const centerX = pageWidth / 2;

    const colorBlack = [0, 0, 0];
    const printOptions = data.printOptions || {};
    // "Edit All Details" payload (transport, P.O, loading point, packing type)
    const dd = printOptions.documentDetails || {};
    const transportMode = dd.transportMode === 'vessel' ? 'vessel' : 'vehicle';
    let packingLabel = '';
    if (dd.packingType === 'pallets') packingLabel = dd.packingPalletsQty ? `${dd.packingPalletsQty} PALLETS` : 'PALLETS';
    else if (dd.packingType === 'bags') packingLabel = dd.packingBagsQty ? `${dd.packingBagsQty} BAGS` : 'BAGS';
    else if (dd.packingType === 'manual') packingLabel = String(dd.packingManualText || '').toUpperCase();
    else if (dd.packingType === 'loose') packingLabel = 'LOOSE';

    try {
        // --- 1. TITLE & HEADER IMAGE ---
        // --- 1. TITLE & HEADER IMAGE ---
        let titleY = 8;
        let startY = 15;

        if (printOptions.headerImage) {
            try {
                const img = await loadImage(printOptions.headerImage);
                const headerH = 22; // Perf/layout: compact logo banner — keeps page 1 budget intact
                doc.addImage(img, 'JPEG', margin, 5, contentWidth, headerH);
                // Position title under image
                titleY = 5 + headerH + 5;
                startY = titleY + 4;
            } catch (err) {
                console.warn("Skipping header image due to load error:", err);
            }
        }

        const isPurchase = data.type === 'purchase';

        doc.setFont("helvetica", "bold");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(16);
        doc.setTextColor(0);
        doc.text(printOptions.selectedHeading || (isPurchase ? "PURCHASE VOUCHER" : "TAX INVOICE"), centerX, titleY, { align: "center" });

        // --- 2. HEADER BLOCK ---
        const headerHeight = 85;
        const midX = 105;
        doc.rect(margin, startY, contentWidth, headerHeight);
        doc.line(midX, startY, midX, startY + headerHeight);

        let y = startY;
        const compH = 30;

        let sNameFontSize = 11;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(sNameFontSize);
        const seller = data.seller || {};
        const sellerName = toUpper(seller.name || "");
        while (doc.getTextWidth(sellerName) > (midX - margin - 5) && sNameFontSize > 6) {
            sNameFontSize -= 0.5;
            doc.setFontSize(sNameFontSize);
        }
        doc.text(sellerName, margin + 2, y + 5);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(9);
        const sellerAddress = String(seller.address || "");
        const addrLines = sellerAddress.split('\n').filter(Boolean);
        let addrY = y + 9.5;
        addrLines.forEach((line, idx) => {
            if (idx < 2) {
                const wrappedAddr = doc.splitTextToSize(line, midX - margin - 7);
                doc.text(wrappedAddr, margin + 5, addrY);
                addrY += 4 * (Array.isArray(wrappedAddr) ? wrappedAddr.length : 1);
            }
        });

        doc.text(`TRN: ${seller.trn || "100350623300003"}`, margin + 5, y + 19.5);
        if (seller.phone) {
            doc.text(`Tel: ${seller.phone}`, margin + 5, y + 23.5);
            doc.text(`E-Mail: ${seller.email || "info@asamplast.com"}`, margin + 5, y + 27.5);
        } else {
            doc.text(`E-Mail: ${seller.email || "info@asamplast.com"}`, margin + 5, y + 24.5);
        }

        y += compH;
        doc.line(margin, y, midX, y);
        doc.setFont("helvetica", "bold");
        doc.text(isPurchase ? "Supplier / Party" : "Consignee", margin + 1, y + 3);
        const consY = y + 8;
        doc.setFontSize(9);
        const rawPartyName = String(data.partyName || "").trim();
        const hasConsignee = Boolean(rawPartyName && rawPartyName.toLowerCase() !== "unknown");
        if (isPurchase) {
            doc.text(rawPartyName || "CASH CUSTOMER", margin + 2, consY);
            doc.setFont("helvetica", "normal");
            doc.setFontSize(8);
            doc.text(data.partyAddress || "U.A.E", margin + 2, consY + 4.5, { maxWidth: 90 });
            doc.text(`TRN: ${data.partyTrn || '-'}`, margin + 2, consY + 12);
        } else if (hasConsignee) {
            doc.text(rawPartyName, margin + 2, consY);
            doc.setFont("helvetica", "normal");
            doc.setFontSize(8);
            if (data.partyAddress) doc.text(data.partyAddress, margin + 2, consY + 4.5, { maxWidth: 90 });
            if (data.partyTrn) doc.text(`TRN: ${data.partyTrn}`, margin + 2, consY + 12);
        }

        y += 25;
        doc.line(margin, y, midX, y);
        doc.setFont("helvetica", "bold");
        doc.text(isPurchase ? "Buyer" : "Notify Party", margin + 1, y + 3);
        const buyY = y + 8;
        const notifyName = isPurchase ? (data.partyName || "CASH CUSTOMER") : (dd.notifyPartyName || data.notifyPartyName || "");
        const notifyAddr = isPurchase ? (data.partyAddress || "U.A.E") : (dd.notifyPartyAddress || data.notifyPartyAddress || "");
        doc.setFontSize(9);
        doc.text(notifyName || "-", margin + 2, buyY);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8);
        if (notifyAddr) doc.text(notifyAddr, margin + 2, buyY + 4.5, { maxWidth: 90 });
        if (isPurchase) doc.text(`TRN: ${data.partyTrn || '-'}`, margin + 2, buyY + 12);

        // --- RIGHT COLUMN ---
        let ry = startY;
        const rightW = pageWidth - margin - midX;
        const halfRW = rightW / 2;
        const rX1 = midX;
        const rX2 = midX + halfRW;
        const rowH = 12;

        drawFieldBox(doc, rX1, ry, halfRW, rowH, isPurchase ? "Voucher No." : "Invoice No.", data.invoiceNo || "-");
        drawFieldBox(doc, rX2, ry, halfRW, rowH, "Date", formatDate(data.date));
        ry += rowH;

        drawFieldBox(doc, rX1, ry, halfRW, rowH, isPurchase ? "Delivery Note" : "P.O / S.O No.", isPurchase ? (data.otherRef || ' ') : (dd.poNo || data.otherRef || ' '));
        drawFieldBox(doc, rX2, ry, halfRW, rowH, isPurchase ? "Delivery Note Date" : "P.O Date", isPurchase ? formatDate(data.date) : (dd.poDate ? formatDate(dd.poDate) : ' '));
        ry += rowH;

        if (isPurchase) {
            drawFieldBox(doc, rX1, ry, halfRW, rowH, "Vehicle No.", dd.vehicleNo || data.vehicleNo || ' ');
            drawFieldBox(doc, rX2, ry, halfRW, rowH, "Voucher Date", formatDate(data.date));
        } else if (transportMode === 'vessel') {
            drawFieldBox(doc, rX1, ry, halfRW, rowH, "Vessel Name", dd.vesselName || data.vesselName || ' ');
            drawFieldBox(doc, rX2, ry, halfRW, rowH, "Voyage No.", dd.voyageNo || data.voyageNo || ' ');
        } else {
            drawFieldBox(doc, rX1, ry, halfRW, rowH, "Vehicle No.", dd.vehicleNo || data.vehicleNo || ' ');
            drawFieldBox(doc, rX2, ry, halfRW, rowH, "Driver Name", dd.driverName || data.driverName || ' ');
        }
        ry += rowH;

        if (isPurchase && data.supplierInvoiceNo) {
            drawFieldBox(doc, rX1, ry, rightW, rowH, "Supplier Invoice No.", data.supplierInvoiceNo);
            ry += rowH;
        }

        drawFieldBox(doc, rX1, ry, halfRW, rowH, "Loading From", dd.loadingFrom || data.portOfLoading || ' ');
        drawFieldBox(doc, rX2, ry, halfRW, rowH, "Final Destination", dd.finalDestination || data.finalDestination || ' ');
        ry += rowH;

        const containerList = (Array.isArray(data.containers) && data.containers.length)
            ? data.containers.filter(c => c && (c.containerNo || c.sealNo || c.size))
            : (data.containerNo ? [{ containerNo: data.containerNo, sealNo: data.sealNo }] : []);
        const boxY = ry;
        const boxH = (startY + headerHeight) - ry;
        doc.rect(rX1, boxY, rightW, boxH);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(7);
        doc.text(`Containers Details (${containerList.length})`, rX1 + 1, boxY + 3);
        doc.setFont("helvetica", "normal");
        const containerLines = containerList.map((c, i) => `${i + 1}. ${c.size ? `${c.size} FT | ` : ''}${c.containerNo || '-'}${c.sealNo ? `   SEAL: ${c.sealNo}` : ''}`);
        if (containerLines.length) {
            const availH = Math.max(3, boxH - 9);
            const lineH = Math.max(1.1, Math.min(3.4, availH / containerLines.length));
            const lineFont = Math.max(3.8, Math.min(8, lineH * 2.0));
            doc.setFontSize(lineFont);
            containerLines.forEach((line, i) => {
                doc.text(line, rX1 + 4, boxY + 7 + (i * lineH), { maxWidth: rightW - 6 });
            });
        } else {
            doc.setFontSize(8);
            doc.text('-', rX1 + 4, boxY + 8);
        }

        // --- 3. ITEMS TABLE ---
        const tableY = startY + headerHeight + 2;
        const uSym = data.baseUnitSymbol || "KGS";
        const headers = [["Sl.No", "Description of Goods", `Quantity\n(${uSym})`, "Rate", "Per", "Amount\n(AED)"]];
        const body = data.items.map((item, i) => [
            i + 1,
            `${item.productName}\n${item.description || ''}`,
            Number(item.quantity).toLocaleString('en-US', { minimumFractionDigits: 2 }),
            Number(item.rate).toFixed(3),
            uSym,
            Number(item.total).toLocaleString('en-US', { minimumFractionDigits: 2 })
        ]);

        if (data.taxAmount > 0) {
            const taxPercentLabel = formatTaxPercent(resolveTaxPercent(data));
            const taxNameLabel = resolveTaxName(data);
            body.push(["", `${taxNameLabel} @ ${taxPercentLabel}%`, "", `${taxPercentLabel}%`, "", Number(data.taxAmount).toLocaleString('en-US', { minimumFractionDigits: 2 })]);
            body.push(["", "", "", "", "", ""]);
        }

        const packingText = packingLabel || data.packing || (data.bags ? `${data.bags} BAGS` : "LOOSE");

        const originText = `COUNTRY OF ORIGIN: ${dd.countryOfOrigin || data.countryOfOrigin || 'U.A.E'}`;
        body.push(["", `${packingText}\n${originText}`, "", "", "", ""]);

        const totalQty = data.items.reduce((s, i) => s + Number(i.quantity || 0), 0);
        const grandTotal = Number(data.grandTotalForeign || 0);

        // Sales invoices created with "expenses NOT included in rates" carry the additional expenses
        // inside the invoice total, so print an explicit line to justify that total (optional).
        const addlExpenseTotal = Number(data.addlExpTotal || 0) ||
            (Array.isArray(data.expensesList) ? data.expensesList.reduce((s, e) => s + Number(e.amount || 0), 0) : 0);
        const expensesAddedToTotal = data.expenseMode === 'add' && addlExpenseTotal > 0;
        const showExpenseInTotal = data.addExpenseToTotal !== false; // default ON
        const printedTotal = (expensesAddedToTotal && !showExpenseInTotal)
            ? Math.round((grandTotal - addlExpenseTotal) * 100) / 100
            : grandTotal;

        // Extra line under the item rows so the TOTAL (which already contains these expenses) is justified
        if (expensesAddedToTotal && showExpenseInTotal) {
            body.push(["", "Add: Expenses (not included in rates)", "", "", "", addlExpenseTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })]);
        }

        // Auto-compression: row font/padding scale down in tiers as the line-item count grows,
        // so the core invoice (items + totals + declaration + signature) always fits on page 1.
        const itemCount = data.items.length;
        let rowFontSize, rowPadding;
        if (itemCount <= 2) { rowFontSize = 9; rowPadding = 3; }
        else if (itemCount <= 4) { rowFontSize = 8; rowPadding = 2; }
        else if (itemCount <= 7) { rowFontSize = 7.5; rowPadding = 1.5; }
        else { rowFontSize = 7; rowPadding = 1; }

        autoTable(doc, {
            startY: tableY,
            head: headers,
            body: body,
            theme: 'plain',
            tableWidth: contentWidth,
            margin: { left: margin },
            styles: { fontSize: rowFontSize, cellPadding: rowPadding, lineColor: 0, lineWidth: 0.1, valign: 'middle', textColor: 0, font: "helvetica" },
            headStyles: { fillColor: [240, 240, 240], fontStyle: 'bold', halign: 'center', lineWidth: 0.1, lineColor: 0 },
            columnStyles: { 0: { cellWidth: 15, halign: 'center' }, 1: { cellWidth: 77 }, 2: { cellWidth: 25, halign: 'right' }, 3: { cellWidth: 20, halign: 'right' }, 4: { cellWidth: 15, halign: 'center' }, 5: { cellWidth: 38, halign: 'right' } },
            foot: [["", "TOTAL", totalQty.toLocaleString('en-US', { minimumFractionDigits: 2 }), "", "", printedTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })]],
            footStyles: { fontStyle: 'bold', halign: 'right', fillColor: [255, 255, 255], textColor: 0, lineWidth: 0.1, lineColor: 0 },
            didParseCell: (data) => {
                if (data.section === 'head' && data.column.index === 0) {
                    data.cell.styles.cellPadding = { top: rowPadding, bottom: rowPadding, left: 1.5, right: 1.5 };
                    data.cell.styles.fontSize = Math.min(rowFontSize, 8.5);
                }
                if (data.section === 'foot' && data.column.index === 1) data.cell.styles.halign = 'center';
                if (data.section === 'body' && String(data.row.raw?.[1] || '').startsWith('Add: Expenses')) {
                    data.cell.styles.fontStyle = 'bold';
                }
                // Packing type + country of origin row: smaller but bold.
                if (data.section === 'body' && String(data.row.raw?.[1] || '').includes('COUNTRY OF ORIGIN')) {
                    data.cell.styles.fontStyle = 'bold';
                    data.cell.styles.fontSize = Math.max(6, rowFontSize - 1.5);
                }
            }
        });

        let finalY = doc.lastAutoTable.finalY;
        // Reserved vertical space below the items table for Amount Chargeable, tax table,
        // bank details, declaration, signature/stamp box and the footer line.
        const footerReserve = 85;
        if (finalY + footerReserve > pageHeight - 10) {
            doc.addPage();
            finalY = 15;
        }

        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        const amtY = finalY + 5;
        doc.text("AMOUNT IN WORDS:", margin + 2, amtY);
        doc.setFont("helvetica", "normal");
        doc.text(`${convertNumberToWords(printedTotal)} Only.`, margin + 38, amtY, { maxWidth: contentWidth - 40 });

        // Payment Terms (from Edit All Details) — serial numbers, full width, one line each
        const termsList = (dd.paymentTerms || []).map(t => String(t || '').trim()).filter(Boolean);
        if (termsList.length) {
            const termsY = amtY + 7;
            doc.setFont("helvetica", "bold");
            doc.text("PAYMENT TERMS:", margin + 2, termsY);
            doc.setFont("helvetica", "normal");
            termsList.forEach((t, i) => {
                doc.text(`${i + 1}. ${t}`, margin + 2, termsY + 4 + (i * 3.5), { maxWidth: contentWidth - 6 });
            });
        }

        if (data.taxAmount > 0) {
            const taxTableY = amtY + 15 + (termsList.length ? (termsList.length - 1) * 3.5 : 0);
            const taxTableW = 100;
            const taxTableX = pageWidth - margin - taxTableW;
            doc.setLineWidth(0.1);
            doc.line(taxTableX, taxTableY, pageWidth - margin, taxTableY);
            doc.text(`${resolveTaxName(data)} %`, taxTableX + 5, taxTableY + 4);
            doc.text("Assessable Value", taxTableX + 35, taxTableY + 4);
            doc.text("Tax Amount", taxTableX + 75, taxTableY + 4);
            doc.line(taxTableX, taxTableY + 6, pageWidth - margin, taxTableY + 6);
            doc.setFont("helvetica", "normal");
            doc.text(`${formatTaxPercent(resolveTaxPercent(data))}%`, taxTableX + 5, taxTableY + 10);
            doc.text(Number(data.itemsTotal).toFixed(2), taxTableX + 55, taxTableY + 10, { align: 'right' });
            doc.text(Number(data.taxAmount).toFixed(2), pageWidth - margin - 2, taxTableY + 10, { align: 'right' });
            doc.line(taxTableX, taxTableY + 12, pageWidth - margin, taxTableY + 12);
            doc.setFont("helvetica", "bold");
            doc.text("Total", taxTableX + 5, taxTableY + 16);
            doc.text(Number(data.itemsTotal).toFixed(2), taxTableX + 55, taxTableY + 16, { align: 'right' });
            doc.text(Number(data.taxAmount).toFixed(2), pageWidth - margin - 2, taxTableY + 16, { align: 'right' });
            doc.line(taxTableX, taxTableY + 18, pageWidth - margin, taxTableY + 18);
        }

        const bank = data.companyBank || data.bankDetails || {};
        if (bank) {
            const termsExtra = termsList.length ? Math.min(24, Math.max(0, termsList.length - 4) * 3.5) : 0;
            const bankY = finalY + 36 + termsExtra;
            doc.setFontSize(8);
            doc.text("Bank Details for Payment:", margin + 2, bankY);
            doc.setFont("helvetica", "normal");
            doc.setFontSize(7);
            
            const bankInfo = [
                `Bank Name: ${bank.bankName || '-'}`,
                `Account Name: ${bank.accTitle || bank.bankTitle || (data.seller && data.seller.name) || '-'}`,
                `Account No: ${bank.accNumber || '-'}`,
                `IBAN: ${bank.iban || '-'}`,
                (bank.swift || bank.swiftCode) ? `Swift Code: ${bank.swift || bank.swiftCode}` : null
            ].filter(Boolean);

            bankInfo.forEach((line, idx) => {
                doc.text(line, margin + 2, bankY + 4 + (idx * 3.5));
            });
        }

        const sigBoxX = midX + 10;
        const sigBoxW = rightW - 10;
        const sigBoxTop = finalY + 38;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        doc.text(`FOR ${sellerName}`, sigBoxX + 2, sigBoxTop + 5);

        if (printOptions.signatureImage) {
            try {
                const img = await loadImage(printOptions.signatureImage);
                doc.addImage(img, 'PNG', sigBoxX + (sigBoxW / 2) - 15, sigBoxTop + 7, 30, 15);
            } catch (err) { console.error("Sig Image Error:", err); }
        }

        if (printOptions.stampImage) {
            try {
                const img = await loadImage(printOptions.stampImage);
                // Use scale factor if provided, else 1.0
                const scale = Number(printOptions.stampScale) || 1.0;
                const baseW = 25;
                const baseH = 20;
                doc.addImage(img, 'PNG', sigBoxX + 5, sigBoxTop + 10, baseW * scale, baseH * scale);
            } catch (err) { console.error("Stamp Image Error:", err); }
        }

        doc.setFont("helvetica", "bold");
        doc.text("Authorized Signatory", pageWidth - margin - 2, sigBoxTop + 32, { align: 'right' });

        // --- DEDICATED PAGE 2: EXPENSE BREAKDOWN SCHEDULE ---
        // Core invoice above stays pristine on page 1; expenses (when requested) always get their own page.
        if (printOptions.showExpenses && Array.isArray(data.expensesList) && data.expensesList.length > 0) {
            doc.addPage();
            let ey = 20;

            doc.setFont("helvetica", "bold");
            doc.setFontSize(13);
            doc.text("EXPENSE BREAKDOWN SCHEDULE", centerX, ey, { align: "center" });
            ey += 7;

            doc.setFont("helvetica", "normal");
            doc.setFontSize(9);
            doc.text(`Attached to Invoice No. ${data.invoiceNo || 'DRAFT'} dated ${formatDate(data.date)} — ${data.partyName || 'CASH CUSTOMER'}`, centerX, ey, { align: "center" });
            ey += 10;

            const expBreakdownTotal = data.expensesList.reduce((s, exp) => s + Number(exp.amount || 0), 0);
            const modeNote = data.expenseMode === 'include'
                ? 'Already included in the item rates on the invoice.'
                : data.expenseMode === 'add'
                    ? 'Added separately to the invoice total.'
                    : 'Shown for reference.';

            autoTable(doc, {
                startY: ey,
                head: [["Expense Description", "Amount (AED)"]],
                body: [
                    ...data.expensesList.map(exp => [exp.name, Number(exp.amount).toLocaleString('en-US', { minimumFractionDigits: 2 })]),
                    ["Total Expenses", expBreakdownTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })]
                ],
                theme: 'grid',
                tableWidth: contentWidth,
                margin: { left: margin },
                styles: { fontSize: 9, cellPadding: 3, lineColor: 0, lineWidth: 0.1, textColor: 0, font: "helvetica" },
                headStyles: { fillColor: [245, 235, 215], fontStyle: 'bold', halign: 'left', lineWidth: 0.1, lineColor: 0 },
                columnStyles: { 0: { cellWidth: contentWidth - 50 }, 1: { cellWidth: 50, halign: 'right' } },
                didParseCell: (cellData) => { if (cellData.row.index === data.expensesList.length) { cellData.cell.styles.fontStyle = 'bold'; cellData.cell.styles.fillColor = [250, 248, 240]; } }
            });

            const expFinalY = doc.lastAutoTable.finalY + 6;
            doc.setFont("helvetica", "italic");
            doc.setFontSize(8);
            doc.text(`Note: Expenses above are ${modeNote.toLowerCase()}`, margin + 2, expFinalY);

            doc.setFont("helvetica", "normal");
            doc.setFontSize(6);
            doc.text("This is a Computer-Generated Expense Schedule", centerX, pageHeight - 5, { align: 'center' });
        }

        if (action === 'preview') {
            window.open(doc.output('bloburl'), '_blank');
        } else if (action === 'return') {
            return doc;
        } else {
            doc.save(`Invoice_${data.invoiceNo || 'Draft'}.pdf`);
        }
    } catch (globalErr) {
        console.error("Global PDF Error:", globalErr);
        alert("Critical Error Generating PDF: " + globalErr.message);
    }
};

export const generatePackingListPDF = async (data, action = 'download', existingDoc = null) => {
    const { jsPDF, autoTable } = await loadPdfLibs();
    const doc = existingDoc || new jsPDF();
    if (existingDoc) doc.addPage();
    const pageWidth = 210;
    const pageHeight = 297;
    const margin = 10;
    const contentWidth = pageWidth - (margin * 2);
    const centerX = pageWidth / 2;
    const printOptions = data.printOptions || {};

    try {
        let titleY = 12;
        let startY = 20;

        if (printOptions.headerImage) {
            try {
                const img = await loadImage(printOptions.headerImage);
                const headerH = 30;
                doc.addImage(img, 'JPEG', margin, 5, contentWidth, headerH);
                titleY = 5 + headerH + 10;
                startY = titleY + 8;
            } catch (err) { console.warn("Header Error:", err); }
        }

        doc.setFont("helvetica", "bold");
        doc.setFontSize(18);
        doc.text(printOptions.selectedHeading || "PACKING LIST", centerX, titleY, { align: "center" });

        // --- Layout Constants ---
        const col1X = margin;
        const col2X = 105;
        const colW = (pageWidth / 2) - margin;
        let y = startY;

        // --- ROW 1: SELLER & DETAILS ---
        const row1H = 45;
        // Seller Box
        doc.setFontSize(8);
        doc.rect(col1X, y, colW, row1H);
        doc.text("SELLER :", col1X + 2, y + 3.5);

        const seller = data.seller || {};
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        doc.text(toUpper(seller.name || ""), col1X + 2, y + 10);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(10);
        doc.text("COMPANY ADDRESS:", col1X + 2, y + 15);
        doc.text(toLower(seller.address || ""), col1X + 2, y + 20, { maxWidth: colW - 4 });
        doc.text(`TRN : ${seller.trn || "-"}`, col1X + 2, y + 36);
        doc.text(`Email : ${toLower(seller.email || "-")}`, col1X + 2, y + 40);
        doc.text(`MOBILE : ${seller.phone || "-"}`, col1X + 2, y + 44);

        // Details Box
        doc.rect(col2X, y, colW, row1H);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.text("DETAILS :", col2X + 2, y + 3.5);

        const detailsData = [
            ["INVOICE NO", data.invoiceNo],
            ["INVOICE DATE", formatDate(data.date)],
            ["PI NO AND DATE", data.otherRef],
            ["BUYERS ORDER DATE", formatDate(data.date)],
            ["BUYERS ORDER NO", data.refNo],
            ["QUOTE NO", ""],
            ["OTHER REFERENCE", ""]
        ];
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7);
        detailsData.forEach((row, i) => {
            doc.text(row[0], col2X + 2, y + 10 + (i * 5));
            doc.text(String(row[1] || "-"), col2X + colW - 2, y + 10 + (i * 5), { align: 'right' });
        });

        y += row1H + 2;

        // --- ROW 2: CONSIGNEE & BUYER ---
        const row2H = 45;
        // Consignee
        doc.rect(col1X, y, colW, row2H);
        doc.setFont("helvetica", "bold");
        doc.text("CONSIGNEE :", col1X + 2, y + 3.5);
        doc.text(toUpper(data.consigneeName || data.partyName || ""), col1X + 2, y + 10);
        doc.setFont("helvetica", "normal");
        doc.text("COMPANY ADDRESS:", col1X + 2, y + 14);
        doc.text(toLower(data.consigneeAddress || data.partyAddress || ""), col1X + 2, y + 18, { maxWidth: colW - 4 });

        // Buyer
        doc.rect(col2X, y, colW, row2H);
        doc.setFont("helvetica", "bold");
        doc.text("BUYER :", col2X + 2, y + 3.5);
        doc.text(toUpper(data.buyerName || data.partyName || ""), col2X + 2, y + 10);
        doc.setFont("helvetica", "normal");
        doc.text("COMPANY ADDRESS:", col2X + 2, y + 14);
        doc.text(toLower(data.buyerAddress || data.partyAddress || ""), col2X + 2, y + 18, { maxWidth: colW - 4 });

        y += row2H + 2;

        // --- ROW 3: SHIPPING FIELDS ---
        const shipH = 8;
        const drawShipBox = (x, y, label, value) => {
            doc.rect(x, y, colW, shipH);
            doc.setFont("helvetica", "bold");
            doc.setFontSize(7);
            doc.text(label, x + 2, y + 3);
            doc.setFont("helvetica", "normal");
            doc.text(String(value || "-"), x + 2, y + 7);
        };

        drawShipBox(col1X, y, "COUNTRY OF ORIGIN (GOODS)", toUpper(data.countryOfOrigin));
        drawShipBox(col2X, y, "COUNTRY OF FINAL DESTINATION", toUpper(data.finalDestination));
        y += shipH + 2;
        drawShipBox(col1X, y, "PORT OF LOADING", toUpper(data.portOfLoading));
        drawShipBox(col2X, y, "PORT OF DISCHARGE", toUpper(data.portOfDischarge));
        y += shipH + 2;
        drawShipBox(col1X, y, "VESSEL NAME", toUpper(data.vesselName));
        drawShipBox(col2X, y, "VOYAGE NO.", toUpper(data.voyageNo));
        y += shipH + 4;

        // --- ITEMS TABLE ---
        const tableHeaders = [["SR.NO", "CONTAINER & \nSEAL NO.", "TYPE OF \nPACKING", "DESCRIPTION \nOF GOODS", "QUANTITY \n(MTS)"]];
        const tableBody = data.items.map((item, i) => {
            const qty = Number(item.quantity || 0);
            const tare = 0.250; // Manual sample tare for the MTS display
            const gross = qty + tare;

            return [
                i + 1,
                (data.containers && data.containers.length > 0)
                    ? data.containers.map(c => `${c.containerNo || ''}${c.sealNo ? ` / SEAL: ${c.sealNo}` : ''}`).join('\n')
                    : (data.containerNo || "") + (data.sealNo ? `\nSEAL NO: ${data.sealNo}` : ""),
                data.packingType === 'loose' ? 'LOOSE' : 'JUMBO BAGS',
                `${item.productName}\n${item.description || ""}`,
                `${gross.toFixed(3)} GROSS WEIGHT\n${tare.toFixed(3)} TARE WEIGHT\n${qty.toFixed(3)} NET WEIGHT`
            ];
        });

        autoTable(doc, {
            startY: y,
            head: tableHeaders,
            body: tableBody,
            theme: 'plain',
            styles: { fontSize: 8, cellPadding: 2, lineColor: 0, lineWidth: 0.1, valign: 'middle', font: "helvetica", textColor: 0 },
            headStyles: { fillColor: [240, 240, 240], fontStyle: 'bold', halign: 'center', lineWidth: 0.1, lineColor: 0 },
            columnStyles: { 0: { cellWidth: 12, halign: 'center' }, 1: { cellWidth: 35 }, 2: { cellWidth: 35 }, 3: { cellWidth: 60 }, 4: { cellWidth: 48, halign: 'right' } },
            foot: [["", "", "TOTAL", "", `${data.items.reduce((s, i) => s + Number(i.quantity), 0).toFixed(3)} NET MTS`]],
            footStyles: { fontStyle: 'bold', halign: 'right', fillColor: [240, 240, 240], textColor: 0, lineWidth: 0.1, lineColor: 0 }
        });

        let finalY = doc.lastAutoTable.finalY + 10;
        if (finalY > 260) { doc.addPage(); finalY = 20; }

        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        const sName = seller.name ? seller.name.toUpperCase() : "COMPANY NAME";
        doc.text(`FOR ${sName}`, pageWidth - margin - 2, finalY, { align: 'right' });

        if (printOptions.stampImage) {
            try {
                const img = await loadImage(printOptions.stampImage);
                const scale = Number(printOptions.stampScale) || 1.0;
                doc.addImage(img, 'PNG', pageWidth - margin - 50, finalY + 5, 25 * scale, 20 * scale);
            } catch (e) { }
        }
        if (printOptions.signatureImage) {
            try {
                const img = await loadImage(printOptions.signatureImage);
                doc.addImage(img, 'PNG', pageWidth - margin - 40, finalY + 5, 30, 15);
            } catch (e) { }
        }

        doc.text("Authorized Signatory", pageWidth - margin - 2, finalY + 30, { align: 'right' });

        if (action === 'preview') {
            window.open(doc.output('bloburl'), '_blank');
        } else if (action === 'return') {
            return doc;
        } else {
            doc.save(`PackingList_${data.invoiceNo || 'Draft'}.pdf`);
        }

    } catch (err) {
        console.error("Packing List PDF Error:", err);
        alert("Error: " + err.message);
    }
};

export const generateBillOfExchangePDF = async (data, action = 'download', existingDoc = null) => {
    const { jsPDF } = await loadPdfLibs();
    const doc = existingDoc || new jsPDF();
    if (existingDoc) doc.addPage();
    const pageWidth = 210;
    const margin = 20;
    const centerX = pageWidth / 2;
    const seller = data.seller || {};
    const amount = Number(data.grandTotalForeign || 0);

    try {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(16);
        doc.text("BILL OF EXCHANGE", centerX, 30, { align: "center" });
        doc.setLineWidth(0.5);
        doc.line(centerX - 25, 31, centerX + 25, 31);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(11);
        let y = 50;

        doc.text(`INV NO. ${data.invoiceNo || 'DRAFT'}`, margin, y);
        y += 10;
        doc.text(`For: ${amount.toFixed(2)} ${data.currencySymbol || 'AED'}`, margin, y);
        y += 20;

        const words = convertNumberToWords(amount).toUpperCase().split('DIRHAMS')[0].trim();
        const filsPart = convertNumberToWords(amount).toUpperCase().split('DIRHAMS')[1]?.replace('AND', '').replace('FILS', '').trim() || 'ZERO';

        // Exact format from image: DIRHAMS: [WORDS] AND [FILS] FILS AED ONLY
        const combinedWords = `DIRHAMS: ${words} AND ${filsPart} FILS ${data.currencySymbol || 'AED'} ONLY`;

        const tenor = data.boeTenor || '90 DAYS D/A';
        const bank = data.boeBank || 'HABIB BANK AG ZURICH';

        const mainText = `At ${tenor} of First Bill of Exchange (First of the same Tenor and date being unpaid) pay to ${bank} or order the sum of ${combinedWords}`;

        doc.text(mainText, margin, y, { maxWidth: pageWidth - (margin * 2), lineHeightFactor: 1.5 });
        y += 25;

        doc.text("Drawn Under ", margin, y);
        const duWidth = doc.getTextWidth("Drawn Under ");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        doc.text(toUpper(seller.name || ''), margin + duWidth, y);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(10);
        y += 15;

        doc.setFont("helvetica", "bold");
        doc.text("To:", margin, y);
        y += 8;
        doc.setFont("helvetica", "normal");
        doc.text(data.buyerName || data.partyName || "", margin, y);
        y += 6;
        doc.text(data.buyerAddress || data.partyAddress || "", margin, y, { maxWidth: pageWidth - (margin * 2) });

        if (action === 'preview') {
            window.open(doc.output('bloburl'), '_blank');
        } else if (action === 'return') {
            return doc;
        } else {
            doc.save(`BillOfExchange_${data.invoiceNo || 'Draft'}.pdf`);
        }
    } catch (err) {
        console.error("BOE PDF Error:", err);
        alert("Error: " + err.message);
    }
};

export const generateBankApplicationPDF = async (data, action = 'download', existingDoc = null) => {
    const { jsPDF } = await loadPdfLibs();
    const doc = existingDoc || new jsPDF();
    if (existingDoc) doc.addPage();
    const pageWidth = 210;
    const pageHeight = 297;
    const margin = 10;
    const contentWidth = pageWidth - (margin * 2);
    const centerX = pageWidth / 2;
    const seller = data.seller || {};
    const printOptions = data.printOptions || {};
    const hbz = data.hbzOptions || {};

    const GREEN = [34, 139, 34]; // Forest Green
    const DARK_BLUE = [0, 0, 128]; // For labels if needed

    try {
        let y = 10;

        // 1. DATE SECTION
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8);
        doc.text("Date", margin, y + 4);

        const dateParts = (data.date || '').split('-'); // YYYY-MM-DD
        const d_val = dateParts[2] || '';
        const m_val = dateParts[1] || '';
        const y_val = dateParts[0] || '';

        // Draw date boxes with labels
        const dateDigitW = 7;
        const dateDigitH = 6;
        let dx = margin + 10;

        // Day
        drawDigitBoxes(doc, dx, y, 2, dateDigitW, dateDigitH, d_val);
        doc.setFontSize(6);
        doc.text("day", dx + 2, y + 7.5);
        dx += (2 * dateDigitW) + 2;

        // Month
        drawDigitBoxes(doc, dx, y, 2, dateDigitW, dateDigitH, m_val);
        doc.text("month", dx + 2, y + 7.5);
        dx += (2 * dateDigitW) + 2;

        // Year
        drawDigitBoxes(doc, dx, y, 4, dateDigitW, dateDigitH, y_val);
        doc.text("year", dx + 2, y + 7.5);

        y += 12;

        // 2. BRANCH SECTION
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        const branchName = data.bankBranch || '';
        doc.text(branchName, margin, y);
        const branchW = doc.getTextWidth(branchName);
        doc.line(margin, y + 0.5, margin + 45, y + 0.5);
        doc.setFont("helvetica", "normal");
        doc.text("Branch,", margin + 47, y);

        y += 5;
        doc.text("United Arab Emirates.", margin, y);

        y += 10;

        // 3. CUSTOMER REFERENCE SECTION
        doc.setDrawColor(...GREEN);
        doc.setLineWidth(0.4);
        const sectionTitle = "CUSTOMER REFERENCE";
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9);
        doc.setTextColor(...GREEN);
        const sTitleW = doc.getTextWidth(sectionTitle);
        doc.line(margin, y - 1, margin + (contentWidth / 2) - (sTitleW / 2) - 5, y - 1);
        doc.text(sectionTitle, (pageWidth / 2) - (sTitleW / 2), y);
        doc.line((pageWidth / 2) + (sTitleW / 2) + 5, y - 1, pageWidth - margin, y - 1);

        y += 3;
        doc.setDrawColor(0);
        doc.setLineWidth(0.2);
        doc.rect(margin, y, contentWidth, 48);

        doc.setTextColor(0);
        doc.setFontSize(8);
        let sy = y + 5;

        // Mail to
        doc.setFont("helvetica", "normal");
        doc.text("Mail to", margin + 2, sy);
        doc.setFontSize(6);
        doc.text("(Bank name & address)", margin + 12, sy);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        const bankAddr = (data.companyBank)
            ? `${data.companyBank.bankName}\n${data.companyBank.branch || ''} ${data.companyBank.city || ''} ${data.companyBank.country || ''}`.trim()
            : (data.boeBank || data.bankMailTo || "");
        doc.text(bankAddr, margin + 45, sy, { maxWidth: contentWidth - 48 });
        doc.line(margin + 45, sy + 1, margin + contentWidth - 2, sy + 1);
        doc.line(margin + 45, sy + 6, margin + contentWidth - 2, sy + 6);

        sy += 12;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8);
        doc.text("Drawee", margin + 2, sy);
        doc.setFontSize(6);
        doc.text("(LC applicant)/Drawn on", margin + 13, sy);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        const drawee = data.buyerName || data.partyName || "";
        doc.text(drawee, margin + 45, sy);
        doc.line(margin + 45, sy + 1, margin + contentWidth - 2, sy + 1);

        sy += 10;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8);
        doc.text("Drawer", margin + 2, sy);
        doc.setFontSize(6);
        doc.text("(Beneficiary) name", margin + 13, sy);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        const drawer = (data.companyBank && data.companyBank.accTitle)
            ? data.companyBank.accTitle
            : (seller.name || "");
        doc.text(drawer, margin + 45, sy);
        doc.line(margin + 45, sy + 1, margin + contentWidth - 2, sy + 1);

        sy += 10;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8);
        doc.text("Drawer", margin + 2, sy);
        doc.setFontSize(6);
        doc.text("(Beneficiary) account number", margin + 13, sy);

        const rawAcc = (data.companyBank && data.companyBank.accNumber)
            ? data.companyBank.accNumber
            : (data.bankBeneficiaryAcc || "0201111203111050113988");
        const accNoFromData = rawAcc.replace(/\D/g, '');
        const dispAcc = accNoFromData.slice(0, 22).padStart(22, '0'); // Ensure 22 digits max/pad or trim
        drawDigitBoxes(doc, margin + 60, sy - 4, 22, 5.5, 6, dispAcc);
        doc.setFontSize(6);
        doc.text("22 digits", margin + 60, sy + 4);

        sy += 8;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8);
        doc.text("Your reference", margin + 2, sy);
        doc.setFontSize(6);
        doc.text("(Invoice number)", margin + 22, sy);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        const refNo = data.invoiceNo || "BD1505CO1605MDSPN";
        doc.rect(margin + contentWidth - 75, sy - 4, 73, 6.5);
        doc.text(refNo, margin + contentWidth - 73, sy + 1);

        y += 55;

        // 4. COMMODITY & SHIPMENT INFO
        doc.setFontSize(8);
        doc.setFont("helvetica", "normal");
        doc.text("Commodity", margin, y);
        doc.setFont("helvetica", "bold underline");
        const itemNames = (data.items || []).map(i => i.productName).filter(Boolean).join(', ');
        const commodity = itemNames || data.bankCommodity || "PRINTED PLASTICS AND OTHER GOODS TO DECLARE";
        doc.text(commodity, margin + 17, y, { maxWidth: contentWidth - 95 });

        doc.setFont("helvetica", "normal");
        doc.text("Mode of shipment", margin + 132, y);
        drawCheckbox(doc, margin + 158, y - 2.5, 3, true);
        doc.setFontSize(7); doc.text("Sea", margin + 162, y);
        drawCheckbox(doc, margin + 170, y - 2.5, 3, false); doc.text("Air", margin + 174, y);
        drawCheckbox(doc, margin + 180, y - 2.5, 3, false); doc.text("Road", margin + 184, y);

        y += 8;
        doc.setFontSize(8);
        doc.setFont("helvetica", "normal");
        doc.text("Shipment from", margin, y);
        doc.setFont("helvetica", "bold underline");
        doc.text(data.portOfLoading || "SPAIN", margin + 25, y);

        doc.setFont("helvetica", "normal");
        doc.text("Shipment to", margin + 78, y);
        doc.setFont("helvetica", "bold underline");
        doc.text(data.portOfDischarge || "KARACHI PAKISTAN", margin + 98, y);

        doc.setFont("helvetica", "normal");
        doc.text("Tenor", margin + 155, y);
        doc.setFont("helvetica", "bold");
        doc.rect(margin + 165, y - 4, contentWidth - 155, 6);
        doc.text(data.boeTenor || "D/A 90 DAYS", margin + 167, y);

        y += 8;
        doc.setFont("helvetica", "normal");
        doc.text("Bill amount", margin, y);
        doc.setFont("helvetica", "bold");
        doc.rect(margin + 18, y - 4, 52, 6);
        doc.text(`${Number(data.grandTotalForeign || 0).toFixed(2)} ${data.currencySymbol || 'AED'}`, margin + 20, y);

        doc.setFont("helvetica", "normal");
        doc.text("Other Charges", margin + 75, y);
        doc.line(margin + 98, y + 0.5, margin + 140, y + 0.5);

        doc.setFont("helvetica", "normal");
        doc.text("Total amount", margin + 145, y);
        doc.setFont("helvetica", "bold");
        doc.rect(margin + 165, y - 4, contentWidth - 155, 6);
        doc.text(`${Number(data.grandTotalForeign || 0).toFixed(2)} ${data.currencySymbol || 'AED'}`, margin + 167, y);

        y += 10;

        // 5. ENCLOSED DOCUMENTS SECTION
        const drawEnclosedBox = (startY, title, showCheckboxes = true) => {
            doc.setDrawColor(...GREEN);
            doc.setLineWidth(0.4);
            doc.rect(margin, startY, contentWidth, title === "ENCLOSED DOCUMENTS UNDER COLLECTION" ? 38 : 34);

            // Section Title with separator
            doc.setFont("helvetica", "bold");
            doc.setFontSize(8);
            doc.setTextColor(...GREEN);
            const fullTitle = title + " (check the document(s) enclosed)";
            const tW = doc.getTextWidth(fullTitle);

            doc.setFillColor(255);
            doc.rect(margin + 5, startY - 2, tW + 4, 4, 'F');
            drawCheckbox(doc, margin + 2, startY - 1.5, 3, false);
            doc.text(fullTitle, margin + 7, startY + 1);

            doc.setTextColor(0);
            return startY + 8;
        };

        // COLLECTION BOX
        let colY = drawEnclosedBox(y, "ENCLOSED DOCUMENTS UNDER COLLECTION");
        doc.setFontSize(8);
        const releaseAny = hbz.releaseAgainstPayment || hbz.releaseAgainstAcceptance || hbz.releaseAgainstAvalised || hbz.releaseAgainstOthers;
        drawCheckbox(doc, margin + 2, colY - 2.5, 3, releaseAny);
        doc.setFont("helvetica", "bold");
        doc.text("Release documents against", margin + 7, colY);
        doc.setFont("helvetica", "normal");
        drawCheckbox(doc, margin + 48, colY - 2.5, 3, hbz.releaseAgainstPayment || false); doc.text("Payment", margin + 53, colY);
        drawCheckbox(doc, margin + 68, colY - 2.5, 3, hbz.releaseAgainstAcceptance || false); doc.text("Acceptance", margin + 73, colY);
        drawCheckbox(doc, margin + 92, colY - 2.5, 3, hbz.releaseAgainstAvalised || false); doc.text("Avalised", margin + 97, colY);
        drawCheckbox(doc, margin + 115, colY - 2.5, 3, hbz.releaseAgainstOthers || false); doc.text("Others", margin + 120, colY);
        doc.setFont("helvetica", "bold");
        const othersText = hbz.releaseAgainstOthersText || "";
        doc.text(othersText, margin + 132, colY);
        doc.line(margin + 132, colY + 1, margin + contentWidth - 2, colY + 1);

        colY += 6;
        drawCheckbox(doc, margin + 2, colY - 2.5, 3, hbz.chargesOnDrawee || false); doc.text("All your charges on Drawee's account.", margin + 7, colY);
        colY += 5;
        drawCheckbox(doc, margin + 2, colY - 2.5, 3, hbz.protestNonPayment || false); doc.text("Protest for non-acceptance and/or non payment.", margin + 7, colY);
        colY += 5;
        drawCheckbox(doc, margin + 2, colY - 2.5, 3, hbz.doNotProtest || false); doc.text("Do not protest.", margin + 7, colY);
        colY += 5;
        drawCheckbox(doc, margin + 2, colY - 2.5, 3, hbz.doNotWaiveCharges || false); doc.text("Do not waive collection charges if refused.", margin + 7, colY);
        colY += 5;
        const ourCharges = hbz.ourChargesText || "____________________________";
        // Check if ourCharges has value, if so tick checkbox? User didn't ask for checkbox for this line, but the line has a checkbox in previous code?
        // Let's check previous code. Line 893: drawCheckbox(doc, margin + 2, colY - 2.5, 3, false);
        // The prompt says "Our charges of ... to be collected".
        // Use a heuristic: if text is entered, tick the box.
        const hasOurCharges = !!hbz.ourChargesText;
        drawCheckbox(doc, margin + 2, colY - 2.5, 3, hasOurCharges);
        doc.text(`Our charges of ${ourCharges} to be collected from drawee plus your charges.`, margin + 7, colY);

        y += 45;

        // LETTER OF CREDIT BOX
        let lcY = drawEnclosedBox(y, "ENCLOSED DOCUMENTS UNDER LETTER OF CREDIT");
        doc.setFontSize(8);
        drawCheckbox(doc, margin + 2, lcY - 2.5, 3, false);
        doc.text("Letter of credit number", margin + 7, lcY);
        doc.rect(margin + 42, lcY - 4, 48, 6);

        lcY += 6;
        drawCheckbox(doc, margin + 2, lcY - 2.5, 3, false); doc.text("Original LC enclosed.", margin + 7, lcY);
        lcY += 5;
        drawCheckbox(doc, margin + 2, lcY - 2.5, 3, false); doc.text("Original LC retained by the Bank.", margin + 7, lcY);
        lcY += 5;
        drawCheckbox(doc, margin + 2, lcY - 2.5, 3, false);
        doc.text("In accordance with the Uniform Customs and Practice for Documentary Credits currently prevailing, we confirm that all", margin + 7, lcY);
        lcY += 4;
        doc.text("amendments are accepted (if any).", margin + 7, lcY);

        y += 42;

        // 6. BOTTOM DETAILS
        doc.setFontSize(8);
        doc.setFont("helvetica", "normal");
        doc.text("Please mark the number of documents attached", margin, y);
        doc.setFont("helvetica", "bold underline");
        doc.text(hbz.attachmentsSummary || data.bankAttachments || "BL ORIGINAL 3,COPY 3,INVOICE 3, PAKISNG LIST 3", margin + 72, y);

        y += 8;
        doc.text("Draft at", margin, y);
        drawCheckbox(doc, margin + 14, y - 2.5, 3, hbz.draftSight || false); doc.text("Sight", margin + 18, y);
        drawCheckbox(doc, margin + 28, y - 2.5, 3, hbz.draftUsance || false); doc.text("Usance", margin + 32, y);
        doc.line(margin + 45, y + 0.5, margin + 120, y + 0.5);

        doc.text("Visa Inv :", margin + 125, y);
        doc.setFont("helvetica", "bold"); doc.text(hbz.visaInv || "", margin + 140, y); doc.setFont("helvetica", "normal");
        doc.line(margin + 140, y + 0.5, margin + 185, y + 0.5);

        doc.text("Others :", margin + 188, y);
        doc.setFont("helvetica", "bold"); doc.text(hbz.other1 || "", margin + 200, y); doc.setFont("helvetica", "normal");

        y += 6;
        doc.text("B/L or AWB :", margin, y);
        drawCheckbox(doc, margin + 20, y - 2.5, 3, hbz.blOriginal || false); doc.text("Original", margin + 24, y);
        drawCheckbox(doc, margin + 38, y - 2.5, 3, hbz.blNonNegotiable || false); doc.text("Non Negotiable", margin + 42, y);
        doc.line(margin + 65, y + 0.5, margin + 120, y + 0.5);

        doc.text("P/L         :", margin + 125, y);
        doc.setFont("helvetica", "bold"); doc.text(hbz.packingList || "", margin + 140, y); doc.setFont("helvetica", "normal");
        doc.line(margin + 140, y + 0.5, margin + 185, y + 0.5);

        doc.text("Others :", margin + 188, y);
        doc.setFont("helvetica", "bold"); doc.text(hbz.other2 || "", margin + 200, y); doc.setFont("helvetica", "normal");

        y += 6;
        doc.text("Invoice      :", margin, y);
        doc.setFont("helvetica", "bold");
        doc.text(data.invoiceNo || "BD1505CO1605MDSPN", margin + 20, y);
        doc.line(margin + 20, y + 0.5, margin + 120, y + 0.5);
        doc.setFont("helvetica", "normal");

        doc.text("C/O        :", margin + 125, y);
        doc.setFont("helvetica", "bold"); doc.text(hbz.certificateOrigin || "", margin + 140, y); doc.setFont("helvetica", "normal");
        doc.line(margin + 140, y + 0.5, margin + 185, y + 0.5);

        doc.text("Others :", margin + 188, y);
        doc.setFont("helvetica", "bold"); doc.text(hbz.other3 || "", margin + 200, y); doc.setFont("helvetica", "normal");

        y += 12;
        doc.setFontSize(8);
        doc.text("Kindly credit the proceeds to our above mentioned account after deduction of your charges. By signing below, I/we accept the", margin, y);
        y += 4;
        doc.text("Terms and Conditions applicable to this product.", margin, y);

        // 7. SIGNATURE SECTION
        y += 10;
        doc.setLineWidth(0.2);
        const sigLineY = y + 15;
        doc.line(margin, sigLineY, margin + 45, sigLineY);
        doc.line(margin + 55, sigLineY, margin + 100, sigLineY);
        doc.line(margin + 110, sigLineY, margin + 130, sigLineY);

        doc.setFontSize(6);
        doc.text("authorized signatory(s)", margin, sigLineY + 3);

        // Stamp and Signature Images
        if (printOptions.stampImage || printOptions.signatureImage) {
            const scale = printOptions.stampScale || 1;
            const size = 30 * scale;
            const imgX = margin + 5;
            const imgY = sigLineY - size + 2;

            if (printOptions.signatureImage) {
                try {
                    const sigImg = await loadImage(printOptions.signatureImage);
                    doc.addImage(sigImg, 'PNG', imgX, imgY, size, size);
                } catch (e) { console.warn("Sig fail", e); }
            }
            if (printOptions.stampImage) {
                try {
                    const stampImg = await loadImage(printOptions.stampImage);
                    doc.addImage(stampImg, 'PNG', imgX, imgY, size, size);
                } catch (e) { console.warn("Stamp fail", e); }
            }
        }

        // OFFICE USE BOX
        doc.setDrawColor(...GREEN);
        doc.setLineWidth(0.4);
        doc.rect(margin + 140, sigLineY - 14, contentWidth - 140, 16);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(...GREEN);
        const offTitle = "FOR OFFICE USE";
        const offW = doc.getTextWidth(offTitle);
        doc.setFillColor(255);
        doc.rect(margin + 140 + 2, sigLineY - 16, offW + 4, 4, 'F');
        doc.text(offTitle, margin + 140 + 4, sigLineY - 13);

        doc.setTextColor(150);
        doc.rect(margin + contentWidth - 10, sigLineY - 11, 8, 8, 'D');
        doc.setFontSize(10);
        doc.text("SV", margin + contentWidth - 8.5, sigLineY - 4.5);

        doc.setFontSize(6);
        doc.setTextColor(0);
        doc.text("signature", margin + 142, sigLineY - 1);
        doc.text("Verified by ____________________", margin + 142, sigLineY + 3);

        // FOOTER
        doc.setFillColor(...GREEN);
        doc.rect(0, 290, pageWidth, 7, 'F');
        doc.setTextColor(255);
        doc.setFontSize(10);
        doc.setFont("courier", "bold");
        doc.text("TF03JUN21/IBUAE | Page 1/1", pageWidth - margin, 294.5, { align: 'right' });

        if (action === 'preview') {
            window.open(doc.output('bloburl'), '_blank');
        } else if (action === 'return') {
            return doc;
        } else {
            doc.save(`BankApplication_${data.invoiceNo || 'Draft'}.pdf`);
        }

    } catch (err) {
        console.error("Bank Form Error:", err);
        alert("Error: " + err.message);
    }
};

export const generateSelectedDocsPDF = async (data, action = 'download') => {
    const selected = data.printOptions?.selectedDocs || ['invoice'];
    if (selected.length === 0) {
        alert("Please select at least one document.");
        return;
    }

    // Sort to ensure a logical order: Invoice -> Packing List -> BOE -> Bank Form
    const order = ['invoice', 'packing_list', 'bill_of_exchange', 'bank_application'];

    // Sort logic: if objects, sort by templateId's position in order array
    const sorted = [...selected].sort((a, b) => {
        const idA = typeof a === 'string' ? a : a.templateId;
        const idB = typeof b === 'string' ? b : b.templateId;
        return order.indexOf(idA) - order.indexOf(idB);
    });

    let combinedDoc = null;

    try {
        for (const docItem of sorted) {
            const type = typeof docItem === 'string' ? docItem : docItem.templateId;
            const customName = typeof docItem === 'string' ? null : docItem.name;

            // Create a local copy of data to set the specific heading for this doc
            const docData = {
                ...data,
                printOptions: {
                    ...data.printOptions,
                    selectedHeading: customName || data.printOptions?.selectedHeading || (type === 'invoice' ? 'INVOICE' : type.replace('_', ' ').toUpperCase())
                }
            };

            if (type === 'invoice') {
                combinedDoc = await generateInvoicePDF(docData, 'return', combinedDoc);
            } else if (type === 'packing_list') {
                combinedDoc = await generatePackingListPDF(docData, 'return', combinedDoc);
            } else if (type === 'bill_of_exchange') {
                combinedDoc = await generateBillOfExchangePDF(docData, 'return', combinedDoc);
            } else if (type === 'bank_application') {
                combinedDoc = await generateBankApplicationPDF(docData, 'return', combinedDoc);
            }
        }

        if (combinedDoc) {
            if (action === 'preview') {
                window.open(combinedDoc.output('bloburl'), '_blank');
            } else {
                combinedDoc.save(`Documents_${data.invoiceNo || 'Draft'}.pdf`);
            }
        }
    } catch (err) {
        console.error("Combined PDF Error:", err);
        alert("Error generating combined document: " + err.message);
    }
};

export const downloadInvoiceExcel = (data) => {
    const rows = [
        ['INVOICE'],
        ['Invoice No', data.invoiceNo, 'Date', formatDate(data.date)],
        ['Customer', data.partyName],
        ['Description', `Qty (${data.baseUnitSymbol || 'KGS'})`, 'Rate', 'Amount'],
        ...data.items.map(i => [i.productName, i.quantity, i.rate, i.total]),
        ['', '', 'Total', data.grandTotalForeign]
    ];

    let html = '<html><head><meta charset="UTF-8"></head><body><table>';
    rows.forEach(row => {
        html += '<tr>' + row.map(cell => `<td>${cell || ''}</td>`).join('') + '</tr>';
    });
    html += '</table></body></html>';

    const blob = new Blob([html], { type: 'application/vnd.ms-excel' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Invoice_${data.invoiceNo || 'Draft'}.xls`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
};

export const generateAccountingVoucherPDF = async (data, action = 'download', existingDoc = null) => {
    const { jsPDF, autoTable } = await loadPdfLibs();
    const doc = existingDoc || new jsPDF();
    if (existingDoc) doc.addPage();
    const pageWidth = 210;
    const margin = 10;
    const contentWidth = pageWidth - (margin * 2);
    const centerX = pageWidth / 2;
    const printOptions = data.printOptions || {};

    try {
        let titleY = 12;
        let startY = 20;

        if (printOptions.headerImage) {
            try {
                const img = await loadImage(printOptions.headerImage);
                const headerH = 30;
                doc.addImage(img, 'JPEG', margin, 5, contentWidth, headerH);
                titleY = 5 + headerH + 10;
                startY = titleY + 8;
            } catch (err) { console.warn("Header Error:", err); }
        }

        const vType = data.type || 'out';
        const title = printOptions.selectedHeading || (vType === 'in' ? "RECEIPT VOUCHER" : vType === 'out' ? "PAYMENT VOUCHER" : vType === 'journal' ? "JOURNAL VOUCHER" : "CONTRA VOUCHER");

        doc.setFont("helvetica", "bold");
        doc.setFontSize(18);
        doc.text(title, centerX, titleY, { align: "center" });

        doc.setLineWidth(0.1);
        doc.rect(margin, startY, contentWidth, 30);

        doc.setFontSize(9);
        doc.text(`Voucher No: ${data.refNo || '-'}`, margin + 2, startY + 8);
        doc.text(`Date: ${formatDate(data.date)}`, pageWidth - margin - 2, startY + 8, { align: 'right' });

        doc.text(`Source (Account): ${data.sourceName || '-'}`, margin + 2, startY + 18);
        doc.text(`Currency: ${data.currencySymbol || 'AED'} ${data.exchangeRate !== 1 ? `(Rate: ${data.exchangeRate})` : ''}`, margin + 2, startY + 25);

        // Body Table
        const headers = [["Particulars", "Narrations", "Amount"]];
        let body = [];
        if (data.isMulti && data.splits) {
            body = data.splits.map(s => [
                s.targetName || '---',
                s.description || '',
                Number(s.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            ]);
        } else {
            body = [[
                data.targetName || '---',
                data.narration || '',
                Number(data.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            ]];
        }

        autoTable(doc, {
            startY: startY + 35,
            head: headers,
            body: body,
            theme: 'plain',
            tableWidth: contentWidth,
            margin: { left: margin },
            styles: { fontSize: 10, cellPadding: 5, lineColor: 0, lineWidth: 0.1, font: "helvetica", textColor: 0 },
            headStyles: { fillColor: [240, 240, 240], fontStyle: 'bold', halign: 'center', lineWidth: 0.1, lineColor: 0 },
            columnStyles: { 0: { cellWidth: 70 }, 1: { cellWidth: 80 }, 2: { cellWidth: 40, halign: 'right' } },
            foot: [["Total", "", Number(data.baseAmount || data.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })]],
            footStyles: { fontStyle: 'bold', halign: 'right', fillColor: [240, 240, 240], textColor: 0, lineWidth: 0.1, lineColor: 0 }
        });

        let finalY = doc.lastAutoTable.finalY + 10;
        doc.setFontSize(9);
        doc.text(`Amount in words: ${convertNumberToWords(data.baseAmount || data.amount)} ONLY`, margin, finalY);

        if (data.narration && !data.isMulti) {
            finalY += 10;
            doc.text(`Remarks: ${data.narration}`, margin, finalY, { maxWidth: contentWidth });
        }

        // Signature area
        finalY = Math.max(finalY + 30, 250);
        doc.line(margin, finalY, margin + 50, finalY);
        doc.text("Accountant", margin + 5, finalY + 5);

        doc.line(centerX - 25, finalY, centerX + 25, finalY);
        doc.text("Receiver", centerX - 10, finalY + 5);

        doc.line(pageWidth - margin - 50, finalY, pageWidth - margin, finalY);
        doc.text("Authorized Signatory", pageWidth - margin - 45, finalY + 5);

        if (action === 'preview') {
            window.open(doc.output('bloburl'), '_blank');
        } else if (action === 'return') {
            return doc;
        } else {
            doc.save(`${title.replace(/\s+/g, '_')}_${data.refNo || 'Draft'}.pdf`);
        }
    } catch (err) {
        console.error("Voucher PDF Error:", err);
        alert("Error: " + err.message);
    }
};

export const generateExportInvoicePDF = async (data, action = 'download', existingDoc = null) => {
    const { jsPDF, autoTable } = await loadPdfLibs();
    const doc = existingDoc || new jsPDF();
    if (existingDoc) doc.addPage();
    const pageWidth = 210;
    const pageHeight = 297;
    const margin = 10;
    const contentWidth = pageWidth - (margin * 2);
    const centerX = pageWidth / 2;
    const printOptions = data.printOptions || {};

    try {
        let titleY = 12;
        let startY = 20;

        if (printOptions.headerImage) {
            try {
                const img = await loadImage(printOptions.headerImage);
                const headerH = 30;
                doc.addImage(img, 'JPEG', margin, 5, contentWidth, headerH);
                titleY = 5 + headerH + 10;
                startY = titleY + 8;
            } catch (err) { console.warn("Header Error:", err); }
        }

        doc.setFont("helvetica", "bolditalic");
        doc.setFontSize(18);
        doc.text(printOptions.selectedHeading || "COMMERCIAL INVOICE", centerX, titleY, { align: "center" });

        // --- Layout Constants ---
        const col1X = margin;
        const col2X = 105;
        const colW = (pageWidth / 2) - margin;
        let y = startY;

        const rowH = 7; // Height of each sub-row
        
        doc.setLineWidth(0.3);
        doc.rect(col1X, y, contentWidth, 120); // Main Box
        doc.line(col2X, y, col2X, y + 120); // Center vertical line

        // --- LEFT COLUMN ---
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        doc.text("SHIPPER", col1X + 2, y + 5);
        doc.line(col1X, y + rowH, col2X, y + rowH);
        
        const seller = data.seller || {};
        let leftY = y + rowH + 5;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        const shipperName = seller.name ? seller.name.toUpperCase() : "AL SAHAM AL AHMAR METALS SCRAP TR";
        doc.text(shipperName, col1X + 2, leftY);
        
        doc.setFont("helvetica", "normal");
        doc.setFontSize(10);
        leftY += rowH;
        doc.text(seller.address ? `P.O BOX ${toLower(seller.address.split('\n').join(' '))}` : '', col1X + 2, leftY, { maxWidth: colW - 4 });
        leftY += rowH;
        doc.text(seller.phone ? `MOBILE NO ${seller.phone}` : '', col1X + 2, leftY);
        leftY += rowH;
        doc.text(seller.trn ? `TRN NO ${seller.trn}` : '', col1X + 2, leftY);
        leftY += rowH;
        doc.text(seller.email ? `EMAIL ADDRESS :${toLower(seller.email)}` : '', col1X + 2, leftY, { maxWidth: colW - 4 });
        
        // Buyer Section
        const buyerY = y + 50;
        doc.line(col1X, buyerY, col2X, buyerY);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        doc.text("BUYER", col1X + 2, buyerY + 5);
        doc.line(col1X, buyerY + rowH, col2X, buyerY + rowH);
        
        leftY = buyerY + rowH + 5;
        doc.text(toUpper(data.buyerName || data.partyName || ""), col1X + 2, leftY);
        doc.setFont("helvetica", "normal");
        leftY += rowH;
        const buyerAddr = data.buyerAddress || data.partyAddress || "";
        doc.text(toLower(buyerAddr), col1X + 2, leftY, { maxWidth: colW - 4 });
        
        // --- RIGHT COLUMN ---
        let ry = y;
        
        const drawRightRow = (label, value, h = rowH) => {
            doc.setFont("helvetica", "bold");
            let labelFontSize = 10;
            doc.setFontSize(labelFontSize);
            while (doc.getTextWidth(label) > 31 && labelFontSize > 5) {
                labelFontSize -= 0.5;
                doc.setFontSize(labelFontSize);
            }
            doc.text(label, col2X + 2, ry + 5);
            doc.line(col2X + 35, ry, col2X + 35, ry + h); // Vertical separator for label/value
            
            doc.setFont("helvetica", "normal");
            doc.setFontSize(10);
            doc.text(String(value || ""), col2X + 37, ry + 5, { maxWidth: colW - 39 });
            ry += h;
            doc.line(col2X, ry, col1X + contentWidth, ry);
        };

        drawRightRow("INVOICE NO", data.invoiceNo || "");
        drawRightRow("INVOICE DATE", formatDate(data.date) === "-" ? "" : formatDate(data.date));
        drawRightRow("CONTRACT NO", toUpper(data.contractNo || ""));
        drawRightRow("COUNTRY OF ORIGIN", toUpper(data.countryOfOrigin || ""));
        drawRightRow("PORT OF LOADING", toUpper(data.portOfLoading || ""));
        drawRightRow("PLACE OF DELIVERY", toUpper(data.placeOfDelivery || ""));
        drawRightRow("MODE OF TRANSPORT", toUpper(data.modeOfTransport || ""));
        drawRightRow("PAYMENT TERMS", toUpper(data.paymentTerms || ""));

        // Bank Details
        doc.setFont("helvetica", "bold");
        let bankLabelFontSize = 10;
        doc.setFontSize(bankLabelFontSize);
        while (doc.getTextWidth("BANK DETAILS") > 31 && bankLabelFontSize > 5) {
            bankLabelFontSize -= 0.5;
            doc.setFontSize(bankLabelFontSize);
        }
        doc.text("BANK DETAILS", col2X + 2, ry + 5);
        doc.line(col2X + 35, ry, col2X + 35, ry + 64);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(10);
        
        let bankText = "";
        if (data.bankDetailsOverride) {
            bankText = data.bankDetailsOverride;
        } else if (data.companyBank) {
            const b = data.companyBank;
            bankText = `${b.bankName || ''}\n${b.accTitle || b.bankTitle || ''}\nACC NO: ${b.accNumber || ''}\nIBAN NO: ${b.iban || ''}\nSWIFT: ${b.swift || b.swiftCode || ''}`;
        } else {
            bankText = "";
        }
        doc.text(bankText, col2X + 37, ry + 5, { maxWidth: colW - 39 });
        ry += 64; // Remainder of the 120 height

        y += 120; // Move y past the header block

        // --- ITEMS TABLE ---
        const uSym = data.baseUnitSymbol || "KGS";
        const tableHeaders = [["SR.NO", "CONTAINER No.\nSEAL No.", "DESCRIPTION", `PRICE\n(PER ${uSym})`, `NET WEIGHT\n(${uSym})`, `AMOUNT IN ${data.currencySymbol || 'AED'} (C&F)`]];
        const tableBody = data.items.map((item, i) => {
            const containersText = (data.containers && data.containers.length > 0)
                ? data.containers.map(c => `${c.containerNo || ''}\n${c.sealNo || ''}`).join('\n')
                : `${data.containerNo || ''}\n${data.sealNo || ''}`;

            return [
                i + 1,
                containersText,
                `${item.productName || ''} ${item.description ? '(' + item.description + ')' : ''}\n${data.hsCode || ''}`,
                `${data.currencySymbol || 'AED'} ${Number(item.rate).toFixed(3)}`,
                Number(item.quantity).toFixed(2),
                `${data.currencySymbol || 'AED'} ${Number(item.total).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
            ];
        });

        const totalQty = data.items.reduce((s, i) => s + Number(i.quantity || 0), 0);
        const grandTotal = Number(data.grandTotalForeign || 0);

        tableBody.push(["", "", "GROSS WEIGHT: " + totalQty.toFixed(2), "", totalQty.toFixed(2), `${data.currencySymbol || 'AED'} ${grandTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}`]);

        autoTable(doc, {
            startY: y,
            head: tableHeaders,
            body: tableBody,
            theme: 'grid',
            tableWidth: contentWidth,
            margin: { left: margin },
            styles: { fontSize: 8, cellPadding: 3, lineColor: 0, lineWidth: 0.3, valign: 'middle', font: "helvetica", textColor: 0 },
            headStyles: { fillColor: [255, 255, 255], fontStyle: 'bold', halign: 'center', lineWidth: 0.3, lineColor: 0 },
            columnStyles: { 0: { cellWidth: 12, halign: 'center' }, 1: { cellWidth: 35, halign: 'center' }, 2: { cellWidth: 60 }, 3: { cellWidth: 25, halign: 'center' }, 4: { cellWidth: 25, halign: 'center' }, 5: { cellWidth: 33, halign: 'right' } },
            didParseCell: (data) => {
                if (data.row.index === tableBody.length - 1) {
                    data.cell.styles.fontStyle = 'bold';
                    data.cell.styles.halign = 'right';
                    if (data.column.index === 4) data.cell.styles.halign = 'center';
                }
            }
        });

        let finalY = doc.lastAutoTable.finalY;

        doc.setLineWidth(0.3);
        doc.rect(margin, finalY, contentWidth, 8);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8);
        doc.text(`TOTAL AMOUNT IN WORDS: ${convertNumberToWords(grandTotal).toUpperCase()} ONLY`, margin + 2, finalY + 5);
        finalY += 8;

        doc.rect(margin, finalY, contentWidth, 10);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        const forName = seller.name ? seller.name.toUpperCase() : "AL SAHAM AL AHMAR METALS SCRAP TR";
        doc.text(`FOR ${forName}`, margin + 2, finalY + 6.5);
        finalY += 10;

        if (finalY > 260) {
            doc.addPage();
            finalY = 20;
        }

        if (printOptions.stampImage) {
            try {
                const img = await loadImage(printOptions.stampImage);
                const scale = Number(printOptions.stampScale) || 1.0;
                doc.addImage(img, 'PNG', pageWidth - margin - 50, finalY + 5, 25 * scale, 20 * scale);
            } catch (e) { }
        }
        if (printOptions.signatureImage) {
            try {
                const img = await loadImage(printOptions.signatureImage);
                doc.addImage(img, 'PNG', pageWidth - margin - 40, finalY + 5, 30, 15);
            } catch (e) { }
        }

        if (action === 'preview') {
            window.open(doc.output('bloburl'), '_blank');
        } else if (action === 'return') {
            return doc;
        } else {
            doc.save(`Export_Invoice_${data.invoiceNo || 'Draft'}.pdf`);
        }

    } catch (err) {
        console.error("Export Invoice PDF Error:", err);
        alert("Error: " + err.message);
    }
};
