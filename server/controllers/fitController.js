import { Cluster, Division, Grade, Department, Doctor, FitEmployee } from '../models/FitMasters.js';
import Order from '../models/Order.js';
import { publicUrl, removeFile } from '../utils/upload.js';
import Service from '../models/Service.js';
import Settings from '../models/Settings.js';
import { applyGstToServices, isInterState } from '../utils/gst.js';
import { logActivity } from '../utils/activityLog.js';
import { ensureCreditNoteForOrder } from '../services/creditNoteService.js';
import { orderVisibility, orderListFilters, canSeeOrder } from '../utils/orderAccess.js';

// Generic CRUD factory for simple masters (now with activity logging, req #1).
const crud = (Model, populate, moduleName = 'Master') => ({
  list: async (req, res) => {
    let q = Model.find().sort('-createdAt');
    if (populate) q = q.populate(populate);
    res.json(await q);
  },
  create: async (req, res) => {
    const doc = await Model.create(req.body);
    await logActivity(req, { action: 'CREATE', module: moduleName, recordId: doc._id, recordLabel: doc.name || String(doc._id), message: `${moduleName} created` });
    res.status(201).json(doc);
  },
  update: async (req, res) => {
    const doc = await Model.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!doc) return res.status(404).json({ message: 'Not found' });
    await logActivity(req, { action: 'UPDATE', module: moduleName, recordId: doc._id, recordLabel: doc.name || String(doc._id), message: `${moduleName} updated` });
    res.json(doc);
  },
  remove: async (req, res) => {
    const existing = await Model.findById(req.params.id);
    await Model.findByIdAndDelete(req.params.id);
    if (existing) await logActivity(req, { action: 'DELETE', module: moduleName, recordId: existing._id, recordLabel: existing.name || String(existing._id), message: `${moduleName} deleted` });
    res.json({ message: 'Deleted' });
  },
});

export const clusters = crud(Cluster, null, 'Cluster');
export const divisions = crud(Division, { path: 'clusterId', select: 'name' }, 'Division');
export const grades = crud(Grade, null, 'Grade');
export const departments = crud(Department, null, 'Department');

// ---- DR master ----
export const listDoctors = async (req, res) => {
  const docs = await Doctor.find()
    .populate('clusterId', 'name').populate('divisionId', 'name').populate('gradeId', 'name amount')
    .sort('-createdAt');
  res.json(docs);
};
export const createDoctor = async (req, res) => {
  const doc = await Doctor.create(req.body);
  await logActivity(req, { action: 'CREATE', module: 'Passenger', recordId: doc._id, recordLabel: doc.name, message: 'Passenger (DR) created' });
  res.status(201).json(doc);
};
export const updateDoctor = async (req, res) => {
  const doc = await Doctor.findByIdAndUpdate(req.params.id, req.body, { new: true });
  await logActivity(req, { action: 'UPDATE', module: 'Passenger', recordId: doc?._id, recordLabel: doc?.name, message: 'Passenger (DR) updated' });
  res.json(doc);
};

// ---- FIT employees ----
export const deleteDoctor = async (req, res) => {
  const existing = await Doctor.findById(req.params.id);
  await Doctor.findByIdAndDelete(req.params.id);
  if (existing) await logActivity(req, { action: 'DELETE', module: 'Passenger', recordId: existing._id, recordLabel: existing.name, message: 'Passenger (DR) deleted' });
  res.json({ message: 'Passenger deleted' });
};

export const listFitEmployees = async (req, res) => {
  const docs = await FitEmployee.find()
    .populate('departmentId', 'name')
    .populate('clusterId', 'name')
    .populate('divisionId', 'name')
    .sort('-createdAt');
  res.json(docs);
};
export const createFitEmployee = async (req, res) => {
  const doc = await FitEmployee.create(req.body);
  await logActivity(req, { action: 'CREATE', module: 'SocietyMember', recordId: doc._id, recordLabel: doc.name, message: 'Society member created' });
  res.status(201).json(doc);
};
export const updateFitEmployee = async (req, res) => {
  const doc = await FitEmployee.findByIdAndUpdate(req.params.id, req.body, { new: true });
  await logActivity(req, { action: 'UPDATE', module: 'SocietyMember', recordId: doc?._id, recordLabel: doc?.name, message: 'Society member updated' });
  res.json(doc);
};

// ---- Documents: add / delete only (no edit) ----
const modelForType = (type) => (type === 'doctor' ? Doctor : FitEmployee);

export const deleteFitEmployee = async (req, res) => {
  const existing = await FitEmployee.findById(req.params.id);
  await FitEmployee.findByIdAndDelete(req.params.id);
  if (existing) await logActivity(req, { action: 'DELETE', module: 'SocietyMember', recordId: existing._id, recordLabel: existing.name, message: 'Society member deleted' });
  res.json({ message: 'Member deleted' });
};

