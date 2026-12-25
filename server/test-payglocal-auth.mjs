import fs from "node:fs";
import crypto from "node:crypto";
import { decodeProtectedHeader } from "jose";
import payglocalSDK from "payglocal-js-client";

const { generateJWEAndJWS } = payglocalSDK;

const cfg = {
  merchantId: "axis_tsp_17",

  apiBase: "https://api.uat.payglocal.in",

  publicKeyId: "kId-fZS5m8YlJNMr9PgL-11",

  privateKeyId: "kId-gE33vp1dYy3kI6V6-11",

  publicKey: fs.readFileSync("./keys/payglocal-public.pem", "utf8").trim(),

  privateKey: fs.readFileSync("./keys/merchant-private.pem", "utf8").trim(),
};

async function testPayGlocal() {
  try {
    console.log("STEP 1: Validating keys");

    crypto.createPublicKey(cfg.publicKey);
    crypto.createPrivateKey(cfg.privateKey);

    console.log("Keys readable successfully");

    const payload = {
      merchantTxnId: crypto.randomBytes(12).toString("hex"),

      paymentData: {
        totalAmount: "15.00",
        txnCurrency: "USD",

        billingData: {
          firstName: "Test",
          lastName: "Customer",
          addressStreet1: "123 CG Road",
          addressCity: "Ahmedabad",
          addressState: "Gujarat",
          addressPostalCode: "380009",
          addressCountry: "IN",
          emailId: "test@example.com",
        },
      },

      merchantCallbackURL:
        "https://api.uat.payglocal.in/gl/v1/payments/merchantCallback",
    };

    console.log("STEP 2: Generating official SDK tokens");

    const { jweToken, jwsToken } = await generateJWEAndJWS({
      payload,
      publicKey: cfg.publicKey,
      privateKey: cfg.privateKey,
      merchantId: cfg.merchantId,
      privateKeyId: cfg.privateKeyId,
      publicKeyId: cfg.publicKeyId,
    });

    console.log("Tokens generated:", {
      jwe: Boolean(jweToken),
      jws: Boolean(jwsToken),
    });

    console.log("JWE Header:", decodeProtectedHeader(jweToken));

    console.log("JWS Header:", decodeProtectedHeader(jwsToken));

    console.log("STEP 3: Calling PayGlocal API");

    const response = await fetch(
      `${cfg.apiBase}/gl/v1/payments/initiate/paycollect`,
      {
        method: "POST",
        headers: {
          "Content-Type": "text/plain",
          "X-GL-TOKEN-EXTERNAL": jwsToken,
        },
        body: jweToken,
      },
    );

    const result = await response.json();

    console.log("STEP 4: API Response");

    console.log({
      httpStatus: response.status,
      gid: result.gid,
      status: result.status,
      reasonCode: result.reasonCode,
      message: result.message,
      timestamp: result.timestamp,
      hasRedirectUrl: Boolean(result.data?.redirectUrl),
    });

    if (response.ok && result.data?.redirectUrl) {
      console.log("SUCCESS: Authentication passed");
      console.log("Checkout URL:", result.data.redirectUrl);
    } else {
      console.log("FAILED: Payment initiation rejected");
    }
  } catch (error) {
    console.error("TEST FAILED:", error.message);
    process.exitCode = 1;
  }
}

testPayGlocal();
