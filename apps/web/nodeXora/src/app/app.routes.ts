import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    redirectTo: 'dashboard',
    pathMatch: 'full',
  },
  {
    path: 'dashboard',
    loadComponent: () =>
      import('./features/dashboard/pages/dashboard/dashboard').then((module) => module.Dashboard),
  },

  {
    path: 'network',
    loadComponent: () =>
      import('./features/network/pages/network/network').then((module) => module.Network),
  },
  {
    path: 'services',
    loadComponent: () =>
      import('./features/services/pages/services/services').then((module) => module.Services),
  },
  {
    path: 'logs',
    loadComponent: () => import('./features/logs/pages/logs/logs').then((module) => module.Logs),
  },
];
