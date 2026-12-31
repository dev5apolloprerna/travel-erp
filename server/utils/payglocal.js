import crypto from 'crypto';
import { CompactEncrypt, CompactSign, compactVerify, importSPKI, importPKCS8, importX509 } from 'jose';
import Settings from '../models/Settings.js';
import payglocalSDK from 'payglocal-js-client';

const { generateJWEAndJWS } = payglocalSDK;

// =============================================================================
//  PayGlocal integration (v69) — international payments (replaces Stripe)
// -----------------------------------------------------------------------------
//  Implements PayGlocal's encrypted "paycollect" flow exactly as documented:
//    1. JWE  — the payment JSON is encrypted with PayGlocal's PUBLIC key
//              (RSA-OAEP-256 key wrap, A128CBC-HS256 content). This is the body.
//    2. JWS  — the SHA-256 digest of that JWE is signed with the MERCHANT's
//              PRIVATE key (RS256). This goes in the `x-gl-token-external` header.
//    3. POST {apiBase}/gl/v1/payments/initiate/paycollect
//              Content-Type: text/plain, body = JWE, header = JWS.
//       Response: { status, gid, data: { redirectUrl, statusUrl } }.
//    4. Browser is redirected to data.redirectUrl (hosted checkout). After payment
//       PayGlocal redirects to merchantCallbackURL and also fires a webhook.
//    5. Final status is ALWAYS re-checked server-side via data.statusUrl.
//
//  Docs: https://payglocal.in/docs/merchant/payment-flow,
//        https://payglocal.in/docs/api-reference/payments-v2/paycollect/gpi
//
//  IMPORTANT (per PayGlocal's integration email): the token construction below
//  mirrors PayGlocal's own SDK (generateJWE / generateJWS). The exact protected-
//  header field names are isolated in buildJWE()/buildJWS() and marked "VERIFY":
//  validate them against the PayGlocal Node SDK / your UAT dashboard once your keys
//  are loaded. Everything else (flow, endpoints, status re-check) is fixed.
// =============================================================================

const TOKEN_TTL_MS = 300000; // 5 min — PayGlocal treats header `exp` as a duration in ms

/** Read + validate PayGlocal config from Company Profile settings. */
export const getPayGlocalConfig = async () => {
  const s = await Settings.getSettings();
  if (!s.payglocalEnabled) return null;
  const cfg = {
    merchantId: s.payglocalMerchantId,
    apiBase: (s.payglocalApiBase || 'https://api.uat.payglocal.in').replace(/\/+$/, ''),
    publicKeyPem: s.payglocalPublicKey,     // PayGlocal public key (for JWE)
    publicKeyId: s.payglocalPublicKeyId,    // its kid
    privateKeyPem: s.payglocalPrivateKey,   // merchant signing private key (for JWS)
    privateKeyId: s.payglocalPrivateKeyId,  // its kid
    environment: s.payglocalEnvironment || 'UAT',
  };
  if (!cfg.merchantId || !cfg.publicKeyPem || !cfg.publicKeyId || !cfg.privateKeyPem || !cfg.privateKeyId) return null;
  return cfg;
};

// A PEM may be stored with literal "\n" (e.g. pasted from JSON) — normalise it.
// Also handle both PUBLIC KEY and CERTIFICATE formats
const normPem = (pem) => {
  let normalized = String(pem || '').replace(/\\n/g, '\n').trim();
  // If it's a certificate, extract the public key portion
  if (normalized.includes('BEGIN CERTIFICATE')) {
    // Certificate format - jose can handle this directly with importX509
    return normalized;
  }
  return normalized;
};

/** Step 1 — encrypt the payload JSON into a JWE with PayGlocal's public key. */
async function buildJWE(payloadObj, cfg) {
  const pemStr = normPem(cfg.publicKeyPem);
  let pub;
  
  // Handle both certificate and public key formats
  if (pemStr.includes('BEGIN CERTIFICATE')) {
    pub = await importX509(pemStr, 'RSA-OAEP-256');
  } else {
    pub = await importSPKI(pemStr, 'RSA-OAEP-256');
  }
  
  // Don't use timestamps - they might be causing issues
  const header = {
    alg: 'RSA-OAEP-256',
    enc: 'A128CBC-HS256',
    kid: cfg.publicKeyId,
  };
  console.log('🔒 [JWE] Protected Header:', JSON.stringify(header, null, 2));
  return new CompactEncrypt(new TextEncoder().encode(JSON.stringify(payloadObj)))
    .setProtectedHeader(header)
    .encrypt(pub);
}

