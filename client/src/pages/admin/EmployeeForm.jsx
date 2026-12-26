import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../../api/client';
import { PageHeader, Card, Field, Input, Select } from '../../components/ui';
import PasswordInput from '../../components/ui/PasswordInput';
import { useShellBase } from '../../hooks/useShellBase';

export default function EmployeeForm() {
  const { id } = useParams();
  const editing = id && id !== 'new';
  const nav = useNavigate();
  const base = useShellBase();
  const [opts, setOpts] = useState({ city: [], department: [], designation: [] });
  const [error, setError] = useState('');
  const [managers, setManagers] = useState([]);   // req #5: Report To candidates
  const [departments, setDepartments] = useState([]);   // req #3
  const [roles, setRoles] = useState([]);         // RBAC: assignable permission roles
  const [form, setForm] = useState({
    name: '', email: '', phone: '', password: '', employeeTypes: ['DOMESTIC'],
    isActive: true, hr: {}, reportsTo: '', designation: 'EMPLOYEE', departmentId: '', roleId: '',
  });

  useEffect(() => {
    api.get('/auth/employees/assignable').then((r) => setManagers(r.data || [])).catch(() => {});
    api.get('/fit/departments').then((r) => setDepartments(r.data || [])).catch(() => {});
    api.get('/roles').then((r) => setRoles((r.data || []).filter((x) => x.isActive !== false))).catch(() => {});
    // Dropdown sources for the HR section (shared owner master options; reachable by
    // both Super Admin and Company Owner). Failures degrade to an empty list.
    ['city', 'department', 'designation'].forEach((k) =>
      api.get(`/owner/masters/${k}/options`).then((r) => setOpts((o) => ({ ...o, [k]: r.data }))).catch(() => {}));
    if (editing) {
      api.get(`/auth/employees/${id}`).then((r) => {
        const e = r.data;
        setForm({
          name: e.name, email: e.email, phone: e.phone || '', password: '',
          employeeTypes: e.employeeTypes?.length ? e.employeeTypes : (e.employeeType ? [e.employeeType] : ['DOMESTIC']),
          isActive: e.isActive !== false, hr: e.hr || {},
          reportsTo: e.reportsTo?._id || e.reportsTo || '',
          designation: e.designation || 'EMPLOYEE',
          departmentId: e.departmentId?._id || e.departmentId || '',
          roleId: e.roleId?._id || e.roleId || '',   // RBAC: restore assigned role
        });
      });
    }
  }, [id]);

  const setHr = (k) => (v) => setForm((f) => ({ ...f, hr: { ...f.hr, [k]: v } }));
  const hr = form.hr || {};

  const toggle = (field, val) => setForm((f) => ({
    ...f, [field]: f[field].includes(val) ? f[field].filter((x) => x !== val) : [...f[field], val],
  }));

  const save = async () => {
    setError('');
    if (!form.name.trim()) return setError('Full name is required.');
    if (!form.email.trim()) return setError('Email is required.');
    if (!editing && !form.password) return setError('A password is required for a new employee.');
    if (!form.roleId) return setError('Please assign a role — it determines this employee’s permissions.');
    try {
      if (editing) await api.put(`/auth/employees/${id}`, form);
      else await api.post('/auth/employees', form);
      nav(`${base}/admin/employees`);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save the employee.');
    }
  };

  return (
    <div className="w-full">
      <PageHeader eyebrow="Administration" title={editing ? 'Edit employee' : 'Create employee'} />

      {error && <div className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</div>}

      <Card title="Employee details" className="mb-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
          <Field label={editing ? 'New password (leave blank to keep)' : 'Password'}>
            <PasswordInput  value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </Field>
          <Field label="Employee type (can be both)">
            <div className="flex gap-2">
              {['DOMESTIC', 'INTERNATIONAL'].map((t) => (
                <button key={t} type="button" onClick={() => toggle('employeeTypes', t)}
                  className={`flex-1 rounded-lg border px-3 py-2 text-sm font-medium transition ${
                    form.employeeTypes.includes(t)
                      ? 'border-brand bg-brand text-white'
                      : 'border-line bg-white text-ink-soft hover:bg-canvas'
                  }`}>
                  {t === 'DOMESTIC' ? 'Domestic' : 'International'}
                </button>
              ))}
            </div>
          </Field>
          <Field label="Designation">
            <Select value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })}>
              <option value="EMPLOYEE">Employee</option>
              <option value="MANAGER">Manager</option>
            </Select>
          </Field>
          <Field label="Department">
            <Select value={form.departmentId || ''} onChange={(e) => setForm({ ...form, departmentId: e.target.value })}>
              <option value="">— None —</option>
              {departments.map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}
            </Select>
          </Field>
          <Field label="Report to (manager)">
            <Select value={form.reportsTo || ''} onChange={(e) => setForm({ ...form, reportsTo: e.target.value })}>
              <option value="">— None (top level) —</option>
              {managers.filter((m) => String(m._id) !== String(id) && m.designation === 'MANAGER').map((m) => (
                <option key={m._id} value={m._id}>{m.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Account status">
            <Select value={form.isActive ? 'active' : 'inactive'} onChange={(e) => setForm({ ...form, isActive: e.target.value === 'active' })}>
              <option value="active">Active — can log in</option>
              <option value="inactive">Inactive — login blocked</option>
            </Select>
          </Field>
          {/* RBAC: the assigned role determines all module/menu/service permissions. */}
          <Field label="Role (permissions)">
            <Select value={form.roleId || ''} onChange={(e) => setForm({ ...form, roleId: e.target.value })}>
              <option value="">— Select a role —</option>
              {roles.map((r) => <option key={r._id} value={r._id}>{r.name}</option>)}
            </Select>
          </Field>
        </div>
        <p className="mt-2 text-xs text-ink-muted">Permissions (module access, menu rights and service booking) come from the assigned role. Manage roles under Administration → Roles.</p>
      </Card>

      {/* HR / personal details — the same field set as the Company Owner HR employee form (req #3). */}
      <Card title="HR / Personal details" className="mb-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Address"><Input value={hr.address || ''} onChange={(e) => setHr('address')(e.target.value)} /></Field></div>
          <Field label="City">
            <Select value={hr.city || ''} onChange={(e) => setHr('city')(e.target.value)}>
              <option value="">Select city…</option>
              {opts.city.map((o) => <option key={o.value} value={o.label}>{o.label}</option>)}
            </Select>
          </Field>
          <Field label="Mobile"><Input value={hr.mobile || ''} onChange={(e) => setHr('mobile')(e.target.value)} /></Field>
          <Field label="Birth date"><Input type="date" value={hr.birthDate || ''} onChange={(e) => setHr('birthDate')(e.target.value)} /></Field>
          <Field label="Anniversary date"><Input type="date" value={hr.anniversaryDate || ''} onChange={(e) => setHr('anniversaryDate')(e.target.value)} /></Field>
          <Field label="Department">
            <Select value={hr.department || ''} onChange={(e) => setHr('department')(e.target.value)}>
              <option value="">Select department…</option>
              {opts.department.map((o) => <option key={o.value} value={o.label}>{o.label}</option>)}
            </Select>
          </Field>
          <Field label="Designation">
            <Select value={hr.designation || ''} onChange={(e) => setHr('designation')(e.target.value)}>
              <option value="">Select designation…</option>
              {opts.designation.map((o) => <option key={o.value} value={o.label}>{o.label}</option>)}
            </Select>
          </Field>
          <Field label="Join date"><Input type="date" value={hr.joinDate || ''} onChange={(e) => setHr('joinDate')(e.target.value)} /></Field>
          <Field label="Resign date"><Input type="date" value={hr.resignDate || ''} onChange={(e) => setHr('resignDate')(e.target.value)} /></Field>
          <Field label="Licence"><Input value={hr.license || ''} onChange={(e) => setHr('license')(e.target.value)} /></Field>
          <Field label="Licence date"><Input type="date" value={hr.licenseDate || ''} onChange={(e) => setHr('licenseDate')(e.target.value)} /></Field>
          <Field label="Badge"><Input value={hr.badge || ''} onChange={(e) => setHr('badge')(e.target.value)} /></Field>
          <Field label="Badge date"><Input type="date" value={hr.badgeDate || ''} onChange={(e) => setHr('badgeDate')(e.target.value)} /></Field>
          <Field label="Basic salary"><Input type="number" value={hr.basicSalary ?? ''} onChange={(e) => setHr('basicSalary')(e.target.value)} /></Field>
          <Field label="Opening leave"><Input type="number" value={hr.opLeave ?? ''} onChange={(e) => setHr('opLeave')(e.target.value)} /></Field>
          <Field label="RBI authority">
            <Select value={hr.rbiAuthority ? 'yes' : 'no'} onChange={(e) => setHr('rbiAuthority')(e.target.value === 'yes')}>
              <option value="no">No</option><option value="yes">Yes</option>
            </Select>
          </Field>
          <Field label="Sign — Amadeus"><Input value={hr.signAmadeus || ''} onChange={(e) => setHr('signAmadeus')(e.target.value)} /></Field>
          <Field label="Sign — Galileo"><Input value={hr.signGalileo || ''} onChange={(e) => setHr('signGalileo')(e.target.value)} /></Field>
          <Field label="Sign — Abacus"><Input value={hr.signAbacus || ''} onChange={(e) => setHr('signAbacus')(e.target.value)} /></Field>
          <Field label="Bank"><Input value={hr.bank || ''} onChange={(e) => setHr('bank')(e.target.value)} /></Field>
          <Field label="KYC date"><Input type="date" value={hr.kycDate || ''} onChange={(e) => setHr('kycDate')(e.target.value)} /></Field>
        </div>
      </Card>

      <div className="flex gap-2">
        <button onClick={save} className="btn-primary">{editing ? 'Save changes' : 'Create employee'}</button>
        <button onClick={() => nav(`${base}/admin/employees`)} className="btn-ghost">Cancel</button>
      </div>
    </div>
  );
}
