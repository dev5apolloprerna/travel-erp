import crypto from 'crypto';
import Razorpay from 'razorpay';
import Settings from '../models/Settings.js';
import { getPayGlocalConfig, initiatePayCollect, getTransactionStatus, decodeCallbackToken, verifyCallbackToken, isPaidStatus } from './payglocal.js';

/**
 * Payment gateways for website bookings.
 * Domestic packages go through Razorpay, international through PayGlocal (v69, replaces Stripe).
 * Keys live in Company Profile Settings so they can be changed without a redeploy.
 */

// v72: PayGlocal is now used for BOTH Domestic and International website package bookings.
// Razorpay code/settings/deps are kept intact but no longer initiated for new website bookings.
export const gatewayFor = () => 'PAYGLOCAL';

const getRazorpay = async () => {
  const s = await Settings.getSettings();
  if (!s.razorpayEnabled || !s.razorpayKeyId || !s.razorpayKeySecret) return null;
  return new Razorpay({ key_id: s.razorpayKeyId, key_secret: s.razorpayKeySecret });
};

/**
 * Start a payment for a booking.
 * Returns everything the website checkout needs, or an error message the
 * site can show if the gateway hasn't been configured yet.
 */
export const createPayment = async (booking) => {
  const settings = await Settings.getSettings();
  const gateway = gatewayFor(booking.packageType);
  // Both gateways work in the smallest currency unit (paise / cents).
  const minorUnits = Math.round((booking.totalAmount || 0) * 100);
  if (minorUnits <= 0) return { ok: false, error: 'Booking amount must be greater than zero.' };

  if (gateway === 'RAZORPAY') 
  {
    const rzp = await getRazorpay();
    if (!rzp) {
      return { ok: false, error: 'Razorpay is not configured. Add the keys under Settings → Payment Gateways.' };
    }
    try {
      const order = await rzp.orders.create({
        amount: minorUnits,
        currency: booking.currency || settings.currencyDomestic || 'INR',
        receipt: booking.bookingNo,
        notes: { bookingNo: booking.bookingNo, package: booking.packageName },
      });
      return {
        ok: true,
        gateway: 'RAZORPAY',
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        // Public key — safe to hand to the browser
        keyId: settings.razorpayKeyId,
        bookingNo: booking.bookingNo,
        // Razorpay callback URL for payment verification (set SITE_PAYMENT_CALLBACK_URL in .env)
        callback_url: process.env.SITE_PAYMENT_CALLBACK_URL,
      };
    } catch (err) {
      return { ok: false, error: err?.error?.description || err.message || 'Razorpay order could not be created.' };
    }
  }

  // ---- International → PayGlocal (hosted redirect flow) ----
  const cfg = await getPayGlocalConfig();
  
  if (!cfg) {
    return { ok: false, error: 'PayGlocal is not configured. Add the merchant id and keys under Settings → Payment Gateways.' };
  }
  // v72: ALWAYS charge PayGlocal in INR (txnCurrency "INR"). The customer may still choose to
  // PAY in any supported currency (USD/EUR/GBP/AED…) on the PayGlocal hosted checkout; the
  // merchant transaction currency stays INR and the booking is always recorded in INR.
  const currency = 'INR';
  // IMPORTANT: PayGlocal POSTs the result (x-gl-token) to this URL, so it must be a
  // PUBLIC HTTPS endpoint on OUR BACKEND — not a front-end page and not PayGlocal's URL.
  // Resolved from (in order): the explicit setting, API_URL/BACKEND_URL env, else blank.
  const apiBase = (settings.payglocalCallbackUrl || process.env.API_URL || process.env.BACKEND_URL || '').replace(/\/+$/, '');
  const callbackUrl = apiBase
    ? (apiBase.includes('/payment/payglocal/callback') ? apiBase : `${apiBase}/api/public/payment/payglocal/callback`)
    : undefined;
  if (!callbackUrl) {
    return { ok: false, error: 'PayGlocal callback URL is not set. In Settings → Payment Gateways, set the backend base URL (e.g. https://api.yoursite.com).' };
  }

  // PayGlocal amount is a decimal string (e.g. "100.00"), NOT minor units.
  const [firstName, ...rest] = String(booking.customerName || 'Guest').trim().split(/\s+/);
  const payload = {
    merchantTxnId: booking.bookingNo,
    paymentData: {
      totalAmount: Number(booking.totalAmount || 0).toFixed(2),
      txnCurrency: currency,
      billingData: {
        firstName: firstName || 'Guest',
        lastName: rest.join(' ') || '-',
        emailId: booking.customerEmail || undefined,
        phoneNumber: booking.customerMobile || undefined,
        addressStreet1: booking.address || undefined,
        addressCity: booking.city || undefined,
        addressState: booking.state || undefined,
        addressPostalCode: booking.postalCode || undefined,
        addressCountry:
        String(booking.country || 'IN').trim().toUpperCase() === 'INDIA'
          ? 'IN'
          : String(booking.country || 'IN').trim().toUpperCase(),
      },
    },
    merchantCallbackURL: callbackUrl,
  };
  try {
    const resp = await initiatePayCollect(payload, cfg);
    const redirectUrl = resp?.data?.redirectUrl;
    if (!redirectUrl) {
      return { ok: false, error: resp?.message || 'PayGlocal did not return a checkout URL.' };
    }
    return {
      ok: true,
      gateway: 'PAYGLOCAL',
      orderId: resp.gid || resp?.data?.gid || booking.bookingNo,   // PayGlocal gid (shape-tolerant)
      redirectUrl,                                 // hosted checkout — the website redirects the browser here
      statusUrl: resp?.data?.statusUrl || '',      // server-side status check
      amount: Number(booking.totalAmount || 0).toFixed(2),
      currency,
      bookingNo: booking.bookingNo,
    };
  } catch (err) {
    return { ok: false, error: err.message || 'PayGlocal payment could not be started.' };
  }
};

