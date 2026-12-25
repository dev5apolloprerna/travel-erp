import { Router } from 'express';
import { fileURLToPath } from 'node:url';
import Settings from '../models/Settings.js';
import WebsiteBooking from '../models/WebsiteBooking.js';
import TourPackage from '../models/TourPackage.js';
import { createBooking } from '../controllers/websiteBookingController.js';

const r = Router();
r.use(async (req, res, next) => {
  try {
    if (process.env.ENABLE_PAYGLOCAL_TEST_PAGE !== 'true') return res.sendStatus(404);
    const s = await Settings.getSettings();
    if (!s.payglocalEnabled || s.payglocalEnvironment !== 'UAT' || String(s.payglocalApiBase).replace(/\/+$/, '') !== 'https://api.uat.payglocal.in') {
      return res.status(403).json({ message: 'Testing requires enabled PayGlocal UAT settings.' });
    }
    res.set('Cache-Control', 'no-store');
    next();
  } catch (e) { next(e); }
});
r.get('/', (req, res) => res.sendFile(fileURLToPath(new URL('../test-pages/payglocal-test.html', import.meta.url))));
r.post('/bookings', async (req, res, next) => {
  try {
    const pkg = await TourPackage.findOne({ _id: req.body.packageId, type: 'INTERNATIONAL', isActive: true });
    if (!pkg) return res.status(400).json({ message: 'Choose an active international package.' });
    await createBooking(req, res);
  } catch (e) { next(e); }
});
r.get('/bookings/:id/status', async (req, res, next) => {
  try {
    const b = await WebsiteBooking.findOne({ _id: req.params.id, gateway: 'PAYGLOCAL' }).select('bookingNo paymentStatus totalAmount currency status paidAt');
    if (!b) return res.sendStatus(404);
    res.json({ bookingNo: b.bookingNo, paymentStatus: b.paymentStatus, amount: b.totalAmount, currency: b.currency, bookingStatus: b.status, paidAt: b.paidAt });
  } catch (e) { next(e); }
});
export default r;
