import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../../api/client';
import { PageHeader, Card, Field, Input, Select, Textarea } from '../../components/ui';
import PermissionMatrix from '../../components/PermissionMatrix';
import { useShellBase } from '../../hooks/useShellBase';

export default function RoleForm() {
  const { id } = useParams();
  const editing = id && id !== 'new';
  const nav = useNavigate();
  const base = useShellBase();
  const [services, setServices] = useState([]);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ name: '', description: '', isActive: true, modules: [], permissions: {}, services: [] });

  useEffect(() => {
    api.get('/services').then((r) => setServices(r.data)).catch(() => {});
    if (editing) {
      api.get(`/roles/${id}`).then((r) => {
        const e = r.data;
        setForm({
          name: e.name || '', description: e.description || '', isActive: e.isActive !== false,
          modules: e.modules || [], permissions: e.permissions || {},
          services: (e.services || []).map((s) => s._id || s),
        });
      });
    }
  }, [id]);

  const save = async () => {
    setError('');
    if (!form.name.trim()) return setError('Role name is required.');
    try {
      if (editing) await api.put(`/roles/${id}`, form);
      else await api.post('/roles', form);
      nav(`${base}/admin/roles`);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save the role.');
    }
  };

  return (
    <div className="w-full">
      <PageHeader eyebrow="Administration" title={editing ? 'Edit role' : 'Create role'} />
      {error && <div className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</div>}

      <Card title="Role details" className="mb-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Role name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Domestic Booking Executive" /></Field>
          <Field label="Status">
            <Select value={form.isActive ? 'active' : 'inactive'} onChange={(e) => setForm({ ...form, isActive: e.target.value === 'active' })}>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
          </Field>
          <div className="sm:col-span-2"><Field label="Description"><Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field></div>
        </div>
      </Card>

      <PermissionMatrix
        value={{ modules: form.modules, permissions: form.permissions, services: form.services }}
        onChange={(v) => setForm((f) => ({ ...f, ...v }))}
        services={services}
      />

      <div className="flex gap-2">
        <button onClick={save} className="btn-primary">{editing ? 'Save changes' : 'Create role'}</button>
        <button onClick={() => nav(`${base}/admin/roles`)} className="btn-ghost">Cancel</button>
      </div>
    </div>
  );
}
