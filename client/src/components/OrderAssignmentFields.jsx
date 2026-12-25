import { useEffect, useState } from 'react';
import api from '../api/client';
import { Field, Select } from './ui';

/**
 * Reusable order selectors:
 *  - Assign Employee (req #6)  → active employees the user may assign (self + subordinates).
 *  - Company (req #7)          → the agency's OWN Company Master / Organization records
 *                                 (360 Travel + its main companies). NOT the B2B customer company.
 * Controlled via props; calls onChange({ assignedEmployee } | { companyMasterId }).
 */
export default function OrderAssignmentFields({ assignedEmployee, companyMasterId, onChange }) {
  const [emps, setEmps] = useState([]);
  const [companies, setCompanies] = useState([]);

  useEffect(() => {
    api.get('/auth/employees/assignable').then((r) => setEmps(r.data || [])).catch(() => {});
    api.get('/org').then((r) => {
      const d = r.data || {};
      setCompanies([d.three60, ...(d.mainCompanies || [])].filter(Boolean));
    }).catch(() => {});
  }, []);

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Assign employee">
        <Select value={assignedEmployee || ''} onChange={(e) => onChange({ assignedEmployee: e.target.value })}>
          <option value="">— Me (default) —</option>
          {emps.map((e) => <option key={e._id} value={e._id}>{e.name}</option>)}
        </Select>
        <p className="mt-1 text-xs text-ink-muted">Only the assignee and their managers can see this order.</p>
      </Field>
      <Field label="Company (Company Master)">
        <Select value={companyMasterId || ''} onChange={(e) => onChange({ companyMasterId: e.target.value })}>
          <option value="">— None —</option>
          {companies.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
        </Select>
        <p className="mt-1 text-xs text-ink-muted">Your own operating company, e.g. 360 Travel.</p>
      </Field>
    </div>
  );
}
