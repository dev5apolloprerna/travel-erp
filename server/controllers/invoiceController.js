import Order from '../models/Order.js';
import Customer from '../models/Customer.js';
import Company from '../models/Company.js';
import Settings from '../models/Settings.js';
import Service from '../models/Service.js';
import CreditNote from '../models/CreditNote.js';
import { ensureCreditNoteForOrder } from '../services/creditNoteService.js';
import { buildInvoicePdf, invoiceToBuffer } from '../utils/invoicePdf.js';
import { sendMail } from '../utils/mailer.js';
import { ownsOrg, scopeToOrg } from '../middleware/auth.js';
import { push360Calc } from '../utils/push360.js';
import { resolveOrgId } from '../utils/orgContext.js';
import { computeService, applyFooter } from '../invoiceCalc.js';
import { SERVICE_CHARGES } from '../invoiceCalc.js';
import { logActivity } from '../utils/activityLog.js';

// Extract the common footer fields from a calculator result onto the order.
const footerFields = (t) => ({
  discountAmount: t.discountAmount,
  tdsAmount: t.tdsAmount,
  tcsAmount: t.tcsAmount,
  govtTaxAmount: t.govtTaxAmount,
  serviceChargeAmount: t.serviceChargeAmount,   // req #7
  invoiceGstPercent: t.gstPercent || 0,         // BNL GST (exclusive) — stored separately
  invoiceGstAmount: t.gstAmount || 0,
  netInvoiceAmount: t.netInvoiceAmount,
});

// req #7: which party type this order bills (keeps the hierarchy distinction explicit).
const billedToTypeFor = (order) => {
  if (order.companyId) return 'B2B_COMPANY';
  if (order.module === 'FIT' || order.societyPassenger?.passengerId) return 'SOCIETY';
  return 'RETAIL_CUSTOMER';
};

// Load order + the party it's billed to (retail customer or B2B company)
const loadInvoiceData = async (orderId) => {
  const order = await Order.findById(orderId);
  if (!order) return null;

  let party = null;
  if (order.customerId) party = await Customer.findById(order.customerId);
  else if (order.companyId) party = await Company.findById(order.companyId);

  const settings = await Settings.getSettings();
  return { order, party, settings };
};

// Who the invoice is BILLED TO. Defaults to the order's own customer/company party,
// but when a B2B company was selected as the recipient, use its stored snapshot so the
// PDF/email bill the company (historical accuracy) without touching order ownership.
const resolveBillParty = (order, rawParty) =>
  (order?.invoiceBillTo && order.invoiceBillTo.type === 'COMPANY') ? order.invoiceBillTo : rawParty;

/**
 * Resolve the invoice prefix for an order from its service.
 * Orders carry one service, so the prefix is that service's `invoicePrefix`
 * (set by the admin in Service Master). Falls back sensibly for older data.
 */
const prefixForOrder = async (order) => {
  // A package invoice carries several services, so it gets its own PKG-###### sequence.
  if (order.isPackage) return 'PKG';
  const line = (order.services || [])[0];
  if (line?.serviceRef) {
    const master = await Service.findById(line.serviceRef).select('invoicePrefix name').lean();
    if (master?.invoicePrefix) return master.invoicePrefix;
    // No prefix configured yet -> derive one from the service name (FLIGHT -> FLI)
    if (master?.name) return master.name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3);
  }
  if (line?.serviceType) return line.serviceType.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3);
  // Last resort: the old domestic / international scheme
  return order.invoiceType === 'INTERNATIONAL' ? 'INT' : 'DOM';
};

/**
 * Assign an invoice number on first generation (e.g. FLT-000001) and ALWAYS persist the order.
 * Root-cause fix (req #3): previously this returned early when an invoice number already existed,
 * so on a regenerate — or after a preview/download that had already assigned the number — the newly
 * computed charge heads and totals were never saved, leaving the stored amount (and the PDF) at 0.
 * Now the number is only generated when missing, but the order is saved every time.
 */