/**
 * Verify a Razorpay payment using the signature the checkout returns.
 * HMAC of "order_id|payment_id" with the key secret must match.
 */
export const verifyRazorpaySignature = async ({ orderId, paymentId, signature }) => {
  const s = await Settings.getSettings();
  if (!s.razorpayKeySecret) return false;
  const expected = crypto
    .createHmac('sha256', s.razorpayKeySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  // Constant-time compare to avoid leaking information through timing.
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature || '')));
  } catch {
    return false;
  }
};

/**
 * Confirm a PayGlocal payment really succeeded (never trust the browser).
 * Re-checks the transaction via the pre-authenticated status URL and returns
 * { paid, status, amount, currency } for the caller to match against the booking.
 */
/**
 * Re-check a PayGlocal payment. Accepts { gid, statusUrl } (gid preferred so it
 * works even if the initiate response had no statusUrl). Reads PayGlocal's real
 * field names: top-level `status`, and amount/currency under `data.Amount` /
 * `data.txnCurrency`. Returns { paid, status, amount, currency } or null.
 */
export const fetchPayGlocalStatus = async ({ gid, statusUrl } = {}) => {
  const cfg = await getPayGlocalConfig();
  if (!cfg || (!gid && !statusUrl)) return null;
  const res = await getTransactionStatus({ gid, statusUrl }, cfg);
  if (!res) return null;
  const data = res.data || {};
  const status = res.status || data.status;
  return {
    paid: isPaidStatus(status),
    status,
    amount: data.Amount ?? data.amount ?? data.totalAmount,
    currency: data.txnCurrency ?? data.Currency ?? data.currency,
    raw: res,
  };
};

/** Validate + decode an incoming PayGlocal webhook (JWS in x-gl-token-external). */
/** Decode (no verify) the x-gl-token JWT — only for finding the booking. */
export const constructPayGlocalEvent = async (token) => decodeCallbackToken(token);

/**
 * Verify the x-gl-token signature with PayGlocal's public key and, if the verified
 * status is paid, return { paid, status, amount, currency } read straight from the
 * token. A cryptographically-verified token is a trusted confirmation. Returns null
 * if the token can't be verified.
 */
export const verifyPayGlocalToken = async (token) => {
  const cfg = await getPayGlocalConfig();
  if (!cfg) return null;
  const payload = await verifyCallbackToken(token, cfg);
  if (!payload) return null;
  const data = payload.data || payload;
  const status = payload.status || data.status;
  return {
    paid: isPaidStatus(status),
    status,
    amount: data.Amount ?? data.amount ?? data.totalAmount,
    currency: data.txnCurrency ?? data.Currency ?? data.currency,
    verified: true,
  };
};

/** Validate an incoming Razorpay webhook signature. */
export const verifyRazorpayWebhook = async (rawBody, signature) => {
  const s = await Settings.getSettings();
  if (!s.razorpayKeySecret) return false;
  const expected = crypto.createHmac('sha256', s.razorpayKeySecret).update(rawBody).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature || '')));
  } catch {
    return false;
  }
};
