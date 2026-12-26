import Role from '../models/Role.js';
import User from '../models/User.js';
import { scopeToOrg, ownsOrg } from '../middleware/auth.js';
import { resolveOrgId } from '../utils/orgContext.js';
import { logActivity } from '../utils/activityLog.js';

// List roles in the caller's org, each with the count of employees assigned to it.
export const listRoles = async (req, res) => {
  const roles = await Role.find(scopeToOrg({}, req)).populate('services', 'name type').sort('name');
  const out = await Promise.all(roles.map(async (r) => ({
    ...r.toObject(),
    assignedCount: await User.countDocuments({ roleId: r._id }),
  })));
  res.json(out);
};

export const getRole = async (req, res) => {
  const role = await Role.findById(req.params.id).populate('services', 'name type');
  if (!role || !ownsOrg(role, req)) return res.status(404).json({ message: 'Role not found' });
  res.json(role);
};

export const createRole = async (req, res) => {
  const { name, description, modules, permissions, services, isActive } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ message: 'Role name is required.' });
  const organizationId = await resolveOrgId(req);
  const role = await Role.create({
    name: name.trim(), description: description || '',
    modules: modules || [], permissions: permissions || {}, services: services || [],
    isActive: isActive !== undefined ? isActive : true,
    organizationId, createdBy: req.user._id,
  });
  await logActivity(req, { action: 'CREATE', module: 'Role', recordId: role._id, recordLabel: role.name, message: 'Role created' });
  res.status(201).json(role);
};

export const updateRole = async (req, res) => {
  const role = await Role.findById(req.params.id);
  if (!role || !ownsOrg(role, req)) return res.status(404).json({ message: 'Role not found' });
  const { name, description, modules, permissions, services, isActive } = req.body;
  if (name !== undefined) role.name = name;
  if (description !== undefined) role.description = description;
  if (modules !== undefined) role.modules = modules;
  if (permissions !== undefined) { role.permissions = permissions; role.markModified('permissions'); }
  if (services !== undefined) role.services = services;
  if (isActive !== undefined) role.isActive = isActive;
  await role.save();
  await logActivity(req, { action: 'UPDATE', module: 'Role', recordId: role._id, recordLabel: role.name, message: 'Role updated' });
  res.json(role);
};

export const deleteRole = async (req, res) => {
  const role = await Role.findById(req.params.id);
  if (!role || !ownsOrg(role, req)) return res.status(404).json({ message: 'Role not found' });
  // Prevent deleting a role still assigned to employees — require reassignment first.
  const count = await User.countDocuments({ roleId: role._id });
  if (count > 0) return res.status(400).json({ message: `Cannot delete — ${count} employee(s) are assigned this role. Reassign them first.` });
  await role.deleteOne();
  await logActivity(req, { action: 'DELETE', module: 'Role', recordId: role._id, recordLabel: role.name, message: 'Role deleted' });
  res.json({ message: 'Role deleted' });
};