const ensureInvoiceNo = async (order) => {
  if (!order.invoiceNo) {
    order.invoiceNo = await Order.nextInvoiceNo(await prefixForOrder(order));
  }
  if (!order.invoiceDate) order.invoiceDate = new Date();
  await order.save();
  return order;
};

// GET /api/invoices/:orderId/pdf  -> streams the PDF
export const downloadInvoice = async (req, res) => {
  const data = await loadInvoiceData(req.params.orderId);
  if (!data || !ownsOrg(data.order, req)) return res.status(404).json({ message: 'Order not found' });

  await ensureInvoiceNo(data.order);

  data.party = resolveBillParty(data.order, data.party);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${data.order.invoiceNo}.pdf"`);
  buildInvoicePdf(data, res);
};

// GET /api/invoices/:orderId/preview -> inline PDF (opens in browser tab)
export const previewInvoice = async (req, res) => {
  const data = await loadInvoiceData(req.params.orderId);
  if (!data || !ownsOrg(data.order, req)) return res.status(404).json({ message: 'Order not found' });

  await ensureInvoiceNo(data.order);
  data.party = resolveBillParty(data.order, data.party);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${data.order.invoiceNo}.pdf"`);
  buildInvoicePdf(data, res);
};

// POST /api/invoices/:orderId/email  { to? }
export const emailInvoice = async (req, res) => {
  const data = await loadInvoiceData(req.params.orderId);
  if (!data || !ownsOrg(data.order, req)) return res.status(404).json({ message: 'Order not found' });

  const { order, settings } = data;
  await ensureInvoiceNo(order);

  const party = resolveBillParty(order, data.party);
  data.party = party;                                   // bill the chosen recipient in the PDF

  const to = req.body.to || party?.email;
  if (!to) return res.status(400).json({ message: 'No recipient email found for this order' });

  const pdf = await invoiceToBuffer(data);

  const result = await sendMail({
    to,
    subject: `Invoice ${order.invoiceNo} — ${settings.companyName}`,
    html: `
      <div style="font-family:Arial,sans-serif;font-size:14px;color:#15223b">
        <p>Dear ${party?.name || 'Customer'},</p>
        <p>Please find attached invoice <b>${order.invoiceNo}</b>
           dated ${new Date(order.invoiceDate).toLocaleDateString('en-IN')}
           for a total of <b>Rs. ${(order.totalAmount || 0).toLocaleString('en-IN')}</b>.</p>
        <p>Thank you for your business.</p>
        <p>Regards,<br/>${settings.companyName}</p>
      </div>`,
    attachments: [{ filename: `${order.invoiceNo}.pdf`, content: pdf }],
  });

  if (!result.sent) return res.status(400).json({ message: result.error || 'Failed to send invoice email' });
  res.json({ message: `Invoice emailed to ${to}`, invoiceNo: order.invoiceNo });
};

// Compute gross + net from the manually-entered charge heads.
// Net = Gross - Discount - TDS - TCS + Govt Tax   (sign convention confirmed with client)
export const computeInvoiceTotals = (charges = {}, footer = {}) => {
  const num = (v) => Math.round((Number(v) || 0) * 100) / 100;
  const c = {
    basic: num(charges.basic), yqTax: num(charges.yqTax), yrTax: num(charges.yrTax),
    k3Tax: num(charges.k3Tax), ocTax: num(charges.ocTax), otherTax: num(charges.otherTax),
    processingCharges: num(charges.processingCharges), otherCharges: num(charges.otherCharges),
    markup: num(charges.markup),
  };
  const grossTotal = num(
    c.basic + c.yqTax + c.yrTax + c.k3Tax + c.ocTax + c.otherTax +
    c.processingCharges + c.otherCharges + c.markup
  );
  const discountAmount = num(footer.discountAmount);
  const tdsAmount = num(footer.tdsAmount);
  const govtTaxAmount = num(footer.govtTaxAmount);
  const tcsAmount = num(footer.tcsAmount);
  const serviceChargeAmount = num(footer.serviceChargeAmount);   // req #7
  const netInvoiceAmount = num(grossTotal - discountAmount - tdsAmount - tcsAmount + govtTaxAmount + serviceChargeAmount);
  return { charges: c, grossTotal, discountAmount, tdsAmount, govtTaxAmount, tcsAmount, serviceChargeAmount, netInvoiceAmount };
};

