import axios from 'axios';
import { toastBus } from '../components/ui/Toast.jsx';

// Methods that change data — only these raise success/error toasts.
// GET and other background reads never notify (requirement).
const MUTATING = ['post', 'put', 'patch', 'delete'];
const SUCCESS_DEFAULT = { post: 'Saved successfully', put: 'Updated successfully', patch: 'Updated successfully', delete: 'Deleted successfully' };

// Whether a request may raise notifications. Skips: non-mutating methods (GET/background),
// auth flows, file downloads/previews (blob), and any call that opts out with `noToast`.
const toastable = (cfg = {}) => {
  if (!cfg || cfg.noToast) return false;
  if (!MUTATING.includes((cfg.method || 'get').toLowerCase())) return false;
  const url = (cfg.url || '').toLowerCase();
  if (url.includes('/auth/')) return false;
  if (cfg.responseType === 'blob') return false;
  return true;
};

// Use environment variable for API URL
// In development: uses proxy (/api)
// In production: uses full URL (https://apitravel360.salexo.co.in)
const baseURL = import.meta.env.VITE_API_URL 
  ? `${import.meta.env.VITE_API_URL}/api`
  : '/api';

console.log('🔗 API Base URL:', baseURL);

const api = axios.create({ baseURL });

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (r) => {
    // Success toast after a successful create/update/delete (never on GET reads).
    try {
      const cfg = r.config || {};
      if (toastable(cfg) && cfg.successMessage !== false) {
        const method = (cfg.method || 'get').toLowerCase();
        const msg = cfg.successMessage || r.data?.message || SUCCESS_DEFAULT[method];
        if (msg) toastBus.success(msg);
      }
    } catch { /* never let notifications break a response */ }
    return r;
  },
  (err) => {
    if (err.response?.status === 401) {
      localStorage.removeItem('token');
      if (!location.pathname.startsWith('/login')) location.href = '/login/employee';
    } else {
      // Meaningful error toast after a failed MUTATION (failed GET/background never notify).
      try {
        const cfg = err.config || {};
        if (toastable(cfg) && cfg.errorMessage !== false && !axios.isCancel?.(err)) {
          const msg = cfg.errorMessage || err.response?.data?.message || err.message || 'Something went wrong';
          toastBus.error(msg);
        }
      } catch { /* noop */ }
    }
    return Promise.reject(err);
  }
);

export default api;
