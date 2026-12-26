import { Router } from 'express';
import { protect } from '../middleware/auth.js';
import { ROLES } from '../models/User.js';
import { listRoles, getRole, createRole, updateRole, deleteRole } from '../controllers/roleController.js';

const r = Router();

// Role (RBAC) management is restricted to Main Admin / Company Owner so employees can never grant
// themselves permissions. Enforced on the backend for every request, incl. direct API calls.
const adminOnly = (req, res, next) =>
  (req.user.role === ROLES.SUPER_ADMIN || req.user.role === ROLES.COMPANY_OWNER)
    ? next()
    : res.status(403).json({ message: 'Only administrators can manage roles.' });

r.use(protect, adminOnly);
r.get('/', listRoles);
r.get('/:id', getRole);
r.post('/', createRole);
r.put('/:id', updateRole);
r.delete('/:id', deleteRole);

export default r;