/** Step 2 — sign the SHA-256 digest of the JWE with the merchant private key (JWS). */
async function buildJWS(jwe, cfg) {
  const priv = await importPKCS8(normPem(cfg.privateKeyPem), 'RS256');
  
  // Calculate SHA-256 digest of the JWE
  const hash = crypto.createHash('sha256').update(jwe, 'utf8');
  const digest = hash.digest('base64');
  
  // Simplified header - only essential fields
  const header = {
    alg: 'RS256',
    kid: cfg.privateKeyId,
  };
  
  const payload = { 
    digest: digest, 
    digestAlgorithm: 'SHA-256' 
  };
  
  console.log('✍️  [JWS] Protected Header:', JSON.stringify(header, null, 2));
  console.log('✍️  [JWS] Payload:', JSON.stringify(payload, null, 2));
  console.log('✍️  [JWS] Digest (first 50 chars):', digest.substring(0, 50));
  
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader(header)
    .sign(priv);
}

/** Create JWS for plain JSON payload (standard GPI flow - no encryption) */
async function buildJWSFromPayload(payloadObj, cfg) {
  const priv = await importPKCS8(normPem(cfg.privateKeyPem), 'RS256');
  const payloadStr = JSON.stringify(payloadObj);
  const digest = crypto.createHash('sha256').update(payloadStr).digest('base64');
  const now = Date.now();
  
  // Per PayGlocal GPI docs: alg, kid, iss, x-gl-enc=false, is-digested=true
  const header = {
    alg: 'RS256',
    kid: cfg.privateKeyId,
    iss: cfg.merchantId,
    'x-gl-enc': 'false',  // No encryption for standard GPI
    'is-digested': 'true',  // We sign the digest, not the full payload
    iat: now,
    exp: now + TOKEN_TTL_MS,
  };
  
  const payload = { digest, digestAlgorithm: 'SHA-256' };
  console.log('✍️  [JWS-GPI] Protected Header:', JSON.stringify(header, null, 2));
  console.log('✍️  [JWS-GPI] Payload (digest):', JSON.stringify(payload, null, 2));
  
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader(header)
    .sign(priv);
}

/** Build { jwe, jws } for a payload (PayGlocal's generateJWEAndJWS). */

export const generateTokens = async (payloadObj, cfg) => {
  const { jweToken, jwsToken } = await generateJWEAndJWS({
    payload: payloadObj,
    publicKey: normPem(cfg.publicKeyPem),
    privateKey: normPem(cfg.privateKeyPem),
    merchantId: String(cfg.merchantId).trim(),
    privateKeyId: String(cfg.privateKeyId).trim(),
    publicKeyId: String(cfg.publicKeyId).trim(),
  });

  if (!jweToken || !jwsToken) {
    throw new Error('PayGlocal token generation failed.');
  }

  return {
    jwe: jweToken,
    jws: jwsToken,
  };
};


/**
 * Step 3 — initiate a paycollect payment. Returns the parsed PayGlocal response
 * ({ status, gid, data: { redirectUrl, statusUrl } }) or throws with a message.
 * 
 * ENCRYPTED FLOW per PayGlocal docs:
 * - Body: JWE (encrypted payload)
 * - Header: JWS (signed digest of JWE)
 * - Content-Type: text/plain
 */

export const initiatePayCollect = async (payloadObj, cfg) => {
  const { jwe, jws } = await generateTokens(payloadObj, cfg);

  const url =
    `${cfg.apiBase}/gl/v1/payments/initiate/paycollect`;

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain',
      'X-GL-TOKEN-EXTERNAL': jws,
    },
    body: jwe,
  });

  const json = await resp.json();

  console.log('[PayGlocal Response]', {
    httpStatus: resp.status,
    gid: json.gid,
    status: json.status,
    reasonCode: json.reasonCode,
    message: json.message,
    hasRedirectUrl: Boolean(json.data?.redirectUrl),
  });

  if (!resp.ok || !json?.data?.redirectUrl) {
    const err = new Error(
      json?.message || 'PayGlocal payment initiation failed.'
    );

    err.httpStatus = resp.status;
    err.response = json;

    throw err;
  }

  return json;
};


/**
 * Sign a minimal JWS for an authenticated GET (the status API has no body).
 * The status API requires: x-gl-token-external (this JWS) + x-gl-merchantid + x-gl-kid.
 */
