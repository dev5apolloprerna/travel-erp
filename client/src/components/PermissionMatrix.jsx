import { Card } from './ui';
import { MENU } from '../menuConfig';

// Reusable permission editor: Module access + per-menu action matrix + service booking rights.
// Used by the Role master (and historically the employee form). Controlled via
//   value = { modules:[], permissions:{ [menuKey]: ['READ',...] }, services:[ids] }
//   onChange(nextValue)
export const MODULES = ['RETAIL', 'B2B', 'FIT'];
export const MENU_KEYS = MENU.flatMap((g) => g.items).filter((i) => i.key !== 'dashboard');
export const ACTIONS = ['SELECT', 'READ', 'CREATE', 'EDIT', 'DELETE', 'EXPORT', 'IMPORT'];

export default function PermissionMatrix({ value, onChange, services = [] }) {
  const v = { modules: [], permissions: {}, services: [], ...value };
  const patch = (p) => onChange({ ...v, ...p });

  const toggleIn = (field, val) => patch({ [field]: v[field].includes(val) ? v[field].filter((x) => x !== val) : [...v[field], val] });
  const allSelected = (field, all) => all.length > 0 && all.every((x) => v[field].includes(x));
  const toggleAll = (field, all) => patch({ [field]: all.every((x) => v[field].includes(x)) ? [] : [...all] });

  const hasAction = (key, a) => (v.permissions[key] || []).includes(a);
  const toggleAction = (key, a) => {
    const cur = v.permissions[key] || [];
    const next = cur.includes(a) ? cur.filter((x) => x !== a) : [...cur, a];
    const permissions = { ...v.permissions };
    if (next.length) permissions[key] = next; else delete permissions[key];
    patch({ permissions });
  };
  const toggleMenuRow = (key) => {
    const all = ACTIONS.every((a) => (v.permissions[key] || []).includes(a));
    const permissions = { ...v.permissions };
    if (all) delete permissions[key]; else permissions[key] = [...ACTIONS];
    patch({ permissions });
  };
  const toggleActionColumn = (a) => {
    const everyOn = MENU_KEYS.every((it) => (v.permissions[it.key] || []).includes(a));
    const permissions = { ...v.permissions };
    MENU_KEYS.forEach((it) => {
      const cur = permissions[it.key] || [];
      const next = everyOn ? cur.filter((x) => x !== a) : (cur.includes(a) ? cur : [...cur, a]);
      if (next.length) permissions[it.key] = next; else delete permissions[it.key];
    });
    patch({ permissions });
  };
  const grantAll = () => patch({ permissions: Object.fromEntries(MENU_KEYS.map((it) => [it.key, [...ACTIONS]])) });
  const clearAll = () => patch({ permissions: {} });

  return (
    <>
      <Card title="Module / client-type access" className="mb-4">
        <label className="mb-3 flex items-center gap-2 border-b border-line pb-2 text-sm font-semibold text-ink">
          <input type="checkbox" checked={allSelected('modules', MODULES)} onChange={() => toggleAll('modules', MODULES)} /> Select all modules
        </label>
        <div className="flex flex-wrap gap-2">
          {MODULES.map((m) => (
            <button key={m} type="button" onClick={() => toggleIn('modules', m)}
              className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition ${v.modules.includes(m) ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink-soft hover:bg-canvas'}`}>{m}</button>
          ))}
        </div>
      </Card>

      <Card title="Menu permissions" className="mb-4">
        <div className="mb-3 flex flex-wrap gap-2 border-b border-line pb-2">
          <button type="button" onClick={grantAll} className="btn-ghost btn-sm">Grant all</button>
          <button type="button" onClick={clearAll} className="btn-ghost btn-sm">Clear all</button>
        </div>
        <div className="-mx-1 overflow-x-auto">
          <table className="w-full min-w-[680px] px-1 text-sm">
            <thead>
              <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-muted">
                <th className="py-2 pr-2 font-semibold">Menu</th>
                <th className="px-1 py-2 text-center font-semibold">All</th>
                {ACTIONS.map((a) => (
                  <th key={a} className="px-1 py-2 text-center font-semibold">
                    <button type="button" onClick={() => toggleActionColumn(a)} className="hover:text-brand" title={`Toggle ${a} for all menus`}>
                      {a.charAt(0) + a.slice(1).toLowerCase()}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {MENU_KEYS.map((it) => (
                <tr key={it.key} className="border-b border-subtle">
                  <td className="py-1.5 pr-2 text-ink-soft">{it.label}</td>
                  <td className="px-1 py-1.5 text-center">
                    <input type="checkbox" checked={ACTIONS.every((a) => hasAction(it.key, a))} onChange={() => toggleMenuRow(it.key)} />
                  </td>
                  {ACTIONS.map((a) => (
                    <td key={a} className="px-1 py-1.5 text-center">
                      <input type="checkbox" checked={hasAction(it.key, a)} onChange={() => toggleAction(it.key, a)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-ink-muted">A menu is visible when it has at least one action granted. Permissions are enforced on the server.</p>
      </Card>

      <Card title="Service booking rights" className="mb-4">
        {services.length > 0 && (
          <label className="mb-3 flex items-center gap-2 border-b border-line pb-2 text-sm font-semibold text-ink">
            <input type="checkbox" checked={allSelected('services', services.map((s) => s._id))} onChange={() => toggleAll('services', services.map((s) => s._id))} /> Select all services
          </label>
        )}
        <div className="grid gap-2 sm:grid-cols-3">
          {services.map((s) => (
            <label key={s._id} className="flex items-center gap-2 text-sm text-ink-soft">
              <input type="checkbox" checked={v.services.includes(s._id)} onChange={() => toggleIn('services', s._id)} />
              {s.name} <span className="text-xs text-ink-muted">({s.type === 'DOMESTIC' ? 'Dom' : 'Intl'} · GST {s.gstPercent ?? 0}%)</span>
            </label>
          ))}
          {services.length === 0 && <p className="text-sm text-ink-muted">No services yet — add them in Service Master first.</p>}
        </div>
      </Card>
    </>
  );
}
