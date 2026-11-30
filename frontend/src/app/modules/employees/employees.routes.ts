import { Routes } from '@angular/router';
import { EmployeeListComponent } from './employee-list.component';
import { EmployeeFormComponent } from './employee-form.component';
import { EmployeeSalaryComponent } from './employee-salary.component';
import { CommissionsComponent } from './commissions.component';

export const EMPLOYEES_ROUTES: Routes = [
  { path: '', component: EmployeeListComponent },
  // Static segments MUST stay above the parameterised :id routes.
  { path: 'new', component: EmployeeFormComponent },
  { path: 'commissions', component: CommissionsComponent },
  // Payroll and attendance were retired by KAN-12; old links land on the list.
  { path: 'payroll', redirectTo: '', pathMatch: 'full' },
  { path: 'payroll/:id/:month', redirectTo: '' },
  { path: 'attendance', redirectTo: '', pathMatch: 'full' },
  { path: ':id/edit', component: EmployeeFormComponent },
  { path: ':id/salary', component: EmployeeSalaryComponent },
];
