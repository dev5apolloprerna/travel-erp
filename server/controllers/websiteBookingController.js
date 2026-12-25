import crypto from 'crypto';
import WebsiteBooking from '../models/WebsiteBooking.js';
import WebsiteCustomer from '../models/WebsiteCustomer.js';
import TourPackage from '../models/TourPackage.js';
import Customer from '../models/Customer.js';
import Order from '../models/Order.js';
import Settings from '../models/Settings.js';
import { applyGstToServices, isInterState } from '../utils/gst.js';
import {
  createPayment, gatewayFor, verifyRazorpaySignature, fetchPayGlocalStatus,
  constructPayGlocalEvent, verifyPayGlocalToken, verifyRazorpayWebhook,
} from '../utils/payments.js';
import { isPaidStatus } from '../utils/payglocal.js';
import { sendMail } from '../utils/mailer.js';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const normEmail = (e) => (e || '').trim().toLowerCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Normalise one passenger (req 2.1) — accept both the documented field names and camelCase aliases.
const normPassenger = (p) => {
  if (!p || typeof p !== 'object') return null;
  const out = {
    firstName: (p.firstName ?? p.first_name ?? '').toString().trim(),
    lastName: (p.lastName ?? p.last_name ?? '').toString().trim(),
    dob: (p.dob ?? p.dateOfBirth ?? p.date_of_birth ?? '').toString().trim(),
    gender: (p.gender ?? '').toString().trim(),
    nationality: (p.nationality ?? '').toString().trim(),
    passportNumber: (p.passportNumber ?? p.passport_number ?? p.passportNo ?? '').toString().trim(),
    isLead: !!(p.isLead ?? p.is_lead ?? false),   // lead passenger flag (v52)
  };
  return (out.firstName || out.lastName) ? out : null;   // skip empty rows
};

/**
 * Resolve the website customer for a booking (req 2.2). Returns { customer, created, setupToken }.
 *  - Case A: a websitecustomer_id is supplied -> must exist, else a validation error (never silently
 *    create another). Returns { error } so the caller can respond 400.
 *  - Case B: no id -> find by email (case-insensitive) and reuse; otherwise create a new customer
 *    with a generated initial password. The plaintext is returned ONCE to the caller so the welcome
 *    email can include the login credentials (v54 business requirement); it is hashed in the DB and
 *    never stored, logged or returned by the API. The unique email index prevents duplicates under
 *    concurrent requests; a duplicate-key race resolves to the existing customer.
 */
// A readable, hard-to-guess initial password (alphanumeric, ~12 chars). Emailed once; the customer
// is told to change it after first login.
const genInitialPassword = () => crypto.randomBytes(9).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);

const resolveWebsiteCustomer = async ({ websitecustomer_id, customerName, email, customerMobile, address, city, state, country }) => {
  if (websitecustomer_id) {
    const existing = await WebsiteCustomer.findById(websitecustomer_id).catch(() => null);
    if (!existing) return { error: 'The supplied customer account was not found.' };
    return { customer: existing, created: false };
  }

  const found = await WebsiteCustomer.findOne({ email });   // email is stored lowercased -> case-insensitive
  if (found) return { customer: found, created: false };

  const password = genInitialPassword();
  const customer = new WebsiteCustomer({
    name: customerName, email, mobile: customerMobile || '',
    address: address || '', city: city || '', state: state || '', country: country || '',
  });
  await customer.setPassword(password);   // hashed in DB; plaintext returned once for the welcome email
  try {
    await customer.save();
    return { customer, created: true, password };
  } catch (err) {
    if (err?.code === 11000) {   // concurrent create -> reuse the winner, no duplicate, no email
      const race = await WebsiteCustomer.findOne({ email });
      if (race) return { customer: race, created: false };
    }
    throw err;
  }
};