async function signStatusToken(cfg) {
  const priv = await importPKCS8(normPem(cfg.privateKeyPem), 'RS256');
  const now = Date.now();
  const header = {
    alg: 'RS256',
    kid: cfg.privateKeyId,
    'x-gl-merchantId': cfg.merchantId,
    iss: cfg.merchantId,
    iat: now,
    exp: now + TOKEN_TTL_MS,
  };
  return new CompactSign(new TextEncoder().encode(JSON.stringify({ merchantId: cfg.merchantId })))
    .setProtectedHeader(header)
    .sign(priv);
}

/**
 * Step 5 — re-check the REAL status server-side (the authority on success/failure).
 * Tries the pre-signed `statusUrl` from the initiate response first (header-less),
 * then falls back to the status API GET /gl/v1/payments/{gid}/status with the three
 * mandatory signed headers. Returns the parsed status JSON or null.
 *  Docs: /api-reference/payments-v2/common/get-transaction-status
 */
export const getTransactionStatus = async ({ gid, statusUrl } = {}, cfg) => {
  // 1) pre-signed status URL (authentication is baked into the URL) — if returned.
  if (statusUrl) {
    try {
      const r = await fetch(statusUrl, { method: 'GET' });
      if (r.ok) { const t = await r.text(); try { return JSON.parse(t); } catch { return { raw: t }; } }
    } catch { /* fall through to the signed API */ }
  }
  // 2) signed status API by gid / merchantTxnId.
  if (gid) {
    try {
      const jws = await signStatusToken(cfg);
      const url = `${cfg.apiBase}/gl/v1/payments/${encodeURIComponent(gid)}/status`;
      const r = await fetch(url, {
        method: 'GET',
        headers: { 'x-gl-token-external': jws, 'x-gl-merchantid': cfg.merchantId, 'x-gl-kid': cfg.privateKeyId },
      });
      const t = await r.text();
      if (r.ok) { try { return JSON.parse(t); } catch { return { raw: t }; } }
      console.error('[PayGlocal status] HTTP', r.status, t.slice(0, 200));
    } catch (e) { console.error('[PayGlocal status] error', e.message); }
  }
  return null;
};

/**
 * Decode the `x-gl-token` JWT that PayGlocal POSTs to the merchantCallbackURL
 * (and in webhooks). The result (gid, status, merchantTxnId, …) lives in the JWT
 * payload (middle segment). We base64url-decode it; the authoritative check is
 * still a status-API re-check, so a full signature verify is not relied upon here.
 */
export const decodeCallbackToken = (token) => {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const json = Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    return JSON.parse(json);
  } catch { return null; }
};

// Import PayGlocal's public key whether it was pasted as an SPKI PEM or an X.509 certificate.
async function importPayGlocalPublicKey(cfg) {
  const pem = normPem(cfg.publicKeyPem);
  try { return await importSPKI(pem, 'RS256'); }
  catch { return importX509(pem, 'RS256'); }
}

/**
 * Cryptographically verify the `x-gl-token` JWS PayGlocal sends to the callback /
 * webhook, using PayGlocal's public key. A verified token is trustworthy (it came
 * from PayGlocal), so its status can be used to confirm a payment even if the Get
 * Status API call has an issue. Returns the verified payload object, or null.
 */
export const verifyCallbackToken = async (token, cfg) => {
  if (!token || typeof token !== 'string' || token.split('.').length < 3) return null;
  try {
    const pub = await importPayGlocalPublicKey(cfg);
    const { payload } = await compactVerify(token, pub);
    const txt = new TextDecoder().decode(payload);
    try { return JSON.parse(txt); } catch { return { raw: txt }; }
  } catch (e) {
    console.error('[PayGlocal callback] token signature not verified:', e.message);
    return null;
  }
};

/** Back-compat alias. */
export const verifyWebhook = verifyCallbackToken;

// PayGlocal success statuses (per paycollect status API).
export const isPaidStatus = (status) =>
  ['SENT_FOR_CAPTURE', 'CAPTURED', 'SUCCESS', 'PAID', 'APPROVED'].includes(String(status || '').toUpperCase());

// PayGlocal terminal FAILURE statuses. Anything that is neither paid nor failed (e.g. INITIATED,
// IN_PROGRESS, PENDING, blank) is treated as still-processing → PENDING.
export const isFailedStatus = (status) =>
  ['FAILED', 'DECLINED', 'FAILURE', 'CANCELLED', 'CANCELED', 'VOID', 'VOIDED', 'EXPIRED', 'REJECTED', 'ERROR']
    .includes(String(status || '').toUpperCase());
