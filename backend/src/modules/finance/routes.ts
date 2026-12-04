import { NextFunction, Response, Router } from 'express';
import { AuthRequest, authenticate, authorize } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { istThisMonth } from '../../utils/ist';
import { cashFlow, cashFlowConfig, cashPositionHistory, recordCashPosition, saveCashFlowConfig } from './cash-flow';
import { currentFloorAddOn, floorPriceConfig, floorPriceList, saveFloorPriceConfig } from './floor';
import { monthOverview } from './overview';
import { createRecurring, getRecurring, listRecurring, reviseRecurring, updateRecurring } from './recurring';
import {
  cashFlowConfigSchema,
  cashPositionSchema,
  createRecurringSchema,
  floorConfigSchema,
  floorListSchema,
  idParamSchema,
  monthQuerySchema,
  reviseRecurringSchema,
  updateRecurringSchema,
} from './validators';

/**
 * KAN-12: fixed costs, recurring expenses, the dynamic floor price and the
 * cash-flow view. Owner and manager only throughout: these screens show
 * salaries and landing costs. Settings that move every floor price or the
 * purchasing figure are the owner's alone (as the KAN-8 markup was).
 */
const router = Router();
router.use(authenticate);

const canRead = authorize('owner', 'manager');
const ownerOnly = authorize('owner');

const actor = (req: AuthRequest) => ({ userId: req.user!.userId, branchId: req.user!.branchId });

type Handler = (req: AuthRequest) => Promise<unknown>;
const handle =
  (fn: Handler, status = 200) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      res.status(status).json({ success: true, data: await fn(req) });
    } catch (e) {
      next(e);
    }
  };

// ─── Month overview ─────────────────────────────────
router.get('/month', canRead, validate(monthQuerySchema), handle((req) =>
  monthOverview((req.query.month as string) || istThisMonth(), req.user!.branchId)
));

// ─── Recurring expenses (static before :id) ─────────
router.get('/recurring', canRead, handle((req) => listRecurring(req.user!.branchId)));
router.post('/recurring', canRead, validate(createRecurringSchema), handle((req) => createRecurring(req.body, actor(req)), 201));
router.get('/recurring/:id', canRead, validate(idParamSchema), handle((req) => getRecurring(Number(req.params.id), req.user!.branchId)));
router.put('/recurring/:id', canRead, validate(updateRecurringSchema), handle((req) => updateRecurring(Number(req.params.id), req.body, actor(req))));
router.post('/recurring/:id/revisions', canRead, validate(reviseRecurringSchema), handle((req) =>
  reviseRecurring(Number(req.params.id), req.body, actor(req))
));

// ─── Floor price ────────────────────────────────────
router.get('/floor-price', canRead, validate(floorListSchema), handle((req) =>
  floorPriceList(req.user!.branchId, {
    search: req.query.search as string | undefined,
    belowOnly: req.query.belowOnly === 'true',
    page: req.query.page ? Number(req.query.page) : undefined,
    limit: req.query.limit ? Number(req.query.limit) : undefined,
  })
));
// KAN-22: just the add-on, for the product page's pricing guidance (static
// path, so it sits before nothing parameterised but stays next to its kin).
router.get('/floor-price/add-on', canRead, handle((req) => currentFloorAddOn(req.user!.branchId)));
router.get('/floor-price/config', canRead, handle(() => floorPriceConfig()));
router.put('/floor-price/config', ownerOnly, validate(floorConfigSchema), handle((req) => saveFloorPriceConfig(req.body)));

// ─── Cash flow ──────────────────────────────────────
router.get('/cash-flow', canRead, handle((req) => cashFlow(req.user!.branchId)));
router.get('/cash-flow/config', canRead, handle(() => cashFlowConfig()));
router.put('/cash-flow/config', ownerOnly, validate(cashFlowConfigSchema), handle((req) => saveCashFlowConfig(req.body)));
router.get('/cash-position', canRead, handle((req) => cashPositionHistory(req.user!.branchId)));
router.post('/cash-position', canRead, validate(cashPositionSchema), handle((req) => recordCashPosition(req.body, actor(req)), 201));

export default router;
