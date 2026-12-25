import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { PageHeader, Table, EmptyRow, Badge, RowActions, Input, Select, Field } from '../../components/ui';

const SERVICE_TYPES = ['FLIGHT', 'HOTEL', 'BUS', 'RAILWAY', 'CAB', 'EVENT', 'VISA', 'DINNER', 'PACKAGE'];

export default function SocietyOrderList() {
  const { can } = useAuth();
  const canEdit = can('fit-orders', 'EDIT');     // cancel reuses the EDIT permission (as retail does)
  const canDelete = can('fit-orders', 'DELETE');
  const canClub = can('fit-orders', 'CREATE');
  const [orders, setOrders] = useState([]);
  const [selected, setSelected] = useState([]);   // Task 3: ids chosen to club
  const [clubbing, setClubbing] = useState(false);
  const confirm = useConfirm();
  const nav = useNavigate();

  // Task 3: an order is eligible to club only when it is uninvoiced, not cancelled and not clubbed.
  const eligible = (o) => !o.invoiceGenerated && !o.cancelled && !o.invoiceCancelled && !o.clubbed && !o.isClubbedInvoice;
  const toggle = (id) => setSelected((s) => s.includes(id) ? s.filter((x) => x !== id) : [...s, id]);
  const selectedOrders = orders.filter((o) => selected.includes(o._id));
  const divOf = (o) => String(o.societyPassenger?.divisionId || o.societyPassenger?.divisionName || '');
  const sameDivision = selectedOrders.length > 0 && selectedOrders.every((o) => divOf(o) === divOf(selectedOrders[0]));
  const canClubNow = selectedOrders.length >= 2 && sameDivision;

  const clubInvoice = async () => {
    if (!canClubNow || clubbing) return;
    setClubbing(true);
    try {
      const res = await api.post('/fit/orders/club', { orderIds: selected });
      setSelected([]);
      nav(`/app/invoices/${res.data.order._id}/generate`);   // combined invoice preview + generate
    } catch { /* error toast shown globally */ } finally { setClubbing(false); }
  };

  // req #2: Society order filters (from/to date + service, server-side, combinable).
  const [filters, setFilters] = useState({ fromDate: '', toDate: '', service: '' });
  const load = (f = filters) => {
    const q = {};
    if (f.fromDate) q.fromDate = f.fromDate;
    if (f.toDate) q.toDate = f.toDate;
    if (f.service) q.service = f.service;
    return api.get('/fit/orders', { params: q }).then((r) => setOrders(r.data));
  };
  useEffect(() => { load(); }, []);
  const resetFilters = () => { const f = { fromDate: '', toDate: '', service: '' }; setFilters(f); load(f); };

  const del = async (o) => {
    if (await confirm({ title: 'Delete order?', message: `${o.orderNo} will be removed.` }))
      { await api.delete(`/fit/orders/${o._id}`); load(); }
  };

  // req #3: cancel a Society order — same workflow/credit-note rules as other order lists.
  const cancel = async (o) => {
    if (await confirm({ title: 'Cancel order?', message: `Order ${o.orderNo} will be cancelled and a credit note will be raised against its invoice. This cannot be undone.` })) {
      try { await api.put(`/fit/orders/${o._id}/cancel`); } catch (e) { /* surfaced by interceptor */ }
      load();
    }
  };

  return (
    <div>
      <PageHeader eyebrow="Society" title="Society Orders"
        actions={<Link to="/app/fit/orders/new" className="btn-primary">New booking</Link>} />

      {/* req #2: From/To date + Service filters with Apply/Reset. */}
      <div className="mb-4 grid gap-3 rounded-xl border border-line bg-surface p-3 sm:grid-cols-4">
        <Field label="From date"><Input type="date" value={filters.fromDate} onChange={(e) => setFilters((f) => ({ ...f, fromDate: e.target.value }))} /></Field>
        <Field label="To date"><Input type="date" value={filters.toDate} onChange={(e) => setFilters((f) => ({ ...f, toDate: e.target.value }))} /></Field>
        <Field label="Service">
          <Select value={filters.service} onChange={(e) => setFilters((f) => ({ ...f, service: e.target.value }))}>
            <option value="">All services</option>
            {SERVICE_TYPES.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
        </Field>
        <div className="flex items-end gap-2">
          <button onClick={() => load()} className="btn-primary">Apply</button>
          <button onClick={resetFilters} className="btn-ghost">Reset</button>
        </div>
      </div>

      {/* Task 3: Club Invoice bar — select eligible same-Society orders to combine. */}
      {canClub && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <button onClick={clubInvoice} disabled={!canClubNow || clubbing} className="btn-primary btn-sm">
            {clubbing ? 'Clubbing…' : 'Club Invoice'}
          </button>
          <span className="text-sm text-ink-muted">{selectedOrders.length} selected</span>
          {selectedOrders.length >= 2 && !sameDivision && (
            <span className="text-xs text-red-600">All selected orders must be from the same Society division.</span>
          )}
        </div>
      )}

      <Table head={[canClub ? '' : null, 'Order', 'Type', 'Passenger', 'Division', 'Services', 'Invoice', 'Status', 'Date', 'Actions'].filter((h) => h !== null)}>
        {orders.length === 0 && <EmptyRow span={canClub ? 10 : 9} text="No Society orders yet." />}
        {orders.map((o) => (
          <tr key={o._id}>
            {canClub && (
              <td className="td">
                {eligible(o)
                  ? <input type="checkbox" checked={selected.includes(o._id)} onChange={() => toggle(o._id)} />
                  : <span className="text-ink-muted/40">—</span>}
              </td>
            )}
            <td className="td font-mono font-medium text-ink">{o.orderNo}</td>
            <td className="td"><Badge>{o.invoiceType || 'DOMESTIC'}</Badge></td>
            <td className="td">{o.societyPassenger?.name ? `${o.societyPassenger.drCode} — ${o.societyPassenger.name}` : '—'}</td>
            <td className="td">{o.societyPassenger?.divisionName || '—'}</td>
            <td className="td">{o.services?.map((s) => s.serviceType).join(', ')}</td>
            <td className="td">
              {o.invoiceGenerated
                ? <button onClick={() => nav(`/app/invoices/${o._id}/generate`)} className="font-mono text-brand hover:underline">{o.invoiceNo}</button>
                : <button onClick={() => nav(`/app/invoices/${o._id}/generate`)} className="btn-ghost btn-sm">Push to 360</button>}
            </td>
            <td className="td">
              {o.cancelled ? <Badge status="UNPAID">Cancelled</Badge>
                : o.invoiceCancelled ? <Badge status="UNPAID">Invoice cancelled</Badge>
                : o.invoiceGenerated ? <Badge status="PAID">Invoiced</Badge>
                : <Badge>Pending</Badge>}
            </td>
            <td className="td">{new Date(o.createdAt).toLocaleDateString('en-IN')}</td>
            <td className="td">
              <RowActions
                extra={canEdit && o.invoiceGenerated && !o.cancelled
                  ? <button onClick={() => cancel(o)} className="btn-danger btn-sm">Cancel</button>
                  : null}
                onDelete={canDelete && !o.invoiceGenerated && !o.cancelled ? () => del(o) : undefined} />
            </td>
          </tr>
        ))}
      </Table>
      <p className="mt-3 text-xs text-ink-muted">Orders capture booking details. Pricing and invoices are handled at invoice generation.</p>
    </div>
  );
}
