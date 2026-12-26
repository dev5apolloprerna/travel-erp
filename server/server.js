import express from 'express';
// Forward rejected promises from async route handlers to the Express error handler.
// Without this, any throw inside an async controller leaves the response unsent and the
// request hangs forever ("Pending"), e.g. order creation stuck on "Saving…". Must be
// imported before the routes are registered.
import 'express-async-errors';
import cors from 'cors';
import dotenv from 'dotenv';
import { connectDB } from './config/db.js';
import { notFound, errorHandler } from './middleware/error.js';
import path from 'path';
import { fileURLToPath } from 'url';
import authRoutes from './routes/authRoutes.js';
import roleRoutes from './routes/roleRoutes.js';
import retailRoutes from './routes/retailRoutes.js';
import b2bRoutes from './routes/b2bRoutes.js';
import fitRoutes from './routes/fitRoutes.js';
import serviceRoutes from './routes/serviceRoutes.js';
import settingsRoutes from './routes/settingsRoutes.js';
import invoiceRoutes from './routes/invoiceRoutes.js';
import hrRoutes from './routes/hrRoutes.js';
import cmsRoutes from './routes/cmsRoutes.js';
import publicRoutes from './routes/publicRoutes.js';
import ownerRoutes from './routes/ownerRoutes.js';
import organizationRoutes from './routes/organizationRoutes.js';
import supplierInvoiceRoutes from './routes/supplierInvoiceRoutes.js';
import activityLogRoutes from './routes/activityLogRoutes.js';
import websiteCustomerRoutes from './routes/websiteCustomerRoutes.js';
import reportRoutes from './routes/reportRoutes.js';

import { stripeWebhook, razorpayWebhook } from './controllers/websiteBookingController.js';
import payglocalTestRoutes from './routes/payglocalTestRoutes.js';
import { payglocalCallback, payglocalWebhook, razorpayWebhook } from './controllers/websiteBookingController.js';

// Load environment variables
dotenv.config();

console.log('='.repeat(50));
console.log('🚀 STARTING SERVER...');
console.log('='.repeat(50));
console.log('📅 Time:', new Date().toISOString());
console.log('🌍 Environment:', process.env.NODE_ENV || 'development');
console.log('🔧 Node Version:', process.version);
console.log('='.repeat(50));

const app = express();

// Behind a reverse proxy (cPanel/nginx/LiteSpeed) — trust X-Forwarded-* so protocol/host are correct.
app.set('trust proxy', true);

// ---- CORS ----------------------------------------------------------------
// IMPORTANT ORDER: the PUBLIC website API (/api/public/*, incl. /api/public/customer) is a SEPARATE
// site and must be open to ANY origin. It is registered FIRST so its permissive pre-flight handling
// wins. Previously the restrictive global CORS ran first and answered the OPTIONS pre-flight WITHOUT
// an Access-Control-Allow-Origin header whenever the website origin (e.g. the Vercel domain) was not
// in CLIENT_URL — which is exactly what broke /api/public/bookings/:id/confirm from the website.
const publicCors = cors({
  origin: true,                                   // reflect the caller's origin (open to all)
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
});
app.use('/api/public', publicCors);
app.options('/api/public/*', publicCors);         // always answer the pre-flight for every public route
console.log('✅ Public API (/api/public/*) open to all origins');

// The ERP admin app (every OTHER /api route) stays restricted to the configured origins.

const allowedOrigins = process.env.CLIENT_URL
  ? process.env.CLIENT_URL.split(',').map((url) => url.trim())
  : ['*'];

const corsOptions = {
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);                 // Postman / mobile / same-origin
    if (allowedOrigins.includes('*')) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    console.warn('⚠️  CORS blocked:', origin);
    callback(null, false);

const allowedOrigins = process.env.CLIENT_URL
  ? process.env.CLIENT_URL.split(',').map((url) => url.trim())
  : ['*'];

const corsOptions = {
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);                 // Postman / mobile / same-origin
    if (allowedOrigins.includes('*')) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    console.warn('⚠️  CORS blocked:', origin);
    callback(null, false);

// const allowedOrigins = process.env.CLIENT_URL
//   ? process.env.CLIENT_URL.split(',').map((url) => url.trim())
//   : ['*'];


// const corsOptions = {
//   origin: function (origin, callback) {
//     if (!origin) return callback(null, true);                 // Postman / mobile / same-origin
//     if (allowedOrigins.includes('*')) return callback(null, true);
//     if (allowedOrigins.includes(origin)) return callback(null, true);
//     console.warn('⚠️  CORS blocked:', origin);
//     callback(null, false);
//   },
//   credentials: true,
//   methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
//   allowedHeaders: ['Content-Type', 'Authorization'],
// };

const allowedOrigins = (process.env.CLIENT_URL || '')
  .split(',')
  .map(url => url.trim().replace(/\/$/, ''))
  .filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {

    console.log('[CORS DEBUG] Request Origin:', JSON.stringify(origin));
    console.log('[CORS DEBUG] CLIENT_URL:', JSON.stringify(process.env.CLIENT_URL));
    console.log('[CORS DEBUG] Allowed Origins:', JSON.stringify(allowedOrigins));

    if (!origin || allowedOrigins.includes(origin)) {
      console.log('[CORS DEBUG] ALLOWED');
      return callback(null, true);
    }

    console.warn('[CORS DEBUG] BLOCKED:', origin);
    return callback(null, false);

  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};

app.use(cors(corsOptions));
console.log('✅ CORS enabled; admin origins:', allowedOrigins);

