import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/client';
import { PageHeader, Table, EmptyRow, Badge, RowActions } from '../../components/ui';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { useShellBase } from '../../hooks/useShellBase';

export default function RoleList() {
  const base = useShellBase();
  const confirm = useConfirm();
  const [roles, setRoles] = useState([]);
  const load = () => api.get('/roles').then((r) => setRoles(r.data));
  useEffect(() => { load(); }, []);

  const del = async (r) => {
    if (r.assignedCount > 0) return;   // guarded on the backend too
    if (!(await confirm({ title: 'Delete role', message: `Delete “${r.name}”? This cannot be undone.`, confirmText: 'Delete' }))) return;
    try { await api.delete(`/roles/${r._id}`); load(); } catch { /* error toast shown globally */ }
  };

  return (
    <div className="w-full">
      <PageHeader eyebrow="Administration" title="Roles"
        actions={<Link to={`${base}/admin/roles/new`} className="btn-primary">New role</Link>} />

      <Table head={['Role', 'Modules', 'Menus', 'Services', 'Status', 'Assigned', 'Actions']}>
        {roles.length === 0 && <EmptyRow span={7} text="No roles yet. Create one to assign permissions to employees." />}
        {roles.map((r) => (
          <tr key={r._id}>
            <td className="td font-medium text-ink">{r.name}{r.description ? <div className="text-xs text-ink-muted">{r.description}</div> : null}</td>
            <td className="td">{(r.modules || []).join(', ') || '—'}</td>
            <td className="td">{(r.menus || []).length}</td>
            <td className="td">{(r.services || []).length}</td>
            <td className="td"><Badge tone={r.isActive !== false ? 'green' : 'gray'}>{r.isActive !== false ? 'Active' : 'Inactive'}</Badge></td>
            <td className="td">{r.assignedCount || 0}</td>
            <td className="td">
              <RowActions>
                <Link to={`${base}/admin/roles/${r._id}`} className="text-brand hover:underline">Edit</Link>
                <button
                  onClick={() => del(r)}
                  disabled={r.assignedCount > 0}
                  title={r.assignedCount > 0 ? 'Reassign employees before deleting' : 'Delete role'}
                  className={`${r.assignedCount > 0 ? 'cursor-not-allowed text-ink-muted/40' : 'text-red-600 hover:underline'}`}>
                  Delete
                </button>
              </RowActions>
            </td>
          </tr>
        ))}
      </Table>
      <p className="mt-3 text-xs text-ink-muted">A role bundles module access, menu permissions and service rights. Assign it to employees in Employee Create/Edit. A role in use cannot be deleted until its employees are reassigned.</p>
    </div>
  );
}