// GET /api/invoices/:orderId  -> order + party (works for retail/b2b/society)
// Stage 2 (BNL → 360): save the 360 bifurcation against an already-generated BNL invoice.
// Computes the split on the backend (decimal-safe) and stores BNL + 360 data SEPARATELY on
// the order. Idempotent — re-submitting just updates the 360 figures (no duplicate invoice).
export const savePush360 = async (req, res) => {
  const order = await Order.findById(req.params.orderId);
  if (!order || !ownsOrg(order, req)) return res.status(404).json({ message: 'Order not found' });
  if (!order.invoiceGenerated) return res.status(400).json({ message: 'Generate the original BNL invoice first.' });

  const basicPurchase = Number(req.body.basicPurchase) || 0;
  const bnlMarkup = Number(req.body.bnlMarkup) || 0;
  const serviceCharge = Number(req.body.serviceCharge) || 0;
  const grRaw = Number(req.body.gstRate);
  const gstRate = isNaN(grRaw) ? 18 : grRaw;

  // Reject negative/invalid inputs (no negative amounts allowed).
  if (basicPurchase < 0 || bnlMarkup < 0 || serviceCharge < 0 || gstRate < 0) {
    return res.status(400).json({ message: 'Push to 360 amounts cannot be negative.' });
  }
  const calc = push360Calc({ basicPurchase, bnlMarkup, serviceCharge, gstRate });

  // BNL original totals are preserved separately (order.netInvoiceAmount etc. are untouched).
  order.push360 = { ...calc, bnlNetAmount: order.netInvoiceAmount, generatedAt: new Date() };
  await order.save();
  res.json({ ok: true, push360: order.push360, invoiceNo: order.invoiceNo });
};

export const getForInvoice = async (req, res) => {
  const data = await loadInvoiceData(req.params.orderId);
  if (!data || !ownsOrg(data.order, req)) return res.status(404).json({ message: 'Order not found' });
  // Tell the screen which service calculator + charge heads to render.
  const serviceType = (data.order.services?.[0]?.serviceType || 'FLIGHT').toUpperCase();
  const def = SERVICE_CHARGES[serviceType] || SERVICE_CHARGES.GENERAL;
  // req #3: for a package order, the screen enters one amount per included service instead of the
  // service-charge grid. Expose the included services so the client can render that breakdown.
  const packageServices = (data.order.services || []).map((s, i) => ({
    index: i,
    serviceType: s.serviceType,
    label: [s.serviceType, s.airline || s.hotelName || s.train || s.bus || s.visaCountry || s.eventTitle || '']
      .filter(Boolean).join(' — '),
  }));

  res.json({
    order: data.order,
    party: data.party,
    isPackage: !!data.order.isPackage,
    packageServices,
    calc: {
      serviceType,
      isHotel: serviceType === 'HOTEL',
      charges: def.charges || [],
      markups: def.markups || [],
      labels: def.labels || {},
    },
  });
};

