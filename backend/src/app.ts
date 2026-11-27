import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import path from 'path';
import { config } from './config';
import { errorHandler } from './middleware/errorHandler';
import { notFoundHandler } from './middleware/notFoundHandler';
import { readRelease } from './utils/release';

// Import routes
import authRoutes from './modules/auth/routes';
import branchRoutes from './modules/branches/routes';
import userRoutes from './modules/users/routes';
import brandRoutes from './modules/brands/routes';
import categoryRoutes from './modules/categories/routes';
import colorRoutes from './modules/colors/routes';
import sizeRoutes from './modules/sizes/routes';
import productRoutes from './modules/products/routes';
import inventoryRoutes from './modules/inventory/routes';
import barcodeRoutes from './modules/barcodes/routes';
import posRoutes from './modules/pos/routes';
import salesRoutes from './modules/sales/routes';
import customerRoutes from './modules/customers/routes';
import loyaltyRoutes from './modules/loyalty/routes';
import paymentRoutes from './modules/payments/routes';
import expenseRoutes from './modules/expenses/routes';
import accountingRoutes from './modules/accounting/routes';
import reportRoutes from './modules/reports/routes';
import employeeRoutes from './modules/employees/routes';
import messagingRoutes from './modules/messaging/routes';
import settingsRoutes from './modules/settings/routes';
import offersRoutes from './modules/offers/routes';
import printingRoutes from './modules/printing/routes';
import vendorRoutes from './modules/vendors/routes';
import auditRoutes from './modules/audit/routes';
import voucherRoutes from './modules/vouchers/routes';
import historicalRoutes from './modules/historical/routes';
import payableRoutes from './modules/payables/routes';
import shopRoutes from './modules/shop/routes';
import dashboardRoutes from './modules/dashboard/routes';
import pendingSaleRoutes from './modules/pending-sales/routes';
import upiCreditRoutes from './modules/upi-credits/routes';
import floorBasketRoutes from './modules/floor-baskets/routes';
import { dashboardChangeNotifier } from './modules/dashboard/events';
import { shopController } from './modules/shop/controller';
import { posController } from './modules/pos/controller';

const app = express();

// Dashboard §1.4: announce every successful write so open dashboards refetch.
// Registered before everything else that writes, webhooks included.
app.use(dashboardChangeNotifier);

// Payment webhooks (need the raw body for signature verification) — these must
// be registered before the JSON parser or the signature can never be checked.
app.post('/api/v1/webhooks/payment', express.raw({ type: 'application/json' }), posController.handlePaymentWebhook);
// The storefront has its own webhook so a shop payment can never be mistaken
// for a counter UPI collection, and vice versa.
app.post('/api/shop/v1/webhooks/payment', express.raw({ type: 'application/json' }), (q, s2, n) =>
  shopController.paymentWebhook(q as any, s2, n)
);

// Middleware
app.use(helmet({
  contentSecurityPolicy: false,
}));
// Dev: accept any origin (Capacitor WebView, LAN testing from phones, etc.)
// Prod: reflect the request origin (same as before).
app.use(cors({
  origin: config.nodeEnv === 'production' ? true : true,
  credentials: true,
}));
app.use(morgan(config.nodeEnv === 'development' ? 'dev' : 'combined'));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Health check. `release` is the deployed short commit, left out when unknown.
const release = readRelease();
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), ...(release && { release }) });
});

// API Routes
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/branches', branchRoutes);
app.use('/api/v1/users', userRoutes);
app.use('/api/v1/brands', brandRoutes);
app.use('/api/v1/categories', categoryRoutes);
app.use('/api/v1/colors', colorRoutes);
app.use('/api/v1/sizes', sizeRoutes);
app.use('/api/v1/products', productRoutes);
app.use('/api/v1/inventory', inventoryRoutes);
app.use('/api/v1/barcodes', barcodeRoutes);
app.use('/api/v1/pos', posRoutes);
app.use('/api/v1/sales', salesRoutes);
app.use('/api/v1/customers', customerRoutes);
app.use('/api/v1/loyalty', loyaltyRoutes);
app.use('/api/v1/payments', paymentRoutes);
app.use('/api/v1/expenses', expenseRoutes);
app.use('/api/v1/accounting', accountingRoutes);
app.use('/api/v1/reports', reportRoutes);
app.use('/api/v1/employees', employeeRoutes);
app.use('/api/v1/messaging', messagingRoutes);
app.use('/api/v1/settings', settingsRoutes);
app.use('/api/v1/offers', offersRoutes);
app.use('/api/v1/printing', printingRoutes);
app.use('/api/v1/vendors', vendorRoutes);
app.use('/api/v1/audit', auditRoutes);
app.use('/api/v1/vouchers', voucherRoutes);
app.use('/api/v1/historical', historicalRoutes);
app.use('/api/v1/payables', payableRoutes);
app.use('/api/v1/dashboard', dashboardRoutes);
app.use('/api/v1/pending-sales', pendingSaleRoutes);
app.use('/api/v1/upi-credits', upiCreditRoutes);
app.use('/api/v1/floor-baskets', floorBasketRoutes);

// ─── Public storefront API ───────────────────────────────────────────────
// A separate namespace with its own authentication (shopper tokens, not staff
// JWTs). Nothing under /api/v1 becomes publicly reachable.
app.use('/api/shop/v1', shopRoutes);

// Uploaded photos. In production nginx serves MEDIA_DIR straight from disk so
// image traffic never reaches Node; in development Express stands in for it.
// The storefront runs on another origin, hence the cross-origin resource policy.
if (config.nodeEnv !== 'production') {
  app.use(
    '/media',
    (_req, res, next) => {
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      next();
    },
    express.static(config.media.dir, { immutable: true, maxAge: '365d', fallthrough: false })
  );
}

// Serve Angular frontend in production
if (config.nodeEnv === 'production') {
  const publicPath = path.join(__dirname, '..', 'public');
  app.use(express.static(publicPath));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(publicPath, 'index.html'));
  });
} else {
  app.use(notFoundHandler);
}

// Error handling
app.use(errorHandler);

export default app;