// Payment webhooks need the RAW body to verify their signatures,
// so they are mounted before the JSON parser.
// PayGlocal sends text/plain or application/json; accept both as raw for signature checks.
// PayGlocal posts the result (x-gl-token) here after payment, then we redirect the browser.
// Some flows send the customer's browser back with a GET (token in the query), so accept both.
app.post('/api/public/payment/payglocal/callback', express.raw({ type: '*/*' }), payglocalCallback);
app.get('/api/public/payment/payglocal/callback', payglocalCallback);
app.post('/api/public/webhooks/payglocal', express.raw({ type: '*/*' }), payglocalWebhook);
app.post('/api/public/webhooks/razorpay', express.raw({ type: 'application/json' }), razorpayWebhook);
console.log('  ✓ /api/public/payment/payglocal/callback + /webhooks/payglocal + /webhooks/razorpay (raw body)');

// Body parser
app.use(express.json());
console.log('✅ JSON body parser enabled');
// PayGlocal UAT Testing Page
app.use('/payglocal-test', payglocalTestRoutes);

// Serve uploaded documents (customer/company/FIT docs, salary slips)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
console.log('✅ Static uploads served at /uploads');

// Request logging middleware (for debugging)
app.use((req, res, next) => {
  const timestamp = new Date().toISOString();
  console.log(`📝 [${timestamp}] ${req.method} ${req.path}`);
  next();
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    time: new Date(),
    uptime: process.uptime(),
    memory: process.memoryUsage()
  });
});

// API Routes
console.log('📍 Registering API routes...');
app.use('/api/auth', authRoutes);
console.log('  ✓ /api/auth');
app.use('/api/roles', roleRoutes);
console.log('  ✓ /api/roles');
app.use('/api/retail', retailRoutes);
console.log('  ✓ /api/retail');
app.use('/api/b2b', b2bRoutes);
console.log('  ✓ /api/b2b');
app.use('/api/fit', fitRoutes);
console.log('  ✓ /api/fit');
app.use('/api/services', serviceRoutes);
console.log('  ✓ /api/services');
app.use('/api/settings', settingsRoutes);
console.log('  ✓ /api/settings');
app.use('/api/invoices', invoiceRoutes);
console.log('  ✓ /api/invoices');
app.use('/api/hr', hrRoutes);
console.log('  ✓ /api/hr');
app.use('/api/cms', cmsRoutes);
console.log('  ✓ /api/cms');
app.use('/api/public', publicRoutes);
console.log('  ✓ /api/public (website API, no auth)');
app.use('/api/owner', ownerRoutes);
app.use('/api/org', organizationRoutes);
console.log('  ✓ /api/org (organizations / main companies)');
app.use('/api/supplier-invoices', supplierInvoiceRoutes);
console.log('  ✓ /api/supplier-invoices (Main Company -> 360 invoices)');
app.use('/api/activity-logs', activityLogRoutes);
console.log('  ✓ /api/activity-logs (activity/audit log)');
app.use('/api/public/customer', websiteCustomerRoutes);
console.log('  ✓ /api/public/customer (website customer auth)');
app.use('/api/reports', reportRoutes);
console.log('  ✓ /api/reports (Reports module — Super Admin only, v60)');
console.log('  ✓ /api/owner (company owner masters)');

// Error handling
app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 5000;

// Async initialization function
async function startServer() {
  try {
    // Connect to database first
    await connectDB();
    
    // Start server after successful DB connection
    const server = app.listen(PORT, () => {
      console.log('='.repeat(50));
      console.log('✅ SERVER RUNNING SUCCESSFULLY!');
      console.log('='.repeat(50));
      console.log(`🌐 API URL: http://localhost:${PORT}`);
      console.log(`📊 Health Check: http://localhost:${PORT}/api/health`);
      console.log('='.repeat(50));
      console.log('💡 Server is ready to accept requests');
      console.log('='.repeat(50));
    });

    // Handle server errors
    server.on('error', (error) => {
      console.error('='.repeat(50));
      console.error('❌ SERVER ERROR:');
      console.error('='.repeat(50));
      console.error(error);
      console.error('='.repeat(50));
      process.exit(1);
    });

    // Graceful shutdown
    process.on('SIGTERM', () => {
      console.log('⚠️  SIGTERM received. Shutting down gracefully...');
      server.close(() => {
        console.log('✅ Server closed');
        process.exit(0);
      });
    });

    process.on('SIGINT', () => {
      console.log('\n⚠️  SIGINT received. Shutting down gracefully...');
      server.close(() => {
        console.log('✅ Server closed');
        process.exit(0);
      });
    });
  } catch (error) {
    console.error('='.repeat(50));
    console.error('❌ FATAL ERROR: Failed to start server');
    console.error('='.repeat(50));
    console.error('Error details:', error);
    console.error('='.repeat(50));
    process.exit(1);
  }
}

// Start the server
startServer();

// Handle unhandled promise rejections
process.on('unhandledRejection', (err) => {
  console.error('='.repeat(50));
  console.error('❌ UNHANDLED PROMISE REJECTION:');
  console.error('='.repeat(50));
  console.error('Error:', err.message);
  console.error('Stack:', err.stack);
  console.error('='.repeat(50));
});

// Handle uncaught exceptions
process.on('uncaughtException', (err) => {
  console.error('='.repeat(50));
  console.error('❌ UNCAUGHT EXCEPTION:');
  console.error('='.repeat(50));
  console.error('Error:', err.message);
  console.error('Stack:', err.stack);
  console.error('='.repeat(50));
  process.exit(1);
});