// POST /api/invoices/:orderId/generate
// Body: { charges:{...}, discountAmount, tdsAmount, govtTaxAmount, tcsAmount, invoiceDate, invoiceNotes }
// Saves the charge heads, computes totals, assigns the service-prefixed number.
export const generateInvoiceNo = async (req, res) => {
  const order = await Order.findById(req.params.orderId);
  if (!order || !ownsOrg(order, req)) return res.status(404).json({ message: 'Order not found' });

  // req #1: an order on hold cannot be invoiced until released.
  if (order.onHold)
    return res.status(400).json({ message: 'This order is on hold. Release it before generating an invoice.' });
  // req #2/#8: a cancelled order (or one whose invoice was cancelled) cannot be (re)invoiced.
  if (order.cancelled)
    return res.status(400).json({ message: 'This order has been cancelled and cannot be invoiced.' });
  if (order.invoiceCancelled)
    return res.status(400).json({ message: 'This invoice was cancelled (a credit note was raised) and cannot be regenerated.' });
  // v68: a source order that has been clubbed is billed through its consolidated (club) order.
  if (order.clubbed)
    return res.status(400).json({ message: 'This order was clubbed into a combined invoice. Generate the invoice on the clubbed (consolidated) order instead.' });

  // ---- Invoice Bill-To recipient (Customer or a selected B2B Company) ----
  // Only the invoice recipient changes; the order's own customerId/companyId are untouched.
  // Applies to both package and normal invoices (both save via ensureInvoiceNo below).
  const billTo = req.body.billTo;
  if (billTo && billTo.type === 'COMPANY' && billTo.companyId) {
    const company = await Company.findById(billTo.companyId);
    if (!company || !ownsOrg(company, req)) {
      return res.status(400).json({ message: 'Invalid or unauthorized company selected for Bill To' });
    }
    if (company.isActive === false) {
      return res.status(400).json({ message: 'Selected Bill To company is inactive.' });
    }
    order.invoiceBillTo = {                        // snapshot for historical accuracy
      type: 'COMPANY', companyId: company._id,
      name: company.name, gst: company.gst || '',
      contactPerson: company.contactPerson || '', contactNumber: company.contactNumber || '',
      email: company.email || '', billingAddress: company.billingAddress || '',
      city: company.city || '', state: company.state || '', stateCode: company.stateCode || '',
    };
  } else if (billTo && billTo.type === 'CUSTOMER') {
    order.invoiceBillTo = null;                    // explicitly bill the order's own customer
  }
  // (billTo omitted → leave any existing selection unchanged, preserving invoice history)


  // req #3: a PACKAGE order is billed as one amount per included service. The gross is the sum of
  // those per-service amounts (recomputed on the backend — client totals are never trusted); the
  // usual footer (Discount/TDS/TCS/Govt Tax/Service Charge) then applies.
  if (order.isPackage) {
    const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
    const submitted = Array.isArray(req.body.packageLines) ? req.body.packageLines : [];
    // Pair each stored service line with the submitted amount by index; ignore anything else.
    const lines = (order.services || []).map((s, i) => ({
      serviceType: s.serviceType,
      description: [s.serviceType, s.airline || s.hotelName || s.train || s.visaCountry || s.eventTitle || ''].filter(Boolean).join(' — '),
      amount: round2(submitted[i]?.amount),
    }));
    if (lines.some((l) => l.amount < 0))
      return res.status(400).json({ message: 'Package service amounts cannot be negative.' });
    const grossTotal = round2(lines.reduce((sum, l) => sum + l.amount, 0));
    const t = applyFooter(grossTotal, req.body, 0);   // package has no separable BNL markup → no BNL GST
    order.invoicePackageLines = lines;
    order.invoiceCharges = {};
    order.grossTotal = grossTotal;
    order.chargesTotal = grossTotal;
    order.markupTotal = 0;
    Object.assign(order, footerFields(t));
    order.serviceCalcType = 'PACKAGE';
    order.totalAmount = order.netInvoiceAmount;
    order.invoiceGenerated = true;
    order.billedToType = billedToTypeFor(order);
    if (req.body.invoiceNotes !== undefined) order.invoiceNotes = req.body.invoiceNotes;
    if (req.body.invoiceDate) order.invoiceDate = new Date(req.body.invoiceDate);
    await ensureInvoiceNo(order);
    await logActivity(req, { action: 'INVOICE_GENERATE', module: 'Invoice', recordId: order._id, recordLabel: order.invoiceNo, message: `Package invoice generated (net ${order.netInvoiceAmount})` });
    return res.json({
      invoiceNo: order.invoiceNo, invoiceDate: order.invoiceDate,
      grossTotal: order.grossTotal, netInvoiceAmount: order.netInvoiceAmount,
    });
  }

  // Service-wise calculation. The service type comes from the order (not the client),
  // so each service always uses its own formula. Backend recalculates before saving.
  const serviceType = (order.services?.[0]?.serviceType || 'FLIGHT').toUpperCase();

  if (serviceType === 'HOTEL') {
    // Hotel: rooms may be sent from the invoice screen, else fall back to booked rooms.
    const rooms = Array.isArray(req.body.rooms) && req.body.rooms.length
      ? req.body.rooms
      : (order.services?.[0]?.rooms || []);
    const t = computeService('HOTEL', { rooms, ...req.body });
    order.invoiceRooms = t.perRoom.map((r, i) => ({ ...rooms[i], ...r }));
    order.invoiceCharges = {};
    order.grossTotal = t.grossTotal;
    order.hotelTotalRoomAmount = t.totalRoomAmount;
    order.hotelTotalTax = t.totalHotelTax;
    Object.assign(order, footerFields(t));
  } else {
    const t = computeService(serviceType, { charges: req.body.charges || {}, ...req.body });
    order.invoiceCharges = req.body.charges || {};
    order.grossTotal = t.grossTotal;
    order.chargesTotal = t.chargesTotal;
    order.markupTotal = t.markupTotal;
    Object.assign(order, footerFields(t));
  }

  // req #6: store Push-to-360 bifurcation inputs (display-only; no effect on charge/tax math).
  if (req.body.push360 && typeof req.body.push360 === 'object') {
    const bp = Number(req.body.push360.basicPurchase) || 0;
    const gr = Number(req.body.push360.gstRate);
    order.push360 = { basicPurchase: bp, gstRate: isNaN(gr) ? 18 : gr };
  }

  order.serviceCalcType = serviceType;
  order.totalAmount = order.netInvoiceAmount;   // keep legacy total in sync for lists/portal
  order.invoiceGenerated = true;
  order.billedToType = billedToTypeFor(order);  // req #7: record the billed-party type
  // Direction is determined server-side, never from the client (req #4/#5). A customer Order
  // invoice is a SALES invoice (Company Owner / 360 selling to a customer); the 360 ← Main Company
  // PURCHASE invoice is the separate, Super-Admin-only SupplierInvoice module.
  order.invoiceDirection = 'SALES';
  if (req.body.invoiceNotes !== undefined) order.invoiceNotes = req.body.invoiceNotes;
  if (req.body.invoiceDate) order.invoiceDate = new Date(req.body.invoiceDate);

  await ensureInvoiceNo(order);                 // assigns number + saves

  await logActivity(req, { action: 'INVOICE_GENERATE', module: 'Invoice', recordId: order._id, recordLabel: order.invoiceNo, message: `Invoice generated (net ${order.netInvoiceAmount})` });

  res.json({
    invoiceNo: order.invoiceNo,
    invoiceDate: order.invoiceDate,
    grossTotal: order.grossTotal,
    netInvoiceAmount: order.netInvoiceAmount,
  });
};

