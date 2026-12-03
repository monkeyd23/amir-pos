import { Routes } from '@angular/router';
import { CashFlowComponent } from './cash-flow.component';
import { FloorPriceComponent } from './floor-price.component';

/** KAN-12: cash position and the dynamic floor price (owner and manager). */
export const FINANCE_ROUTES: Routes = [
  { path: '', redirectTo: 'cash-flow', pathMatch: 'full' },
  { path: 'cash-flow', component: CashFlowComponent },
  { path: 'floor-price', component: FloorPriceComponent },
];
