import { Component, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
import { NavDrawerService } from '../shell/nav-drawer.service';

interface NavItem {
  icon: string;
  label: string;
  path: string;
}

@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [CommonModule, RouterLink, RouterLinkActive],
  templateUrl: './sidebar.component.html',
})
export class SidebarComponent {
  readonly drawer = inject(NavDrawerService);

  private readonly allNav: NavItem[] = [
    { icon: 'dashboard', label: 'Dashboard', path: '/dashboard' },
    { icon: 'point_of_sale', label: 'POS', path: '/pos' },
    { icon: 'inventory_2', label: 'Inventory', path: '/inventory' },
    { icon: 'payments', label: 'Sales', path: '/sales' },
    { icon: 'receipt_long', label: 'Historical', path: '/historical' },
    { icon: 'sell', label: 'Offers', path: '/offers' },
    { icon: 'redeem', label: 'Vouchers', path: '/vouchers' },
    { icon: 'group', label: 'Customers', path: '/customers' },
    { icon: 'store', label: 'Vendors', path: '/vendors' },
    { icon: 'badge', label: 'Employees', path: '/employees' },
    { icon: 'receipt_long', label: 'Expenses', path: '/expenses' },
    { icon: 'account_balance_wallet', label: 'Cash Flow', path: '/finance/cash-flow' },
    { icon: 'price_check', label: 'Floor Price', path: '/finance/floor-price' },
    { icon: 'analytics', label: 'Reports', path: '/reports' },
    { icon: 'history', label: 'Audit Log', path: '/audit' },
  ];

  /** Billing roles get the dashboard (trimmed to their role), POS and Sales. */
  private readonly billingPaths = ['/dashboard', '/pos', '/sales'];

  mainNav: NavItem[];
  settingsNav: NavItem | null = { icon: 'settings', label: 'Settings', path: '/settings' };

  constructor(private auth: AuthService) {
    const isBillingOnly = this.auth.isBillingRole();
    this.mainNav = isBillingOnly
      ? this.allNav.filter((n) => this.billingPaths.includes(n.path))
      : this.allNav;
    if (isBillingOnly) this.settingsNav = null;
  }
}