// POST /api/invoices/:orderId/cancel   { reason? }
// req #8: SUPER_ADMIN-only. Cancels a generated invoice and raises a linked Credit Note.
// The order/invoice record is never deleted — it stays for reporting/audit. The route is
// guarded by allow(SUPER_ADMIN); this re-checks state and ownership.
export const cancelInvoice = async (req, res) => {
  const order = await Order.findById(req.params.orderId);
  if (!order || !ownsOrg(order, req)) return res.status(404).json({ message: 'Order not found' });
  if (!order.invoiceGenerated)
    return res.status(400).json({ message: 'This order has no generated invoice to cancel.' });
  // v65: a clubbed (superseded) source invoice can't be cancelled on its own — act on its
  // consolidated invoice instead.
  if (order.clubbed)
    return res.status(400).json({ message: 'This invoice was clubbed into a consolidated invoice and cannot be cancelled directly.' });
  // Idempotency: if already cancelled, return the existing credit note instead of raising a new one
  // (prevents duplicate credit notes when the action is triggered more than once).
  if (order.invoiceCancelled) {
    const existing = order.creditNoteId ? await CreditNote.findById(order.creditNoteId) : null;
    return res.status(200).json({
      message: `Invoice ${order.invoiceNo} is already cancelled.`,
      creditNote: existing, invoiceNo: order.invoiceNo, alreadyCancelled: true,
    });
  }

  const reason = (req.body?.reason || '').toString().trim();
  try {
    // Reuse the shared credit-note service (req #4/#5). It raises/links the credit note; the order
    // is only saved (marked invoice-cancelled) after the note is persisted, so a failure cannot
    // leave a cancelled invoice without its credit note. The unique index on CreditNote.orderId is
    // the final guard against duplicates under concurrent submits.
    const { status, creditNote } = await ensureCreditNoteForOrder(order, { user: req.user, reason });
    await order.save();

    if (status === 'created') {
      await logActivity(req, { action: 'INVOICE_CANCEL', module: 'Invoice', recordId: order._id, recordLabel: order.invoiceNo, message: `Invoice cancelled; credit note ${creditNote.creditNoteNo} raised`, meta: { creditNoteNo: creditNote.creditNoteNo, reason } });
    }

    return res.json({
      message: status === 'created'
        ? `Invoice ${order.invoiceNo} cancelled. Credit note ${creditNote.creditNoteNo} raised.`
        : `Invoice ${order.invoiceNo} cancelled.`,
      creditNote: creditNote || null,
      invoiceNo: order.invoiceNo,
    });
  } catch (err) {
    // Any failure: do NOT mark the invoice cancelled; report the error (no false success).
    return res.status(500).json({ message: 'Could not generate the credit note; the invoice was not cancelled. Please retry.' });
  }
};