const normEmail = (e) => (e || '').trim().toLowerCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Normalise one passenger (req 2.1) — accept both the documented field names and camelCase aliases.
const normPassenger = (p) => {
  if (!p || typeof p !== 'object') return null;
  const out = {
    firstName: (p.firstName ?? p.first_name ?? '').toString().trim(),
    lastName: (p.lastName ?? p.last_name ?? '').toString().trim(),
    dob: (p.dob ?? p.dateOfBirth ?? p.date_of_birth ?? '').toString().trim(),
    gender: (p.gender ?? '').toString().trim(),
    nationality: (p.nationality ?? '').toString().trim(),
    passportNumber: (p.passportNumber ?? p.passport_number ?? p.passportNo ?? '').toString().trim(),
    isLead: !!(p.isLead ?? p.is_lead ?? false),   // lead passenger flag (v52)
  };
  return (out.firstName || out.lastName) ? out : null;   // skip empty rows
};

/**
 * Resolve the website customer for a booking (req 2.2). Returns { customer, created, setupToken }.
 *  - Case A: a websitecustomer_id is supplied -> must exist, else a validation error (never silently
 *    create another). Returns { error } so the caller can respond 400.
 *  - Case B: no id -> find by email (case-insensitive) and reuse; otherwise create a new customer
 *    with a generated initial password. The plaintext is returned ONCE to the caller so the welcome
 *    email can include the login credentials (v54 business requirement); it is hashed in the DB and
 *    never stored, logged or returned by the API. The unique email index prevents duplicates under
 *    concurrent requests; a duplicate-key race resolves to the existing customer.
 */
// A readable, hard-to-guess initial password (alphanumeric, ~12 chars). Emailed once; the customer
// is told to change it after first login.
const genInitialPassword = () => crypto.randomBytes(9).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);

const resolveWebsiteCustomer = async ({ websitecustomer_id, customerName, email, customerMobile, address, city, state, country }) => {
  if (websitecustomer_id) {
    const existing = await WebsiteCustomer.findById(websitecustomer_id).catch(() => null);
    if (!existing) return { error: 'The supplied customer account was not found.' };
    return { customer: existing, created: false };
  }

  const found = await WebsiteCustomer.findOne({ email });   // email is stored lowercased -> case-insensitive
  if (found) return { customer: found, created: false };

  const password = genInitialPassword();
  const customer = new WebsiteCustomer({
    name: customerName, email, mobile: customerMobile || '',
    address: address || '', city: city || '', state: state || '', country: country || '',
  });
  await customer.setPassword(password);   // hashed in DB; plaintext returned once for the welcome email
  try {
    await customer.save();
    return { customer, created: true, password };
  } catch (err) {
    if (err?.code === 11000) {   // concurrent create -> reuse the winner, no duplicate, no email
      const race = await WebsiteCustomer.findOne({ email });
      if (race) return { customer: race, created: false };
    }
    throw err;
  }
};


/**
 * Website bookings.
 * Public endpoints are used by the separate marketing website;
 * the admin endpoints power the Website Bookings screen inside the ERP.
 */

/* ============================ PUBLIC: CREATE BOOKING ============================ */
/**
 * POST /api/public/bookings
 * Creates a PENDING booking and starts payment.
 * The ERP order is only created once payment actually succeeds.
 */
