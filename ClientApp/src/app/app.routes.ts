// PURPOSE: Defines application routes for User Dashboard, Focused Proof Desk, Queue/History, and Admin.
import { Routes } from '@angular/router';
import { AdminDashboardComponent } from './admin-dashboard/admin-dashboard.component';
import { adminGuard } from './guards/admin.guard';
import { ProofDeskWorkspaceComponent } from './proof-desk-workspace/proof-desk-workspace.component';
import { ProofQueueComponent } from './proof-queue/proof-queue.component';
import { UserDashboardComponent } from './user-dashboard/user-dashboard.component';

export const routes: Routes = [
  { path: '', component: UserDashboardComponent, title: 'Dashboard — Proof Desk' },
  { path: 'proof-desk', component: ProofDeskWorkspaceComponent, title: 'Workbench — Proof Desk' },
  { path: 'proof-desk/:id', component: ProofDeskWorkspaceComponent, title: 'Workbench — Corrections' },
  { path: 'workbench', redirectTo: 'proof-desk', pathMatch: 'full' },
  { path: 'workbench/:id', redirectTo: 'proof-desk/:id' },
  { path: 'proof-queue', component: ProofQueueComponent, title: 'Queue / History — Proof Desk' },
  { path: 'admin', component: AdminDashboardComponent, canActivate: [adminGuard], title: 'Admin — Proof Desk' },
  { path: '**', redirectTo: '' },
];