// GET /api/invoices/credit-notes  -> list credit notes (org-scoped), newest first.
// Each row carries the originating order (with the customer/company it bills) so the listing can
// show Credit Note no, original invoice no, customer/company, amount and date.
export const listCreditNotes = async (req, res) => {
  const filter = {};
  // Org-scope for non-super-admins (legacy/unset orgs left unrestricted, matching scopeToOrg).
  if (req.user?.role !== 'SUPER_ADMIN' && req.user?.organizationId) filter.organizationId = req.user.organizationId;
  const rows = await CreditNote.find(filter)
    .populate({
      path: 'orderId',
      select: 'orderNo module customerId companyId',
      populate: [
        { path: 'customerId', select: 'name' },
        { path: 'companyId', select: 'name' },
      ],
    })
    .sort({ createdAt: -1 });
  // Flatten a convenient party name without changing the stored structure.
  const out = rows.map((r) => {
    const o = r.orderId;
    const party = o?.customerId?.name || o?.companyId?.name || '—';
    return { ...r.toObject(), party };
  });
  res.json(out);
};

// GET /api/invoices/credit-notes/:id/pdf  -> the Credit Note document (reuses the invoice template).
export const downloadCreditNote = async (req, res) => {
  const cn = await CreditNote.findById(req.params.id);
  if (!cn) return res.status(404).json({ message: 'Credit note not found' });
  if (req.user?.role !== 'SUPER_ADMIN' && req.user?.organizationId &&
      cn.organizationId && String(cn.organizationId) !== String(req.user.organizationId)) {
    return res.status(404).json({ message: 'Credit note not found' });
  }
  const data = await loadInvoiceData(cn.orderId);
  if (!data) return res.status(404).json({ message: 'Credit note not found' });

  // Render the cancelled invoice's figures as a CREDIT NOTE, numbered with the CN number. The
  // amounts/taxes are the original invoice's (the credited amount); a note references the invoice.
  const order = (data.order.toObject ? data.order.toObject() : { ...data.order });
  order.invoiceNo = cn.creditNoteNo;
  order.invoiceCancelled = false;   // the credit note itself is not "cancelled"
  order.invoiceNotes = `Credit note against Invoice ${cn.invoiceNo || '—'}` + (cn.reason ? ` · ${cn.reason}` : '');

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${cn.creditNoteNo}.pdf"`);
  buildInvoicePdf({ order, settings: data.settings, party: data.party, docTitle: 'CREDIT NOTE' }, res);
};

