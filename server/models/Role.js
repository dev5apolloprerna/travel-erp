import mongoose from 'mongoose';

// Centralized permission Role (RBAC). Holds the SAME permission shapes as the User model so an
// employee can be assigned a role instead of configuring permissions individually.
// This is a PERMISSION role — separate from the system role (SUPER_ADMIN/COMPANY_OWNER/EMPLOYEE),
// from Designation (Manager/Employee) and from the reporting hierarchy.
const roleSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    isActive: { type: Boolean, default: true },
    // per-menu action matrix: { [menuKey]: ['SELECT','READ','CREATE','EDIT','DELETE','EXPORT','IMPORT'] }
    permissions: { type: mongoose.Schema.Types.Mixed, default: {} },
    // derived menu visibility (kept in sync from permissions, like User)
    menus: { type: [String], default: [] },
    modules: { type: [String], enum: ['RETAIL', 'B2B', 'FIT'], default: [] },
    services: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Service' }],
    organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

// Keep `menus` (visibility) in sync with the action matrix — a menu is visible when it has ≥1 action.
roleSchema.pre('save', function (next) {
  if (this.permissions && typeof this.permissions === 'object' && Object.keys(this.permissions).length) {
    this.menus = Object.keys(this.permissions).filter((k) => Array.isArray(this.permissions[k]) && this.permissions[k].length > 0);
  }
  next();
});

export default mongoose.model('Role', roleSchema);
