import { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import api from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { PageHeader, Card, Field, Input, Select, money } from '../../components/ui';
import { formFor } from '../shared/serviceForms';
import { chargeCalc, hotelCalc, applyFooter } from './invoiceCalc';
import { useShellBase } from '../../hooks/useShellBase';

// Stage 1 = the original BNL invoice. The 360 Service Charge lives ONLY on the Stage 2
// (Push to 360) page, so BNL taxes/totals are never mixed with 360 charges.
const FOOTER = [
  ['discountAmount', 'Discount Amount', '-'],
  ['tdsAmount', 'TDS Amount', '-'],
  ['tcsAmount', 'TCS Amount', '-'],
  ['govtTaxAmount', 'Govt Tax Amount', '+'],
];
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export default function InvoiceGenerate() {
  const { orderId } = useParams();
  const nav = useNavigate();
  const base = useShellBase();
  const { user } = useAuth();
  const confirm = useConfirm();
  // Invoice cancellation is SUPER ADMIN only. Company Owner and Company Employee may edit/hold
  // invoices but cannot cancel or delete them. Mirrors the backend route guard.
  const canCancelInvoice = user?.role === 'SUPER_ADMIN';

  const [order, setOrder] = useState(null);
  const [party, setParty] = useState(null);
  const [calc, setCalc] = useState(null);           // { serviceType, isHotel, charges[], markups[], labels{} }
  const [charges, setCharges] = useState({});        // charge-head values
  const [rooms, setRooms] = useState([]);            // hotel rooms
  const [isPackage, setIsPackage] = useState(false);          // req #3
  const [pkgServices, setPkgServices] = useState([]);         // [{ index, serviceType, label }]
  const [pkgAmounts, setPkgAmounts] = useState([]);           // amount per package service
  const [footer, setFooter] = useState({ ...Object.fromEntries(FOOTER.map(([k]) => [k, ''])), gstPercent: 18 });
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  // Bill To recipient — Customer (default) or a selected B2B Company.
  const [billToType, setBillToType] = useState('CUSTOMER');
  const [companies, setCompanies] = useState([]);
  const [companyId, setCompanyId] = useState('');
  const [companySearch, setCompanySearch] = useState('');

  useEffect(() => {
    api.get(`/invoices/${orderId}`).then((r) => {
      setOrder(r.data.order);
      setParty(r.data.party);
      setCalc(r.data.calc);
      const o = r.data.order;
      // req #3: package order — one amount per included service.
      if (r.data.isPackage) {
        setIsPackage(true);
        const svcs = r.data.packageServices || [];
        setPkgServices(svcs);
        const saved = o.invoicePackageLines || [];
        setPkgAmounts(svcs.map((_, i) => (saved[i]?.amount ?? '')));
      }
      // Pre-fill footer (and charge heads) if regenerating.
      if (o.invoiceGenerated) {
        if (o.invoiceCharges) setCharges(o.invoiceCharges);
        setFooter({
          discountAmount: o.discountAmount || '', tdsAmount: o.tdsAmount || '',
          tcsAmount: o.tcsAmount || '', govtTaxAmount: o.govtTaxAmount || '',
          serviceChargeAmount: o.serviceChargeAmount || '',
          gstPercent: o.invoiceGstPercent ?? 18,
        });
        if (o.invoiceDate) setInvoiceDate(String(o.invoiceDate).slice(0, 10));
        setNotes(o.invoiceNotes || '');
      }
      // Restore a previously-selected company Bill To (defaults to Customer otherwise).
      if (o.invoiceBillTo && o.invoiceBillTo.type === 'COMPANY') {
        setBillToType('COMPANY');
        setCompanyId(o.invoiceBillTo.companyId || '');
      }
      // Hotel: seed rooms from booking (or previously-saved invoice rooms).
      if (r.data.calc?.isHotel) {
        const src = (o.invoiceRooms?.length ? o.invoiceRooms : o.services?.[0]?.rooms) || [];
        setRooms(src.map((rm) => ({
          roomType: rm.roomType || '', roomCount: rm.roomCount || rm.rooms || '',
          rate: rm.rate || '', taxPercent: rm.taxPercent || '',
        })));
      }
    }).catch(() => setError('Could not load this order.'));
  }, [orderId]);

  // Load active B2B companies the first time the user picks "Company".
  useEffect(() => {
    if (billToType === 'COMPANY' && companies.length === 0) {
      api.get('/b2b/companies')
        .then((r) => setCompanies((r.data || []).filter((c) => c.isActive !== false)))
        .catch(() => {});
    }
  }, [billToType]);

  const selectedCompany = useMemo(() => {
    const fromList = companies.find((c) => String(c._id) === String(companyId));
    if (fromList) return fromList;
    const snap = order?.invoiceBillTo;   // fall back to saved snapshot before list loads
    return snap?.type === 'COMPANY' && String(snap.companyId) === String(companyId) ? snap : null;
  }, [companies, companyId, order]);

  const filteredCompanies = useMemo(() => {
    const q = companySearch.trim().toLowerCase();
    return q ? companies.filter((c) => (c.name || '').toLowerCase().includes(q)) : companies;
  }, [companies, companySearch]);

  // Live totals — service-wise, or package (sum of per-service amounts).
  const result = useMemo(() => {
    if (isPackage) {
      const grossTotal = Math.round(pkgAmounts.reduce((s, a) => s + n(a), 0) * 100) / 100;
      return { grossTotal, chargesTotal: grossTotal, markupTotal: 0, ...applyFooter(grossTotal, footer, 0) };
    }
    if (!calc) return null;
    return calc.isHotel ? hotelCalc(rooms, footer) : chargeCalc(calc.serviceType, charges, footer);
  }, [isPackage, pkgAmounts, calc, charges, rooms, footer]);

  // Stage 1: save the original BNL invoice. The 360 Service Charge is NOT sent here — it is
  // added on the Stage 2 page. Returns true on success. `navigateTo360` = go to Stage 2 after.
  const saveBnl = async ({ navigateTo360 = false } = {}) => {
    setError('');
    if (billToType === 'COMPANY' && !companyId) { setError('Please select a company to bill to.'); return false; }
    setSaving(true);
    try {
      const body = {
        discountAmount: n(footer.discountAmount), tdsAmount: n(footer.tdsAmount),
        tcsAmount: n(footer.tcsAmount), govtTaxAmount: n(footer.govtTaxAmount),
        gstPercent: n(footer.gstPercent),                 // BNL GST % (exclusive)
        serviceChargeAmount: 0,                            // BNL net never includes the 360 charge
        invoiceDate, invoiceNotes: notes,
        billTo: billToType === 'COMPANY' ? { type: 'COMPANY', companyId } : { type: 'CUSTOMER' },
      };
      if (isPackage) body.packageLines = pkgServices.map((_, i) => ({ amount: n(pkgAmounts[i]) }));
      else if (calc.isHotel) body.rooms = rooms;
      else body.charges = Object.fromEntries((calc.charges.concat(calc.markups)).map((k) => [k, n(charges[k])]));
      const res = await api.post(`/invoices/${orderId}/generate`, body);
      if (navigateTo360) { nav(`${base}/invoices/${orderId}/push360`); return true; }
      setDone(res.data);
      return true;
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save the invoice.');
      return false;
    } finally { setSaving(false); }
  };
  const generate = saveBnl;   // back-compat alias for existing handlers below

  const downloadPdf = async () => {
    const res = await api.get(`/invoices/${orderId}/pdf`, { responseType: 'blob' });
    const url = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url; a.download = `${done?.invoiceNo || 'invoice'}.pdf`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  };

  // req #8: Super-Admin-only invoice cancellation → raises a linked Credit Note. The backend
  // re-checks the role, so this cannot be bypassed from the UI.
  const cancelInvoice = async () => {
    const ok = await confirm({
      title: 'Cancel this invoice?',
      message: `Invoice ${order.invoiceNo} will be cancelled and a Credit Note raised. The invoice record is kept for audit/reporting.`,
    });
    if (!ok) return;
    try {
      const res = await api.post(`/invoices/${orderId}/cancel`, {});
      // Refresh the order so the cancelled state + credit note show.
      const r = await api.get(`/invoices/${orderId}`);
      setOrder(r.data.order);
      setError('');
      setDone(null);
      // success toast shown globally by the api interceptor
    } catch (err) {
      setError(err.response?.data?.message || 'Could not cancel the invoice.');
    }
  };

  // Download the credit note document for a cancelled invoice (links invoice → credit note).
  const downloadCreditNote = async () => {
    if (!order?.creditNoteId) return;
    const res = await api.get(`/invoices/credit-notes/${order.creditNoteId}/pdf`, { responseType: 'blob' });
    const url = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url; a.download = `${order.creditNoteNo || 'credit-note'}.pdf`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  };

  const setRoom = (i, k, v) => setRooms((rs) => rs.map((r, x) => (x === i ? { ...r, [k]: v } : r)));
  const addRoom = () => setRooms((rs) => [...rs, { roomType: '', roomCount: '', rate: '', taxPercent: '' }]);
  const removeRoom = (i) => setRooms((rs) => rs.filter((_, x) => x !== i));

  if (!order || !calc) return <div className="text-ink-muted">{error || 'Loading…'}</div>;

  const line = order.services?.[0] || {};
  const backTo = order.module === 'B2B'
    ? (order.companyId ? `${base}/b2b/companies/${order.companyId}?tab=orders` : `${base}/b2b/companies`)
    : order.module === 'FIT' ? `${base}/fit/orders` : `${base}/retail/orders`;

  return (
    <div className="w-full">
      <PageHeader eyebrow={`${order.module === 'FIT' ? 'Society' : order.module} · ${order.orderNo}`}
        title={`Push to 360 — ${calc.serviceType}`} />
      {/* Sales vs Purchase direction (req #4) — a customer invoice is a SALES invoice. */}
      <div className="-mt-3 mb-4">
        <span className="inline-flex rounded-full bg-accent-light px-2.5 py-0.5 text-xs font-semibold text-accent-dark">
          {(order.invoiceDirection || 'SALES') === 'PURCHASE' ? 'Purchase Invoice' : 'Sales Invoice'}
        </span>
      </div>
      {error && <div className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</div>}

      {done ? (
        <Card>
          <div className="rounded-lg bg-accent-light px-4 py-3 text-sm text-accent-dark">
            Invoice <b>{done.invoiceNo}</b> generated. Net amount <b>{money(done.netInvoiceAmount)}</b>.
          </div>
          <div className="mt-4 flex gap-2">
            <button onClick={downloadPdf} className="btn-primary">Download PDF</button>
            <button onClick={() => nav(backTo)} className="btn-ghost">Back to orders</button>
          </div>
        </Card>
      ) : (
        <>
          <Card title="Invoice details" className="mb-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Bill to type">
                <Select value={billToType} onChange={(e) => setBillToType(e.target.value)}>
                  <option value="CUSTOMER">Customer</option>
                  <option value="COMPANY">Company</option>
                </Select>
              </Field>
              <Field label="Service"><Input value={isPackage ? `Package (${pkgServices.length} services)` : (order.services?.length > 1 ? `${calc.serviceType} (${order.services.length} entries)` : calc.serviceType)} disabled /></Field>
              <Field label="Invoice date"><Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} /></Field>
            </div>

            {billToType === 'CUSTOMER' ? (
              <div className="mt-4">
                <Field label="Bill to"><Input value={party?.name || '—'} disabled /></Field>
              </div>
            ) : (
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <Field label="Search company">
                  <Input value={companySearch} onChange={(e) => setCompanySearch(e.target.value)} placeholder="Type to filter…" />
                </Field>
                <Field label="Company (Bill to)">
                  <Select value={companyId} onChange={(e) => setCompanyId(e.target.value)}>
                    <option value="">Select a company…</option>
                    {filteredCompanies.map((c) => (
                      <option key={c._id} value={c._id}>{c.name}</option>
                    ))}
                  </Select>
                </Field>
                {selectedCompany && (
                  <div className="sm:col-span-2 rounded-lg border border-line bg-surface-soft px-4 py-3 text-sm">
                    <div className="font-semibold text-ink">{selectedCompany.name}</div>
                    <div className="mt-1 grid gap-x-6 gap-y-1 text-ink-muted sm:grid-cols-2">
                      <span>GST: {selectedCompany.gst || '—'}</span>
                      <span>Contact: {selectedCompany.contactPerson || '—'}{selectedCompany.contactNumber ? ` (${selectedCompany.contactNumber})` : ''}</span>
                      <span>Email: {selectedCompany.email || '—'}</span>
                      <span>State: {selectedCompany.state || '—'}{selectedCompany.stateCode ? ` / ${selectedCompany.stateCode}` : ''}</span>
                      <span className="sm:col-span-2">Billing address: {selectedCompany.billingAddress || '—'}</span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </Card>

          {isPackage ? (
            <Card title="Package services">
              <div className="space-y-2">
                {pkgServices.map((s, i) => (
                  <div key={i} className="grid grid-cols-[1fr_160px] items-center gap-2">
                    <span className="text-sm text-ink-soft">{s.label || s.serviceType}</span>
                    <Input type="number" value={pkgAmounts[i] ?? ''} placeholder="0"
                      onChange={(e) => setPkgAmounts((prev) => prev.map((a, x) => (x === i ? e.target.value : a)))} />
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-ink-muted">Enter the amount for each included service. The package gross is their sum; taxes/discounts apply below.</p>
            </Card>
          ) : calc.isHotel ? (
            <Card title="Rooms" className="mb-0">
              <div className="mb-2 hidden gap-2 px-1 text-[10px] font-semibold uppercase tracking-wide text-ink-muted sm:grid sm:grid-cols-[1.4fr_0.8fr_0.9fr_0.8fr_1fr_1fr_auto]">
                <span>Room Type</span><span>Rooms</span><span>Rate</span><span>Tax %</span><span>Room Amt</span><span>Tax Amt</span><span></span>
              </div>
              {rooms.map((r, i) => {
                const amt = n(r.rate) * n(r.roomCount);
                const tax = amt * (n(r.taxPercent) / 100);
                return (
                  <div key={i} className="mb-2 grid items-center gap-2 sm:grid-cols-[1.4fr_0.8fr_0.9fr_0.8fr_1fr_1fr_auto]">
                    <Input placeholder="Room Type" value={r.roomType} onChange={(e) => setRoom(i, 'roomType', e.target.value)} />
                    <Input type="number" placeholder="Rooms" value={r.roomCount} onChange={(e) => setRoom(i, 'roomCount', e.target.value)} />
                    <Input type="number" placeholder="Rate" value={r.rate} onChange={(e) => setRoom(i, 'rate', e.target.value)} />
                    <Input type="number" placeholder="Tax %" value={r.taxPercent} onChange={(e) => setRoom(i, 'taxPercent', e.target.value)} />
                    <div className="text-right text-sm text-ink-soft">{money(amt)}</div>
                    <div className="text-right text-sm text-ink-soft">{money(tax)}</div>
                    <button type="button" onClick={() => removeRoom(i)} className="btn-ghost btn-sm">Remove</button>
                  </div>
                );
              })}
              <button type="button" onClick={addRoom} className="btn-ghost btn-sm">+ Add room</button>
            </Card>
          ) : (
            <Card title="Charges">
              <div className="grid gap-x-8 gap-y-2 lg:grid-cols-2">
                <div className="space-y-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">Charges</div>
                  {calc.charges.map((k) => (
                    <div key={k} className="grid grid-cols-[1fr_130px] items-center gap-2">
                      <span className="text-sm text-ink-soft">{calc.labels[k] || k}</span>
                      <Input type="number" value={charges[k] ?? ''} onChange={(e) => setCharges({ ...charges, [k]: e.target.value })} placeholder="0" />
                    </div>
                  ))}
                </div>
                {calc.markups.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">Markup</div>
                    {calc.markups.map((k) => (
                      <div key={k} className="grid grid-cols-[1fr_130px] items-center gap-2">
                        <span className="text-sm text-ink-soft">{calc.labels[k] || k}</span>
                        <Input type="number" value={charges[k] ?? ''} onChange={(e) => setCharges({ ...charges, [k]: e.target.value })} placeholder="0" />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Card>
          )}

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Card title="Totals">
              <div className="space-y-2">
                {isPackage ? (
                  <Row label="Services Total" value={money(result.chargesTotal)} />
                ) : calc.isHotel ? (
                  <>
                    <Row label="Total Room Amount" value={money(result.totalRoomAmount)} />
                    <Row label="Total Hotel Tax" value={money(result.totalHotelTax)} />
                  </>
                ) : (
                  <>
                    <Row label="Charges Total" value={money(result.chargesTotal)} />
                    {calc.markups.length > 0 && <Row label="Markup Total" value={money(result.markupTotal)} />}
                  </>
                )}
                <div className="grid grid-cols-[1fr_130px] items-center gap-2 border-t border-line pt-2">
                  <span className="text-sm font-semibold text-ink">Gross Total</span>
                  <div className="text-right font-semibold text-ink">{money(result.grossTotal)}</div>
                </div>
              </div>
            </Card>

            <Card title="Net">
              <div className="space-y-2">
                {FOOTER.map(([k, label, sign]) => (
                  <div key={k} className="grid grid-cols-[1fr_130px] items-center gap-2">
                    <span className="text-sm text-ink-soft">{label} <span className="text-ink-muted">({sign})</span></span>
                    <Input type="number" value={footer[k]} onChange={(e) => setFooter({ ...footer, [k]: e.target.value })} placeholder="0" />
                  </div>
                ))}
                {/* BNL GST — exclusive, added to the net and shown separately. */}
                <div className="grid grid-cols-[1fr_130px] items-center gap-2">
                  <span className="text-sm text-ink-soft">GST % <span className="text-ink-muted">(on BNL markup only)</span></span>
                  <Input type="number" value={footer.gstPercent} onChange={(e) => setFooter({ ...footer, gstPercent: e.target.value })} placeholder="0" />
                </div>
                <div className="grid grid-cols-[1fr_130px] items-center gap-2">
                  <span className="text-sm text-ink-soft">GST Amount <span className="text-ink-muted">(+)</span></span>
                  <div className="text-right font-medium text-ink">{money(result.gstAmount)}</div>
                </div>
                <div className="mt-2 grid grid-cols-[1fr_130px] items-center gap-2 border-t border-line pt-3">
                  <span className="text-sm font-bold text-ink">Net Invoice Amount</span>
                  <div className="text-right text-lg font-bold text-brand">{money(result.netInvoiceAmount)}</div>
                </div>
                <p className="pt-1 text-xs text-ink-muted">Net = Gross − Discount + GST − TDS − TCS + Govt Tax</p>
              </div>
            </Card>
          </div>

          <Card title="Notes (optional)" className="mt-4">
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Any note to print on the invoice" />
          </Card>

          {order.invoiceCancelled && (
            <div className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
              <div>
                This invoice was cancelled{order.creditNoteNo ? <> and credit note <b>{order.creditNoteNo}</b> was raised</> : ''}.
                The record is kept for audit/reporting and cannot be regenerated.
              </div>
              {order.creditNoteId && (
                <button onClick={downloadCreditNote} className="btn-ghost btn-sm mt-2">Download credit note</button>
              )}
            </div>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            {!order.invoiceCancelled && (
              <button onClick={() => saveBnl({ navigateTo360: true })} disabled={saving} className="btn-primary">
                {saving ? 'Saving…' : 'Push to 360 →'}
              </button>
            )}
            {/* req #8: only a 360 Super Admin may cancel a generated invoice (backend-enforced). */}
            {order.invoiceGenerated && !order.invoiceCancelled && canCancelInvoice && (
              <button onClick={cancelInvoice} className="btn-danger">Cancel invoice &amp; raise credit note</button>
            )}
            <button onClick={() => nav(backTo)} className="btn-ghost">Back</button>
          </div>
        </>
      )}
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="grid grid-cols-[1fr_130px] items-center gap-2">
      <span className="text-sm text-ink-soft">{label}</span>
      <div className="text-right text-sm text-ink">{value}</div>
    </div>
  );
}