// =============================================================================
//  MULTI-INVOICE CLUBBING (v65)
// -----------------------------------------------------------------------------
//  Consolidate several eligible invoices into ONE new invoice. Business rules
//  (confirmed with the client):
//   - Model: SUPERSEDE & LOCK. Sources are kept for audit, flagged `clubbed`,
//     locked, and removed from outstanding; the consolidated invoice carries the
//     combined receivable and links back to its sources (full traceability).
//   - Eligibility: same party (customer or company); invoice generated; NOT
//     cancelled / invoice-cancelled; NO credit note; NOT already clubbed and NOT
//     itself a consolidated invoice; NOT already fully PAID (UNPAID/PARTIAL only).
//     Partial payments carry over to the consolidated invoice's paid amount.
//   - No revenue/GST/payment double counting: reports exclude clubbed sources and
//     count only the consolidated invoice (whose figures are the sum of sources).
// =============================================================================

const partyKeyOf = (o) => (o.customerId ? `C:${o.customerId}` : (o.companyId ? `B:${o.companyId}` : 'NONE'));

/**
 * Why (if at all) an ORDER is ineligible for Club Invoice. Returns a string or null.
 * v68 rule: a club invoice combines created-but-NOT-yet-invoiced, UNPAID orders of the
 * same customer/company. Orders that already have an invoice are never eligible.
 */
const clubbingIssue = (o) => {
  if (o.invoiceGenerated) return 'already has an invoice';
  if (o.cancelled) return 'is cancelled';
  if (o.onHold) return 'is on hold';
  if (o.clubbed) return 'is already clubbed';
  if (o.isClubbedInvoice) return 'is a consolidated (club) order';
  // Unpaid only — a partially/fully paid order is excluded (partial is NOT treated as unpaid).
  if ((o.paidAmount || 0) > 0 || (o.status && o.status !== 'UNPAID')) return 'is not unpaid';
  return null;
};

/**
 * GET /api/invoices  — list created-but-uninvoiced, unpaid ORDERS for the Club Invoice UI.
 * Query: customerId?, companyId?, clubbableOnly=1 (exclude ineligible).
 */
export const listInvoices = async (req, res) => {
  const filter = scopeToOrg({
    invoiceGenerated: { $ne: true },      // no invoice generated yet
    cancelled: { $ne: true },
    isClubbedInvoice: { $ne: true },      // hide consolidated draft orders themselves
  }, req);
  if (req.query.customerId) filter.customerId = req.query.customerId;
  if (req.query.companyId) filter.companyId = req.query.companyId;
  const rows = await Order.find(filter)
    .populate('customerId', 'name')
    .populate('companyId', 'name')
    .sort({ createdAt: -1 })
    .lean();
  const out = rows
    .map((o) => {
      const issue = clubbingIssue(o);
      const svc = (o.services || []).map((s) => s.serviceType).filter(Boolean);
      return {
        _id: o._id,
        orderNo: o.orderNo || '',
        date: o.createdAt,
        module: o.module,
        party: o.customerId?.name || o.companyId?.name || '—',
        partyKey: partyKeyOf(o),
        services: svc.join(', ') || '—',
        serviceCount: svc.length,
        status: o.status || 'UNPAID',
        clubbed: !!o.clubbed,
        clubbedIntoId: o.clubbedIntoId || null,
        clubbable: !issue,
        reason: issue,
      };
    })
    .filter((r) => (req.query.clubbableOnly ? r.clubbable : true));
  res.json(out);
};

/**
 * POST /api/invoices/club  { orderIds: [...] }  — club multiple uninvoiced, unpaid orders
 * of the SAME customer/company into ONE consolidated PACKAGE order. That order is then
 * invoiced once through the normal invoice-generation screen (amounts entered there, reusing
 * the existing package pricing/tax/discount calculation) — so no accounting logic is duplicated
 * and single-invoice generation is untouched. Super-Admin only (see route).
 *
 * Integrity: the source orders are locked (`clubbed` + `clubbedIntoId`) so they can't be
 * invoiced or clubbed again; the lock is re-checked atomically (updateMany with the eligibility
 * filter) to reject simultaneous/duplicate requests, with a compensating rollback on failure.
 */
