// Shared order access-control helpers for the employee hierarchy + assignment rules.
// Used by both retail and B2B order controllers so the rules are enforced identically.
import User, { ROLES } from '../models/User.js';
import Organization from '../models/Organization.js';
import { subordinateUserIds, isManagerUser } from '../middleware/auth.js';

/**
 * A Mongo filter fragment limiting which orders a user may SEE.
 *   - Admin/Owner: {} (everything within their org scope, applied separately).
 *   - Employee: orders assigned to them or a subordinate, OR created by them/a subordinate.
 * Returns { filter, visibleIds } — visibleIds is null for unrestricted callers.
 */
export const orderVisibility = async (req) => {
  const ids = await subordinateUserIds(req.user);           // null = unrestricted
  if (ids === null) return { filter: {}, visibleIds: null };
  return {
    filter: { $or: [{ assignedEmployee: { $in: ids } }, { createdBy: { $in: ids } }] },
    visibleIds: ids,
  };
};

// Whether a single already-loaded order is visible to the caller.
export const canSeeOrder = async (order, req) => {
  const ids = await subordinateUserIds(req.user);
  if (ids === null) return true;
  const set = new Set(ids.map(String));
  return set.has(String(order.assignedEmployee || '')) || set.has(String(order.createdBy || ''));
};

/**
 * Validate & resolve the employee an order is assigned to.
 * - Omitted → defaults to the caller (so an employee's own orders stay visible to them).
 * - Must be an active employee within the caller's org AND within the caller's visible set
 *   (an employee can only assign to themselves or a subordinate; admins/owners to anyone in org).
 * Returns { ok, value, message }.
 */
export const resolveAssignedEmployee = async (req, requestedId) => {
  if (!requestedId) {
    const fallback = req.user.role === ROLES.EMPLOYEE ? req.user._id : null;
    return { ok: true, value: fallback };
  }
  const emp = await User.findById(requestedId);
  if (!emp || emp.role !== ROLES.EMPLOYEE || emp.isActive === false) {
    return { ok: false, message: 'Assigned employee is invalid or inactive.' };
  }
  if (req.user.organizationId && String(emp.organizationId || '') !== String(req.user.organizationId)) {
    return { ok: false, message: 'Assigned employee belongs to another organization.' };
  }
  const ids = await subordinateUserIds(req.user);
  if (ids !== null && !ids.map(String).includes(String(emp._id))) {
    return { ok: false, message: 'You can only assign orders to yourself or your subordinates.' };
  }
  return { ok: true, value: emp._id };
};

/**
 * Validate & resolve the Company Master (Organization) selected on an order.
 * Must be an Organization the caller is authorized for (their own org, or any for admins).
 * Returns { ok, value, message }. Empty/omitted clears it (value null).
 */
export const resolveCompanyMaster = async (req, companyMasterId) => {
  if (!companyMasterId) return { ok: true, value: null };
  const org = await Organization.findById(companyMasterId);
  if (!org || org.isActive === false) return { ok: false, message: 'Selected company (master) is invalid.' };
  // Authorized when: Super Admin (any), caller has no org (legacy), the org IS the caller's org,
  // or it is a company under the caller's org (parentId).
  const uOrg = req.user.organizationId ? String(req.user.organizationId) : null;
  const allowed = req.user.role === ROLES.SUPER_ADMIN || !uOrg
    || String(org._id) === uOrg || String(org.parentId || '') === uOrg;
  if (!allowed) return { ok: false, message: 'You are not authorized to use the selected company (master).' };
  return { ok: true, value: org._id };
};

/**
 * Build a Mongo filter fragment from order-list query params (req #3):
 *   fromDate / toDate  → inclusive createdAt range (toDate covers the whole day).
 *   service            → matches any service line's serviceType (case-insensitive).
 * All optional and combinable; returns {} when none supplied.
 */
export const orderListFilters = (query = {}) => {
  const f = {};
  const { fromDate, toDate, service } = query;
  if (fromDate || toDate) {
    f.createdAt = {};
    if (fromDate) { const d = new Date(fromDate); if (!isNaN(d)) f.createdAt.$gte = d; }
    if (toDate) { const d = new Date(toDate); if (!isNaN(d)) { d.setHours(23, 59, 59, 999); f.createdAt.$lte = d; } }
    if (!Object.keys(f.createdAt).length) delete f.createdAt;
  }
  if (service) f['services.serviceType'] = new RegExp(`^${String(service).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
  return f;
};

export { isManagerUser };