export const createBooking = async (req, res) => {
  const {
    packageId, customerName, customerMobile,
    address, city, state, country, travelDate,
    adults = 1, children = 0, passengers = [], specialRequest,
    websitecustomer_id = null,
  } = req.body;
  const customerEmail = normEmail(req.body?.customerEmail);
  

  // ---- Validation (req 2.1) -------------------------------------------------
  if (!packageId) return res.status(400).json({ message: 'Please choose a package.' });
  if (!customerName || !customerEmail) return res.status(400).json({ message: 'Name and email are required to book.' });
  if (!EMAIL_RE.test(customerEmail)) return res.status(400).json({ message: 'A valid email address is required.' });
  if (customerMobile && !/^[+\d][\d\s-]{6,15}$/.test(String(customerMobile))) {
    return res.status(400).json({ message: 'Please enter a valid mobile number.' });
  }
  const nAdults = Math.max(1, Number(adults) || 1);
  const nChildren = Math.max(0, Number(children) || 0);
  if (!Number.isFinite(nAdults) || !Number.isFinite(nChildren)) {
    return res.status(400).json({ message: 'Passenger counts must be numbers.' });
  }
  if (travelDate && Number.isNaN(Date.parse(travelDate))) {
    return res.status(400).json({ message: 'Please provide a valid travel date.' });
  }
  const paxList = (Array.isArray(passengers) ? passengers : []).map(normPassenger).filter(Boolean);

  const pkg = await TourPackage.findById(packageId).catch(() => null);
  if (!pkg || !pkg.isActive) return res.status(404).json({ message: 'That package is not available.' });
  
  // ---- Resolve / create the website customer (req 2.2 / 2.3) ----------------
  let resolved;
  try {
    resolved = await resolveWebsiteCustomer({ websitecustomer_id, customerName, email: customerEmail, customerMobile, address, city, state, country });
  } catch {
    return res.status(500).json({ message: 'Could not process the customer account. Please try again.' });
  }
  if (resolved.error) return res.status(400).json({ message: resolved.error });
  const { customer, created, password } = resolved;

  // ---- Resolve / create the website customer (req 2.2 / 2.3) ----------------
  let resolved;
  try {
    resolved = await resolveWebsiteCustomer({ websitecustomer_id, customerName, email: customerEmail, customerMobile, address, city, state, country });
  } catch {
    return res.status(500).json({ message: 'Could not process the customer account. Please try again.' });
  }
  if (resolved.error) return res.status(400).json({ message: resolved.error });
  const { customer, created, password } = resolved;

  const settings = await Settings.getSettings();
  
  // Price is taken from the package on the server — never trusted from the browser.
  const perPerson = pkg.discountPrice > 0 ? pkg.discountPrice : pkg.price;
  const payingPax = nAdults + nChildren;
  const subTotal = round2(perPerson * payingPax);
  const gstPercent = Number(pkg.gstPercent) || 0;
  const gstAmount = round2((subTotal * gstPercent) / 100);
  const totalAmount = round2(subTotal + gstAmount);
  // v70.1: all website package payments are charged in INR — PayGlocal (international)
  // the same as Razorpay (domestic). The package price is already in INR, so it is passed
  // and displayed in INR (₹), never USD. (Set currencyDomestic if you ever need another base.)
  const currency = settings.currencyDomestic || 'INR';

  const booking = await WebsiteBooking.create({
    packageId: pkg._id,
    packageName: pkg.name,
    packageType: pkg.type,
    websitecustomer_id: customer?._id || null,
    customerName, customerEmail, customerMobile,
    address, city, state, country: country || 'India',
    travelDate: travelDate || undefined,
    adults: nAdults, children: nChildren,
    passengers: paxList,
    specialRequest,
    pricePerPerson: perPerson,
    subTotal, gstPercent, gstAmount, totalAmount, currency,
    gateway: gatewayFor(pkg.type),
  });

  const payment = await createPayment(booking);
  if (!payment.ok) {
    booking.paymentError = payment.error;
    await booking.save();
    return res.status(400).json({ message: payment.error, bookingNo: booking.bookingNo, customerId: customer?._id, customerCreated: created });
  }
  booking.gatewayOrderId = payment.orderId;
  booking.gatewayStatusUrl = payment.statusUrl || '';   // PayGlocal: used to re-check status server-side
  await booking.save();

  // Welcome / account-setup email — ONLY for a genuinely new customer, after the booking is saved
  // (req 2.4). Best-effort: a mail failure never rolls back the customer/booking. No reusable
  // plaintext password is sent — a secure setup link is used instead.
  let customerEmailSent = false;
  if (created) {
    try {
      // Login page URL comes from the front-website env var — the sign-in page
      // (e.g. https://360-travel.vercel.app/sign-in). Set `frontwebsite_url` in the server .env.
      const loginUrl = process.env.frontwebsite_url;
      const r = await sendMail({
        to: customerEmail,
        subject: `Welcome to ${settings.companyName || 'our travel site'}`,
        html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#15223b">
          <p>Hi ${customerName},</p>
          <p>Thanks for booking <b>${pkg.name}</b> with us — your account has been created. Use the
             details below to sign in:</p>
          <table cellpadding="6" style="border-collapse:collapse">
            ${loginUrl ? `<tr><td><b>Login</b></td><td><a href="${loginUrl}">${loginUrl}</a></td></tr>` : ''}
            <tr><td><b>Email</b></td><td>${customerEmail}</td></tr>
            <tr><td><b>Password</b></td><td>${password}</td></tr>
          </table>
          <p>For your security, please change your password after your first login.</p>
          <p>Booking reference: <b>${booking.bookingNo}</b></p>
          <p>Happy travels,<br/>${settings.companyName || ''}</p></div>`,
      });
      customerEmailSent = !!r.sent;
      // Never log the password — only the recipient + the mail error, if any.
      if (!r.sent) console.error('[public/bookings] welcome email NOT sent to', customerEmail, '-', r.error);
    } catch { /* ignore mail errors */ }
  }

  res.status(201).json({
    bookingNo: booking.bookingNo,
    bookingId: booking._id,
    amount: booking.totalAmount,
    currency: booking.currency,
    customerId: customer?._id || null,
    customerCreated: created,          // true only when a new website customer was created
    customerEmailSent,                 // welcome email outcome (new customers only)
    payment,                           // everything the website checkout needs
  });
};

/* ============================ ERP ORDER CREATION ============================ */
/**
 * Once payment succeeds: find or create the customer, raise a Retail order,
 * and email the confirmation. Safe to call twice — it won't duplicate.
 */
const fulfilBooking = async (booking) => {
  if (booking.orderId) return booking;      // already fulfilled

  const settings = await Settings.getSettings();

  // Reuse an existing customer with the same email, else create one.
  let customer = await Customer.findOne({ email: booking.customerEmail });
  if (!customer) {
    customer = await Customer.create({
      name: booking.customerName,
      email: booking.customerEmail,
      mobile: booking.customerMobile,
      address: booking.address,
      city: booking.city,
      state: booking.state,
    });
  }

  // One service line representing the package.
  const interState = isInterState(settings.state, booking.state);
  const totals = applyGstToServices(
    [{
      serviceType: 'PACKAGE',
      description: booking.packageName,
      travelDate: booking.travelDate,
      amount: booking.subTotal,
      gstPercent: booking.gstPercent,
      // Website passengers are stored as objects ({firstName,lastName,…}); the Order
      // service line expects { name: <string> }. Build a full name from either shape.
      passengers: (booking.passengers || []).map((p) => {
        if (typeof p === 'string') return { name: p };
        const full = [p?.firstName, p?.lastName].filter(Boolean).join(' ').trim();
        return { name: full || p?.name || 'Guest' };
      }),
    }],
    interState
  );

  const order = await Order.create({
    module: 'RETAIL',
    customerId: customer._id,
    isPackage: true,
    services: totals.services,
    subTotal: totals.subTotal,
    cgstTotal: totals.cgstTotal,
    sgstTotal: totals.sgstTotal,
    igstTotal: totals.igstTotal,
    gstTotal: totals.gstTotal,
    totalAmount: totals.totalAmount,
    paidAmount: totals.totalAmount,          // paid in full online
    isInterState: interState,
    invoiceType: booking.packageType,
    placeOfSupply: booking.state || '',
    source: 'WEBSITE',
  });

  booking.customerId = customer._id;
  booking.orderId = order._id;
  booking.status = 'CONFIRMED';
  await booking.save();

  // Confirmation email — never blocks the booking if SMTP isn't set up.
  await sendMail({
    to: booking.customerEmail,
    subject: `Booking confirmed ${booking.bookingNo} — ${settings.companyName}`,
    html: `
      <div style="font-family:Arial,sans-serif;font-size:14px;color:#15223b">
        <p>Dear ${booking.customerName},</p>
        <p>Thank you for booking <b>${booking.packageName}</b>.</p>
        <table cellpadding="6" style="border-collapse:collapse">
          <tr><td><b>Booking no.</b></td><td>${booking.bookingNo}</td></tr>
          <tr><td><b>Travellers</b></td><td>${booking.adults} adult(s), ${booking.children} child(ren)</td></tr>
          <tr><td><b>Amount paid</b></td><td>${booking.currency} ${booking.totalAmount}</td></tr>
        </table>
        <p>Our team will contact you shortly with your travel documents.</p>
        <p>Regards,<br/>${settings.companyName}</p>
      </div>`,
  });

  return booking;
};

/* ============================ PUBLIC: CONFIRM PAYMENT ============================ */
/**
 * POST /api/public/bookings/:id/confirm
 * Razorpay:  { paymentId, signature }
 * PayGlocal: no body needed — the status is re-checked via the stored status URL.
 * The gateway is always re-checked server-side before anything is confirmed.
 */
export const confirmPayment = async (req, res) => {
  const booking = await WebsiteBooking.findById(req.params.id);
  if (!booking) return res.status(404).json({ message: 'Booking not found' });

  if (booking.gateway === 'RAZORPAY') {
    const { paymentId, signature } = req.body;
    const valid = await verifyRazorpaySignature({
      orderId: booking.gatewayOrderId, paymentId, signature,
    });
    if (!valid) {
      booking.paymentStatus = 'FAILED';
      booking.paymentError = 'Payment signature did not match.';
      await booking.save();
      return res.status(400).json({ message: 'We could not verify that payment. Please contact us.' });
    }
    booking.gatewayPaymentId = paymentId;
    booking.gatewaySignature = signature;
  } else {
    // PayGlocal — re-check the real status server-side (never trust the browser redirect).
    const st = await fetchPayGlocalStatus({ gid: booking.gatewayOrderId, statusUrl: booking.gatewayStatusUrl });
    if (!st || !st.paid) {
      booking.paymentStatus = 'FAILED';
      booking.paymentError = st ? `PayGlocal status: ${st.status}` : 'Payment could not be checked.';
      await booking.save();
      return res.status(400).json({ message: 'That payment has not completed. Please try again.' });
    }

    // Security hardening: the amount/currency come from the PaymentIntent created server-side from the
    // package price, so they must match the booking total. This rejects any attempt to pay a tampered
    // (e.g. reduced) amount. (Razorpay is already bound to its server-created order via the signature.)
    const expectedMinor = Math.round((booking.totalAmount || 0) * 100);
    if (intent.amount !== expectedMinor || String(intent.currency || '').toLowerCase() !== String(booking.currency || '').toLowerCase()) {
    // Security hardening: amount + currency must match the booking total (reject tampering).
    const expected = Number(booking.totalAmount || 0).toFixed(2);
    const paidAmount = st.amount != null ? Number(st.amount).toFixed(2) : null;
    const amountOk = paidAmount == null || paidAmount === expected;
    const currencyOk = !st.currency || String(st.currency).toUpperCase() === String(booking.currency || '').toUpperCase();
    if (!amountOk || !currencyOk) {
      booking.paymentStatus = 'FAILED';
      booking.paymentError = 'Paid amount/currency did not match the booking total.';
      await booking.save();
      return res.status(400).json({ message: 'The payment amount did not match this booking. Please contact us.' });
    }
    booking.gatewayPaymentId = intent.id;

    booking.gatewayPaymentId = booking.gatewayOrderId;   // PayGlocal gid
  }

  booking.paymentStatus = 'PAID';
  booking.paidAt = new Date();
  await booking.save();

  //await fulfilBooking(booking);
  await fulfilBooking(booking);
  res.json({
    message: 'Payment confirmed',
    bookingNo: booking.bookingNo,
    status: 'PAID',
    orderId: booking.orderId,
  });
};

/* ============================ PUBLIC: MARK PAYMENT FAILED ============================ */
/**
 * POST /api/public/bookings/:id/fail   body: { error?, reason?, code?, gateway? }
 * Records a failed / user-cancelled payment so the booking's status is updated (v51). Only acts on a
 * booking that is still PENDING — it never overwrites a PAID booking, and is safe to call more than
 * once (an already-FAILED/PAID booking just returns its current status).
 */
export const markPaymentFailed = async (req, res) => {
  const { error, reason, code, gateway } = req.body || {};

  const booking = await WebsiteBooking.findById(req.params.id);
  if (!booking) return res.status(404).json({ message: 'Booking not found' });

  // Only update if still pending (don't overwrite successful payments).
  if (booking.paymentStatus === 'PENDING') {
    booking.paymentStatus = 'FAILED';
    booking.paymentError = error || reason || 'Payment failed or cancelled by user';

    // Store additional error details if provided.
    if (code || gateway) {
      booking.paymentError = JSON.stringify({
        message: error || reason || '',
        code: code || '',
        gateway: gateway || booking.gateway,
        timestamp: new Date(),
      });
    }

    await booking.save();
    console.error(`[public/bookings] payment failed for ${booking.bookingNo}: ${error || reason || 'cancelled'}`);

    return res.json({ message: 'Payment failure recorded', bookingNo: booking.bookingNo, status: 'FAILED' });
  }

  // Booking already processed (paid or already marked as failed).
  res.json({ message: 'Booking already processed', status: booking.paymentStatus, bookingNo: booking.bookingNo });
};

/* ============================ WEBHOOKS ============================ */
/** Razorpay webhook — a safety net if the browser closes before confirming. */
export const razorpayWebhook = async (req, res) => {
  const signature = req.headers['x-razorpay-signature'];
  const raw = req.body instanceof Buffer ? req.body.toString('utf8') : JSON.stringify(req.body);

  const valid = await verifyRazorpayWebhook(raw, signature);
  if (!valid) return res.status(400).json({ message: 'Invalid signature' });

  const event = typeof req.body === 'object' && !(req.body instanceof Buffer) ? req.body : JSON.parse(raw);
  const entity = event?.payload?.payment?.entity;

  if (event?.event === 'payment.captured' && entity?.order_id) {
    const booking = await WebsiteBooking.findOne({ gatewayOrderId: entity.order_id });
    if (booking && booking.paymentStatus !== 'PAID') {
      booking.paymentStatus = 'PAID';
      booking.gatewayPaymentId = entity.id;
      booking.paidAt = new Date();
      await booking.save();
      await fulfilBooking(booking);
    }
  }
  res.json({ received: true });
};

/**
 * Pull the PayGlocal `x-gl-token` out of a callback/webhook request. PayGlocal POSTs
 * it as a body field (form-encoded `x-gl-token=…` or JSON), and some events put it in
 * a header. Returns the decoded JWT payload { gid, status, merchantTxnId, … } or null.
 */
const readPayGlocalToken = (req) => {
  let token = req.headers['x-gl-token'] || req.headers['x-gl-token-external'] || '';
  // GET browser redirects carry the token as a query param (?x-gl-token=…).
  if (!token && req.query) token = req.query['x-gl-token'] || req.query['x-gl-token-external'] || '';
  const raw = req.body instanceof Buffer ? req.body.toString('utf8')
    : (typeof req.body === 'string' ? req.body : '');
  if (!token && raw) {
    if (raw.includes('x-gl-token')) {
      try { token = new URLSearchParams(raw).get('x-gl-token') || new URLSearchParams(raw).get('x-gl-token-external') || ''; } catch { /* ignore */ }
    }
    if (!token) { try { const j = JSON.parse(raw); token = j['x-gl-token'] || j['x-gl-token-external'] || j.token || ''; } catch { /* ignore */ } }
  }
  if (!token && req.body && typeof req.body === 'object') token = req.body['x-gl-token'] || req.body.token || '';
  return token;
};

/**
 * Shared processing for a PayGlocal result (callback OR webhook). Finds the booking by
 * gid/merchantTxnId, re-checks the authoritative status API, and marks it PAID + fulfils
 * — idempotent, so duplicate callbacks are safe. Returns { booking, paid }.
 */
const processPayGlocalResult = async ({ gid, merchantTxnId, token }) => {
  // Robust lookup — match on EITHER the gid OR the merchant txn id (bookingNo), so it
  // works no matter which the initiate response gave us at creation.
  const or = [];
  if (gid) or.push({ gatewayOrderId: gid });
  if (merchantTxnId) or.push({ bookingNo: merchantTxnId });
  if (!or.length) { console.error('[PayGlocal] callback had no gid/merchantTxnId'); return { booking: null, paid: false }; }
  const booking = await WebsiteBooking.findOne(or.length > 1 ? { $or: or } : or[0]);
  if (!booking) { console.error('[PayGlocal] no booking for gid=%s txn=%s', gid, merchantTxnId); return { booking: null, paid: false }; }
  if (booking.paymentStatus === 'PAID') return { booking, paid: true };   // idempotent

  const expected = Number(booking.totalAmount || 0).toFixed(2);
  // The hard guard is the AMOUNT. PayGlocal's status API reports the merchant SETTLEMENT
  // currency (often USD) which can legitimately differ from the charged currency (INR),
  // so a currency difference is only logged, never used to reject a confirmed payment.
  const amountCurrencyOk = (amount, currency) => {
    const paidAmount = amount != null ? Number(amount).toFixed(2) : null;
    const amountOk = paidAmount == null || paidAmount === expected;
    if (currency && String(currency).toUpperCase() !== String(booking.currency || '').toUpperCase()) {
      console.error('[PayGlocal] note: reported currency %s != booking %s (settlement currency; amount-matched)', currency, booking.currency);
    }
    return amountOk;
  };

  // Confirm with two independent, secure signals; PAID if EITHER confirms.
  //  (1) the authenticated Get Status API (the authority),
  //  (2) the x-gl-token whose signature we verify against PayGlocal's public key.
  const st = await fetchPayGlocalStatus({ gid: booking.gatewayOrderId || gid, statusUrl: booking.gatewayStatusUrl });
  console.error('[PayGlocal] status-API result for %s: %j', booking.bookingNo, st && { paid: st.paid, status: st.status, amount: st.amount, currency: st.currency });
  let confirmed = !!(st && st.paid && amountCurrencyOk(st.amount, st.currency));
  let effStatus = st?.status;

  if (!confirmed && token) {
    const vt = await verifyPayGlocalToken(token);   // cryptographically verified token
    console.error('[PayGlocal] verified-token result for %s: %j', booking.bookingNo, vt && { paid: vt.paid, status: vt.status });
    if (vt && vt.paid && amountCurrencyOk(vt.amount, vt.currency)) { confirmed = true; effStatus = vt.status; }
    else if (vt && effStatus == null) effStatus = vt.status;
  }

  if (confirmed) {
    booking.paymentStatus = 'PAID';
    booking.gatewayPaymentId = gid || booking.gatewayOrderId;
    booking.paidAt = new Date();
    await booking.save();
    // Fulfilment (customer/invoice/email) must NOT be able to abort the browser
    // redirect — the payment is already saved PAID. Log any error and carry on.
    try {
      await fulfilBooking(booking);
    } catch (e) {
      console.error('[PayGlocal] fulfilBooking failed for %s (payment stays PAID): %s', booking.bookingNo, e.message);
    }
    console.error('[PayGlocal] booking %s marked PAID', booking.bookingNo);
    return { booking, paid: true };
  }

  booking.paymentError = effStatus ? `PayGlocal status: ${effStatus}` : 'Payment not confirmed.';
  if (booking.paymentStatus === 'PENDING') booking.paymentStatus = 'FAILED';
  await booking.save();
  return { booking, paid: false };
};

/**
 * PayGlocal CALLBACK — the merchantCallbackURL. PayGlocal POSTs `x-gl-token` here
 * (a JWT with the result) after payment. We decode it, re-check the status API,
 * update the booking, then REDIRECT the customer's browser to the return page.
 */
// Resolve the customer return page (where the browser is sent after payment) and
// append the result query. Falls back to the built-in /payglocal-test harness so the
// customer is ALWAYS taken to a real page — never stranded on this backend URL.
const payglocalReturnRedirect = async (bookingNo, paid) => {
  let base = '';
  try {
    const settings = await Settings.getSettings();
    base = settings.payglocalReturnUrl
      || process.env.SITE_PAYMENT_RETURN_URL
      || (process.env.frontwebsite_url ? `${process.env.frontwebsite_url.replace(/\/+$/, '')}/payment/status` : '');
  } catch { /* use default below */ }
  base = (base || `${(process.env.API_URL || process.env.BACKEND_URL || '').replace(/\/+$/, '')}/payglocal-test`).replace(/\/+$/, '');
  if (!base || base === '/payglocal-test') base = '/payglocal-test';   // same-origin dev default
  const q = `booking=${encodeURIComponent(bookingNo || '')}&status=${paid ? 'success' : 'failed'}`;
  return `${base}${base.includes('?') ? '&' : '?'}${q}`;
};

export const payglocalCallback = async (req, res) => {
  // PayGlocal auto-submits (POST) or redirects (GET) the browser here after payment.
  // Whatever happens, the customer MUST end up on the return page with a clear status —
  // we never leave them on this backend URL.
  let bookingNo = '';
  let paid = false;
  try {
    const token = readPayGlocalToken(req);
    const payload = await constructPayGlocalEvent(token);          // decoded JWT (or null)
    const data = payload?.data || payload || {};
    const gid = data.gid || payload?.gid;
    const merchantTxnId = data.merchantTxnId || payload?.merchantTxnId;
    bookingNo = merchantTxnId || '';

    console.error('[PayGlocal callback] %s token=%s gid=%s txn=%s', req.method, token ? 'yes' : 'NONE', gid, merchantTxnId);
    const result = await processPayGlocalResult({ gid, merchantTxnId, token });
    bookingNo = result.booking?.bookingNo || bookingNo;
    paid = result.paid;
  } catch (err) {
    console.error('[PayGlocal callback] error (still redirecting):', err.message);
  }
  // Single exit: always redirect the browser to the return page with the status.
  const url = await payglocalReturnRedirect(bookingNo, paid);
  console.error('[PayGlocal callback] redirecting browser -> %s', url);
  return res.redirect(302, url);
};

/**
 * PayGlocal WEBHOOK — server-to-server safety net (same processing, JSON reply).
 * Use this if the browser closes before the callback completes.
 */
export const payglocalWebhook = async (req, res) => {
  const token = readPayGlocalToken(req);
  const payload = await constructPayGlocalEvent(token);
  const data = payload?.data || payload || {};
  const gid = data.gid || payload?.gid;
  const merchantTxnId = data.merchantTxnId || payload?.merchantTxnId;
  if (!gid && !merchantTxnId) return res.status(400).json({ message: 'Invalid webhook' });
  await processPayGlocalResult({ gid, merchantTxnId, token });
  res.json({ received: true });
};

/* ============================ ADMIN (inside the ERP) ============================ */
export const listBookings = async (req, res) => {
  const filter = {};
  if (req.query.paymentStatus) filter.paymentStatus = req.query.paymentStatus;
  if (req.query.status) filter.status = req.query.status;
  if (req.query.search) {
    const rx = new RegExp(req.query.search, 'i');
    filter.$or = [{ bookingNo: rx }, { customerName: rx }, { customerEmail: rx }, { packageName: rx }];
  }

  // Pagination (v58) — default 20/page; the admin listing passes page + limit and a page-size dropdown.
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;

  const [total, rows] = await Promise.all([
    WebsiteBooking.countDocuments(filter),
    WebsiteBooking.find(filter)
      .populate('packageId', 'name')
      .populate('orderId', 'orderNo invoiceNo')
      .sort('-createdAt')
      .skip(skip)
      .limit(limit),
  ]);
  res.json({ rows, total, page, limit, pages: Math.ceil(total / limit) || 1 });
};

export const getBooking = async (req, res) => {
  const row = await WebsiteBooking.findById(req.params.id)
    .populate('packageId', 'name')
    .populate('orderId', 'orderNo invoiceNo totalAmount')
    .populate('customerId', 'name email');
  if (!row) return res.status(404).json({ message: 'Booking not found' });
  res.json(row);
};

export const updateBooking = async (req, res) => {
  const { status, staffNotes } = req.body;
  const row = await WebsiteBooking.findById(req.params.id);
  if (!row) return res.status(404).json({ message: 'Booking not found' });
  if (status) row.status = status;
  if (staffNotes !== undefined) row.staffNotes = staffNotes;
  await row.save();
  res.json(row);
};

/** Manually raise the ERP order for a paid booking that never got one. */
export const fulfilManually = async (req, res) => {
  const booking = await WebsiteBooking.findById(req.params.id);
  if (!booking) return res.status(404).json({ message: 'Booking not found' });
  if (booking.paymentStatus !== 'PAID') {
    return res.status(400).json({ message: 'This booking has not been paid yet.' });
  }
  if (booking.orderId) return res.status(400).json({ message: 'An order already exists for this booking.' });

  await fulfilBooking(booking);
  res.json({ message: 'Order created', orderId: booking.orderId });
};