export const addDocument = async (req, res) => {
  const Model = modelForType(req.params.type);
  const doc = await Model.findById(req.params.id);
  if (!doc) return res.status(404).json({ message: 'Record not found' });

  // Accepts a real uploaded file (multer). Falls back to a supplied URL if no file.
  const fileUrl = req.file ? publicUrl(req, req.file) : req.body.fileUrl;
  if (!fileUrl) return res.status(400).json({ message: 'File is required' });

  doc.documents.push({
    name: req.body.name || req.file?.originalname || 'Document',
    fileUrl,
  });
  await doc.save();
  res.status(201).json(doc.documents);
};

export const deleteDocument = async (req, res) => {
  const Model = modelForType(req.params.type);
  const doc = await Model.findById(req.params.id);
  if (!doc) return res.status(404).json({ message: 'Record not found' });
  const d = doc.documents.id(req.params.docId);
  if (d) { removeFile(d.fileUrl); d.deleteOne(); }
  await doc.save();
  res.json(doc.documents);
};

// ---- FIT order (mixed DR + member passengers, single total, GST applied) ----
export const createOrder = async (req, res) => {
  const { services, invoiceType: selectedType, placeOfSupply, passenger } = req.body;

  // Society orders capture booking details only — no amount, no tax (added at invoice time).
  let invoiceType = selectedType || 'DOMESTIC';
  const resolved = [];
  for (const line of services || []) {
    if (line.serviceRef && !selectedType) {
      const master = await Service.findById(line.serviceRef);
      if (master && master.type === 'INTERNATIONAL') invoiceType = 'INTERNATIONAL';
    }
    const { amount, gstPercent, taxableAmount, cgst, sgst, igst, totalWithGst, ...clean } = line;
    resolved.push(clean);
  }

  const order = await Order.create({
    module: 'FIT',
    services: resolved,
    invoiceType,
    placeOfSupply: placeOfSupply || '',
    // Society bookings are for a specific passenger + division (field-force detail captured).
    societyPassenger: passenger || undefined,
    createdBy: req.user._id,
  });
  await logActivity(req, { action: 'CREATE', module: 'Order', recordId: order._id, recordLabel: order.orderNo, message: 'Society order created' });
  res.status(201).json(order);
};

// Task 3: Club multiple eligible Society (FIT) orders into ONE combined invoice.
// Only orders of the SAME Society division may be clubbed; each must be uninvoiced,
// not cancelled/on-hold and not already clubbed. Backend-validated; concurrent/duplicate
// submits fail via the re-asserted updateMany filter.
const fitClubIssue = (o) => {
  if (o.invoiceGenerated) return 'already has an invoice';
  if (o.cancelled) return 'is cancelled';
  if (o.onHold) return 'is on hold';
  if (o.clubbed) return 'is already clubbed';
  if (o.isClubbedInvoice) return 'is a consolidated (club) order';
  if ((o.paidAmount || 0) > 0 || (o.status && o.status !== 'UNPAID')) return 'is not unpaid';
  return null;
};

export const clubOrders = async (req, res) => {
  const ids = Array.isArray(req.body?.orderIds) ? [...new Set(req.body.orderIds.map(String))] : [];
  if (ids.length < 2) return res.status(400).json({ message: 'Select at least two Society orders to club.' });

  const sources = await Order.find({ _id: { $in: ids }, module: 'FIT' });
  if (sources.length !== ids.length) return res.status(400).json({ message: 'One or more selected orders could not be found.' });

  // Visibility: the caller must be allowed to see every selected order.
  for (const o of sources) {
    if (!(await canSeeOrder(o, req))) return res.status(403).json({ message: `You are not allowed to club order ${o.orderNo}.` });
    const issue = fitClubIssue(o);
    if (issue) return res.status(400).json({ message: `Order ${o.orderNo} ${issue} and cannot be clubbed.` });
  }
  // Same Society division (billing entity) only.
  const divKey = (o) => String(o.societyPassenger?.divisionId || '');
  const div0 = divKey(sources[0]);
  if (!div0) return res.status(400).json({ message: 'Selected orders have no Society division to club under.' });
  if (!sources.every((o) => divKey(o) === div0)) {
    return res.status(400).json({ message: 'All selected orders must belong to the same Society division.' });
  }
  if (!sources.every((o) => o.invoiceType === sources[0].invoiceType)) {
    return res.status(400).json({ message: 'All selected orders must be of the same invoice type (Domestic/International).' });
  }

  const b = sources[0];
  const consolidated = {
    module: 'FIT', isPackage: true, isClubbedInvoice: true,
    clubbedFromIds: sources.map((o) => o._id),
    clubbedFromNos: sources.map((o) => o.orderNo).filter(Boolean),
    invoiceType: b.invoiceType, placeOfSupply: b.placeOfSupply || '',
    societyPassenger: b.societyPassenger,            // division/billing entity preserved
    createdBy: req.user._id,
    assignedEmployee: b.assignedEmployee || undefined,
    organizationId: b.organizationId || undefined,
    services: [],
    invoiceNotes: `Club invoice of Society orders: ${sources.map((o) => o.orderNo).filter(Boolean).join(', ')}`,
  };
  for (const o of sources) for (const s of (o.services || [])) {
    const line = (s.toObject ? s.toObject() : { ...s });
    delete line._id; line._sourceOrderNo = o.orderNo;
    consolidated.services.push(line);
  }

  let created;
  try {
    created = await Order.create(consolidated);
    const upd = await Order.updateMany(
      { _id: { $in: sources.map((o) => o._id) }, module: 'FIT', invoiceGenerated: { $ne: true }, clubbed: { $ne: true } },
      { $set: { clubbed: true, clubbedAt: new Date(), clubbedIntoId: created._id } },
    );
    if (upd.modifiedCount !== sources.length) throw new Error('source-lock-mismatch');
  } catch {
    if (created?._id) await Order.deleteOne({ _id: created._id }).catch(() => {});
    return res.status(409).json({ message: 'Could not club the selected orders — one may have just been invoiced or clubbed. Please refresh and retry.' });
  }

  await logActivity(req, {
    action: 'CLUB_ORDERS', module: 'Order', recordId: created._id, recordLabel: created.orderNo,
    message: `Clubbed ${sources.length} Society orders into ${created.orderNo}`,
    meta: { sources: consolidated.clubbedFromNos },
  });
  res.status(201).json({ message: `Clubbed ${sources.length} orders. Enter amounts to generate the combined invoice.`, order: { _id: created._id, orderNo: created.orderNo } });
};

