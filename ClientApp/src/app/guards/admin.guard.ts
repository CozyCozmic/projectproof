// PURPOSE: Protects the /admin route by checking the active user's dashboard access role.
import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { ProofStateService } from '../services/proof-state.service';

export const adminGuard: CanActivateFn = () => {
  const state = inject(ProofStateService);
  const router = inject(Router);
  if (state.canViewDashboard()) {
    return true;
  }
  return router.createUrlTree(['/']);
};
