import { Response, NextFunction } from 'express';
import { AuthRequest } from '../../middleware/auth';
import { employeeService } from './service';
import { createAdjustment, deleteAdjustment, salaryMonth, updateAdjustment } from './salary';
import { istThisMonth } from '../../utils/ist';

const actorOf = (req: AuthRequest) => ({ userId: req.user!.userId, branchId: req.user!.branchId });

export class EmployeeController {
  async list(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await employeeService.list(req.query as any, req.user?.role);
      res.json({ success: true, ...result });
    } catch (error) {
      next(error);
    }
  }

  async create(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const employee = await employeeService.create(req.body, actorOf(req));
      res.status(201).json({ success: true, data: employee });
    } catch (error) {
      next(error);
    }
  }

  async update(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const employee = await employeeService.update(parseInt(req.params.id), req.body, actorOf(req));
      res.json({ success: true, data: employee });
    } catch (error) {
      next(error);
    }
  }

  // ─── Salary and adjustments (KAN-12) ──────────────

  async getSalaryMonth(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const month = (req.query.month as string) || istThisMonth();
      res.json({ success: true, data: await salaryMonth(parseInt(req.params.id), month) });
    } catch (error) {
      next(error);
    }
  }

  async createAdjustment(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const row = await createAdjustment(parseInt(req.params.id), req.body, actorOf(req));
      res.status(201).json({ success: true, data: row });
    } catch (error) {
      next(error);
    }
  }

  async updateAdjustment(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const row = await updateAdjustment(parseInt(req.params.id), parseInt(req.params.adjustmentId), req.body, actorOf(req));
      res.json({ success: true, data: row });
    } catch (error) {
      next(error);
    }
  }

  async deleteAdjustment(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const row = await deleteAdjustment(parseInt(req.params.id), parseInt(req.params.adjustmentId), actorOf(req));
      res.json({ success: true, data: row });
    } catch (error) {
      next(error);
    }
  }

  async listCommissions(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await employeeService.listCommissions(req.query as any);
      res.json({ success: true, ...result });
    } catch (error) {
      next(error);
    }
  }

  async commissionDays(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await employeeService.commissionDays(req.query.month as string, req.user!.branchId);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }

  async calculateCommissions(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await employeeService.calculateCommissions(req.query as any);
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }

  async payCommission(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const commission = await employeeService.payCommission(parseInt(req.params.id), {
        userId: req.user!.userId,
        branchId: req.user!.branchId,
      });
      res.json({ success: true, data: commission });
    } catch (error) {
      next(error);
    }
  }

  async payCommissionsBulk(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await employeeService.payCommissionsBulk(
        {
          startDate: req.body.startDate,
          endDate: req.body.endDate,
          userId: req.body.userId,
          activeOnly: req.body.activeOnly === true,
        },
        { userId: req.user!.userId, branchId: req.user!.branchId }
      );
      res.json({
        success: true,
        data: result,
        message: `${result.paidCount} commission(s) marked as paid`,
      });
    } catch (error) {
      next(error);
    }
  }

  async getCommissionSummary(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await employeeService.getCommissionSummary(req.query as any);
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }

  // ─── Payroll (§3.3) ───────────────────────────────

  async getCommissionStatement(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await employeeService.getCommissionStatement(req.query as any);
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }
}

export const employeeController = new EmployeeController();