export const listOrders = async (req, res) => {
  const filter = { module: 'FIT' };
  // req #5: hierarchy + assignment visibility (managers/admins see all).
  const { filter: vis } = await orderVisibility(req);
  Object.assign(filter, vis);
  // req #2: optional from/to date + service filters (inclusive, combinable).
  Object.assign(filter, orderListFilters(req.query));
  const orders = await Order.find(filter)
    .populate('createdBy', 'name')
    .populate('assignedEmployee', 'name')
    .sort('-createdAt');
  res.json(orders);
};

export const getOrder = async (req, res) => {
  const order = await Order.findById(req.params.id).populate('createdBy', 'name').populate('assignedEmployee', 'name');
  if (!order) return res.status(404).json({ message: 'Order not found' });
  if (!(await canSeeOrder(order, req))) return res.status(404).json({ message: 'Order not found' });   // req #5 visibility
  res.json(order);
};

export const deleteOrder = async (req, res) => {
  const existing = await Order.findById(req.params.id);
  await Order.findByIdAndDelete(req.params.id);
  if (existing) await logActivity(req, { action: 'DELETE', module: 'Order', recordId: existing._id, recordLabel: existing.orderNo, message: 'Society order deleted' });
  res.json({ message: 'Order deleted' });
};

// req #3: cancel a Society order, following the SAME workflow as retail/B2B order cancellation.
// Reuses the shared credit-note service so Scenario B (invoice exists) raises the linked credit note
// through the existing process, Scenario A (no invoice) raises none, and Scenario C (repeat) is
// idempotent. The order is only marked cancelled after the credit note is persisted.
export const cancelOrder = async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order || order.module !== 'FIT') return res.status(404).json({ message: 'Order not found' });
  if (!order.invoiceGenerated)
    return res.status(400).json({ message: 'An order can only be cancelled after its invoice has been generated.' });
  if (order.cancelled)
    return res.status(400).json({ message: 'This order is already cancelled.' });

  const reason = (req.body?.reason || '').toString().trim();
  try {
    const result = await ensureCreditNoteForOrder(order, { user: req.user, reason });
    order.cancelled = true;
    order.cancelledAt = new Date();
    order.cancelReason = reason;
    await order.save();

    await logActivity(req, { action: 'CANCEL', module: 'Order', recordId: order._id, recordLabel: order.orderNo, message: 'Society order cancelled', meta: { reason, creditNoteNo: result.creditNote?.creditNoteNo || null } });
    if (result.status === 'created') {
      await logActivity(req, { action: 'INVOICE_CANCEL', module: 'Invoice', recordId: order._id, recordLabel: order.invoiceNo, message: `Credit note ${result.creditNote.creditNoteNo} raised on Society order cancellation`, meta: { creditNoteNo: result.creditNote.creditNoteNo, reason } });
    }
    return res.json({ ...order.toObject(), creditNote: result.creditNote || null, creditNoteStatus: result.status });
  } catch (err) {
    return res.status(500).json({ message: 'Could not generate the credit note; the order was not cancelled. Please retry.' });
  }
};
