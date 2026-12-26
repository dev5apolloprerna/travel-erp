import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { ROLES } from '../models/User.js';

// RBAC: when an employee has an assigned permission Role, their EFFECTIVE permissions come from
// that Role (single source of truth). Overlays menus/permissions/modules/services in-memory only
// (never saved). Employees without a role keep their own stored permissions (backward compatible).
export const applyRolePermissions = async (user) => {
  if (!user || !user.roleId) return user;
  // Lazy import to avoid any load-order coupling.
  const Role = (await import('../models/Role.js')).default;
  const role = await Role.findById(user.roleId).populate('services', 'name type');
  if (role && role.isActive !== false) {
    user.menus = role.menus || [];
    user.permissions = role.permissions || {};
    user.modules = role.modules || [];
    user.services = role.services || [];
  }
  return user;
};

export const protect = async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ message: 'Not authorized, no token' });

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id).select('-passwordHash');
    if (!user || !user.isActive) return res.status(401).json({ message: 'User not found or inactive' });

    await applyRolePermissions(user);   // RBAC: effective permissions from the assigned role
    req.user = user;
    // Organization context for the 3-layer structure (Phase 1).
    req.orgId = user.organizationId || null;
    next();
  } catch (err) {
    return res.status(401).json({ message: 'Not authorized, token failed' });
  }
};

// Server-side tenant isolation helper. Mutates/returns a Mongo filter so a query
// only sees the caller's organization. SUPER_ADMIN is unrestricted (sees all),
// which keeps every existing Super Admin flow unchanged. Users with no org set
// (legacy rows before backfill) are also left unrestricted to avoid breakage.
export const scopeToOrg = (filter = {}, req) => {
  if (!req?.user) return filter;
  if (req.user.role === ROLES.SUPER_ADMIN) return filter;
  if (!req.user.organizationId) return filter;
  return { ...filter, organizationId: req.user.organizationId };
};

// Assert a fetched document belongs to the caller's org (defense against ID tampering).
// Returns true if access is allowed.
export const ownsOrg = (doc, req) => {
  if (!doc) return false;
  if (!req?.user || req.user.role === ROLES.SUPER_ADMIN) return true;
  if (!req.user.organizationId) return true;                 // legacy/unset — don't block
  if (!doc.organizationId) return true;                      // legacy record — don't block
  return String(doc.organizationId) === String(req.user.organizationId);
};

// role-based guard: allow(ROLES.EMPLOYEE, ROLES.SUPER_ADMIN)
export const allow = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res.status(403).json({ message: 'Forbidden: insufficient role' });
  }
  next();
};

/**
 * req #9: per-menu action permission check (Select/Read/Create/Edit/Delete/Export/Import).
 * Enforced on the BACKEND so permissions can't be bypassed by hitting the URL/API directly.
 *   - SUPER_ADMIN and legacy 'ALL' users: full access.
 *   - COMPANY_OWNER: broad access, but NEVER delete (req #8) — invoice cancel is Super-Admin-only.
 *   - EMPLOYEE: governed by their stored `permissions` matrix; legacy employees that only have
 *     the old `menus` list fall back to full access on a granted menu (preserves prior behaviour).
 */
export const hasPermission = (user, menuKey, action) => {
  if (!user) return false;
  if (user.role === ROLES.SUPER_ADMIN) return true;
  if ((user.menus || []).includes('ALL')) return true;
  if (user.role === ROLES.COMPANY_OWNER) return action !== 'DELETE';
  const perms = user.permissions && typeof user.permissions === 'object' ? user.permissions : null;
  if (perms && Array.isArray(perms[menuKey])) return perms[menuKey].includes(action);
  // Legacy fallback: before the matrix existed, having a menu implied full rights in it.
  if ((user.menus || []).includes(menuKey)) return true;
  return false;
};

export const can = (menuKey, action) => (req, res, next) => {
  if (hasPermission(req.user, menuKey, action)) return next();
  return res.status(403).json({ message: `Forbidden: you lack '${action}' permission for this menu.` });
};

/**
 * Employee hierarchy (Main Admin → Manager → Employee).
 * Returns the set of user ids whose work the given user may SEE/manage:
 *   - SUPER_ADMIN / COMPANY_OWNER: null  → "everyone" (no restriction).
 *   - EMPLOYEE: [self, ...all recursive subordinates via reportsTo] within the same org.
 * Breadth-first walk with a visited guard, so circular links can never loop forever.
 */
export const subordinateUserIds = async (user) => {
  if (!user) return [];
  if (user.role === ROLES.SUPER_ADMIN || user.role === ROLES.COMPANY_OWNER) return null;
  const orgFilter = user.organizationId ? { organizationId: user.organizationId } : {};
  const seen = new Set([String(user._id)]);
  let frontier = [user._id];
  while (frontier.length) {
    const kids = await User.find({ ...orgFilter, reportsTo: { $in: frontier } }).select('_id').lean();
    const next = [];
    for (const k of kids) {
      const id = String(k._id);
      if (!seen.has(id)) { seen.add(id); next.push(k._id); }
    }
    frontier = next;
  }
  return [...seen];
};

// An "authorized manager" may edit orders even after invoice generation (req).
// True for SUPER_ADMIN, COMPANY_OWNER, or any EMPLOYEE whose DESIGNATION is MANAGER (req #3:
// designation controls the Manager-vs-Employee order-editing rules).
export const isManagerUser = async (user) => {
  if (!user) return false;
  if (user.role === ROLES.SUPER_ADMIN || user.role === ROLES.COMPANY_OWNER) return true;
  return user.designation === 'MANAGER';
};
