import { useState, useEffect, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import api from '../../api/client';
import { PageHeader, Card, Field, Input, money } from '../../components/ui';
import { useShellBase } from '../../hooks/useShellBase';
import { push360Calc } from './push360Calc';

// Stage 2 of the BNL → 360 workflow: a SEPARATE page that shows the saved BNL invoice
// read-only and collects the editable 360-specific inputs, then generates the final 360 invoice.
export default function Push360Bifurcation() {
  const { orderId } = useParams();
  const nav = useNavigate();
  const base = useShellBase();

  const [order, setOrder] = useState(null);
  const [party, setParty] = useState(null);
  const [form, setForm] = useState({ basicPurchase: '', sellingPrice: '', serviceCharge: '', gstRate: 18 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);

  useEffect(() => {
    api.get(`/invoices/${orderId}`).then((r) => {
      const o = r.data.order;
      setOrder(o); setParty(r.data.party);
      // Restore saved 360 inputs. Basic Purchase defaults to the BNL net (360's cost); BNL Markup
      // and Service Charge are entered by the user. Final Selling Price is derived (output).
      const p = o.push360 || {};
      setForm({
        basicPurchase: p.basicPurchase ?? o.netInvoiceAmount ?? '',
        bnlMarkup: p.bnlMarkup ?? '',
        serviceCharge: p.serviceCharge ?? '',
        gstRate: p.gstRate ?? 18,
      });
    }).catch(() => setError('Could not load the invoice.'));
  }, [orderId]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // Forward bifurcation (decimal-safe, matches the Excel). Final Selling Price is derived.
  const calc = useMemo(() => push360Calc({
    basicPurchase: form.basicPurchase, bnlMarkup: form.bnlMarkup,
    serviceCharge: form.serviceCharge, gstRate: form.gstRate,
  }), [form]);

  // Reject negative inputs (no negative amounts).
  const negative = [form.basicPurchase, form.bnlMarkup, form.serviceCharge, form.gstRate]
    .some((v) => Number(v) < 0);

  const generate360 = async () => {
    setError('');
    if (negative) { setError('Amounts cannot be negative. Check Basic Purchase, BNL Markup, 360 Service Charge and GST Rate.'); return; }
    setSaving(true);
    try {
      const res = await api.post(`/invoices/${orderId}/push360`, {
        basicPurchase: Number(form.basicPurchase) || 0,
        bnlMarkup: Number(form.bnlMarkup) || 0,
        serviceCharge: Number(form.serviceCharge) || 0,
        gstRate: Number(form.gstRate) || 0,
      });
      setDone(res.data);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not generate the 360 invoice.');
    } finally { setSaving(false); }
  };

  if (!order) return <div className="w-full"><PageHeader eyebrow="Invoice" title="Push to 360" /><p className="text-sm text-ink-muted">{error || 'Loading…'}</p></div>;

  return (
    <div className="w-full">
      <PageHeader eyebrow="Invoice" title={`Push to 360 — ${order.invoiceNo || order.orderNo}`} />
      {error && <div className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</div>}

      {done ? (
        <Card title="360 invoice generated">
          <p className="text-sm text-ink">The final 360 invoice is saved. BNL and 360 figures are stored separately.</p>
          <div className="mt-4 flex gap-2">
            <button onClick={() => nav(`${base}/invoices/${orderId}/generate`)} className="btn-ghost">Open invoice</button>
            <button onClick={() => nav(-1)} className="btn-primary">Done</button>
          </div>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {/* Stage 1 data — read-only. */}
          <Card title="Original BNL invoice (read-only)">
            <dl className="space-y-2 text-sm">
              <Line label="Bill to" value={party?.name || '—'} />
              <Line label="Invoice no" value={order.invoiceNo || '—'} />
              <Line label="Service" value={order.serviceCalcType || '—'} />
              <Line label="Gross total" value={money(order.grossTotal)} />
              <Line label="Discount" value={money(order.discountAmount)} />
              <Line label="TDS" value={money(order.tdsAmount)} />
              <Line label="TCS" value={money(order.tcsAmount)} />
              <Line label="Govt tax" value={money(order.govtTaxAmount)} />
              <div className="mt-1 border-t border-line pt-2">
                <Line label="BNL Net amount" value={money(order.netInvoiceAmount)} strong />
              </div>
            </dl>
            <p className="mt-3 text-xs text-ink-muted">BNL taxes/totals are preserved separately and are never changed by the 360 figures.</p>
          </Card>

          {/* 360-specific editable inputs + live bifurcation. */}
          <Card title="360 bifurcation">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Basic Purchase (cost)"><Input type="number" value={form.basicPurchase} onChange={set('basicPurchase')} /></Field>
              <Field label="BNL Markup"><Input type="number" value={form.bnlMarkup} onChange={set('bnlMarkup')} /></Field>
              <Field label="360 Service Charge (+)"><Input type="number" value={form.serviceCharge} onChange={set('serviceCharge')} /></Field>
              <Field label="GST Rate %"><Input type="number" value={form.gstRate} onChange={set('gstRate')} /></Field>
            </div>
            <div className="mt-4 rounded-lg border border-line bg-canvas p-4 text-sm">
              {/* BNL side — GST on markup only, never on Basic Purchase. */}
              <Line label="Basic Purchase" value={money(calc.basicPurchase)} />
              <Line label="BNL Markup" value={money(calc.bnlMarkup)} />
              <Line label="BNL Markup GST" value={money(calc.bnlMarkupGst)} />
              <Line label="Total Purchase Price" value={money(calc.totalPurchasePrice)} strong />
              <div className="my-2 border-t border-line" />
              {/* 360 side — GST on the service charge only. */}
              <Line label="360 Service Charge" value={money(calc.serviceCharge)} />
              <Line label="360 Service Charge GST" value={money(calc.serviceChargeGst)} />
              <Line label="Total 360 Markup" value={money(calc.total360Markup)} strong />
              <div className="mt-2 border-t border-line pt-2">
                <Line label="Final Selling Price" value={money(calc.finalSellingPrice)} strong />
              </div>
              {negative && <p className="mt-2 text-xs text-red-600">Amounts cannot be negative.</p>}
            </div>
            <div className="mt-4 flex gap-2">
              <button onClick={() => nav(`${base}/invoices/${orderId}/generate`)} className="btn-ghost">← Back</button>
              <button onClick={generate360} disabled={saving || negative} className="btn-primary">
                {saving ? 'Generating…' : 'Generate 360 Invoice'}
              </button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

function Line({ label, value, strong }) {
  return (
    <div className="flex items-center justify-between">
      <dt className="text-ink-muted">{label}</dt>
      <dd className={strong ? 'text-base font-bold text-brand' : 'font-medium text-ink'}>{value}</dd>
    </div>
  );
}