export const clubInvoices = async (req, res) => {
  const ids = Array.isArray(req.body?.orderIds) ? [...new Set(req.body.orderIds.map(String))] : [];
  if (ids.length < 2) return res.status(400).json({ message: 'Select at least two orders to club.' });

  // Load all sources (org-scoped) and validate as a set.
  const sources = await Order.find(scopeToOrg({ _id: { $in: ids } }, req));
  if (sources.length !== ids.length) return res.status(400).json({ message: 'One or more selected orders could not be found.' });

  for (const o of sources) {
    const issue = clubbingIssue(o);
    if (issue) return res.status(400).json({ message: `Order ${o.orderNo} ${issue} and cannot be clubbed.` });
  }
  // All must share the same party (no mixing customers, and no mixing Retail with B2B) and module.
  const partyKey = partyKeyOf(sources[0]);
  if (partyKey === 'NONE') return res.status(400).json({ message: 'Selected orders have no customer/company to club under.' });
  if (!sources.every((o) => partyKeyOf(o) === partyKey)) {
    return res.status(400).json({ message: 'All selected orders must belong to the same customer or B2B company.' });
  }
  const module = sources[0].module;
  if (!sources.every((o) => o.module === module)) {
    return res.status(400).json({ message: 'All selected orders must be of the same booking type.' });
  }

  // Build a consolidated PACKAGE order holding every source service line (no amounts yet —
  // those are entered when its invoice is generated, exactly like any other package order).
  const base = sources[0];
  const consolidated = {
    module,
    customerId: base.customerId || undefined,
    companyId: base.companyId || undefined,
    requestedByMemberId: base.requestedByMemberId || undefined,
    isPackage: true,
    isClubbedInvoice: true,
    clubbedFromIds: sources.map((o) => o._id),
    clubbedFromNos: sources.map((o) => o.orderNo).filter(Boolean),
    invoiceType: base.invoiceType,
    createdBy: req.user._id,
    organizationId: base.organizationId || await resolveOrgId(req),
    services: [],
    invoiceNotes: `Club invoice of orders: ${sources.map((o) => o.orderNo).filter(Boolean).join(', ')}`,
  };
  for (const o of sources) {
    for (const s of (o.services || [])) {
      const line = (s.toObject ? s.toObject() : { ...s });
      delete line._id;
      line._sourceOrderNo = o.orderNo;       // traceability back to the source order
      consolidated.services.push(line);
    }
  }

  // Persist: create the consolidated order, then lock the sources. The updateMany filter
  // re-asserts eligibility (still uninvoiced + unclubbed) so concurrent/duplicate submits fail.
  let created;
  try {
    created = await Order.create(consolidated);
    const stamp = { clubbed: true, clubbedAt: new Date(), clubbedIntoId: created._id };
    const upd = await Order.updateMany(
      scopeToOrg({ _id: { $in: sources.map((o) => o._id) }, invoiceGenerated: { $ne: true }, clubbed: { $ne: true } }, req),
      { $set: stamp },
    );
    if (upd.modifiedCount !== sources.length) throw new Error('source-lock-mismatch');
  } catch (err) {
    if (created?._id) await Order.deleteOne({ _id: created._id }).catch(() => {});
    await Order.updateMany({ clubbedIntoId: created?._id }, { $set: { clubbed: false, clubbedAt: null, clubbedIntoId: null } }).catch(() => {});
    return res.status(409).json({ message: 'Could not club the selected orders — one may have just been invoiced or clubbed. No changes were applied; please refresh and retry.' });
  }

  await logActivity(req, {
    action: 'CLUB_ORDERS', module: 'Order', recordId: created._id, recordLabel: created.orderNo,
    message: `Clubbed ${sources.length} orders into ${created.orderNo} for a single invoice`,
    meta: { sources: consolidated.clubbedFromNos },
  });
  res.status(201).json({
    message: `Clubbed ${sources.length} orders. Enter the amounts to generate the combined invoice.`,
    order: { _id: created._id, orderNo: created.orderNo, isPackage: true },
  });
};
