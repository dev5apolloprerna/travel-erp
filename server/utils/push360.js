// "Push to 360" bifurcation (BNL → 360) — FORWARD model. Inputs are Basic Purchase,
// BNL Markup, 360 Service Charge and GST Rate; the Final Selling Price is derived.
// Two SEPARATE GSTs, each charged only on its own component (never on Basic Purchase):
//   1. BNL Markup GST      = BNL Markup       × GST% / 100
//   2. 360 Service Charge GST = 360 Service Charge × GST% / 100
//   Total Purchase Price   = Basic Purchase + BNL Markup + BNL Markup GST
//   Total 360 Markup       = 360 Service Charge + 360 Service Charge GST
//   Final Selling Price    = Total Purchase Price + Total 360 Markup
// Reference Excel: 10000 + 1495 + 269 = 11764 ; 200 + 36 = 236 ; → 12000.
// Decimal-safe: each displayed component is rounded to the rupee.
export function push360Calc({ basicPurchase, bnlMarkup, serviceCharge, gstRate = 18 }) {
  const bp = Number(basicPurchase) || 0;
  const mk = Number(bnlMarkup) || 0;
  const sc = Number(serviceCharge) || 0;
  const g = Number(gstRate) || 0;

  const bnlMarkupGst = mk * g / 100;
  const totalPurchasePrice = bp + mk + bnlMarkupGst;
  const serviceChargeGst = sc * g / 100;
  const total360Markup = sc + serviceChargeGst;
  const finalSellingPrice = totalPurchasePrice + total360Markup;

  const r = (x) => Math.round(x);
  return {
    basicPurchase: r(bp), bnlMarkup: r(mk), serviceCharge: r(sc), gstRate: g,
    bnlMarkupGst: r(bnlMarkupGst), totalPurchasePrice: r(totalPurchasePrice),
    serviceChargeGst: r(serviceChargeGst), total360Markup: r(total360Markup),
    finalSellingPrice: r(finalSellingPrice),
    // All components are inputs (or GST on them), so a valid result just needs non-negative inputs.
    valid: bp >= 0 && mk >= 0 && sc >= 0 && g >= 0,
  };
}
