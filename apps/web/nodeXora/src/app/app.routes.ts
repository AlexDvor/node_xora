import { inject } from '@angular/core';
import { Routes } from '@angular/router';
import { Preferences } from './core/settings/preferences';
import { environment } from '../environments/environment';
import type { Files } from './features/files/files';

export const routes: Routes = [
  {
    path: '',
    redirectTo: () => inject(Preferences).options().startPage,
    pathMatch: 'full',
  },
  {
    path: 'dashboard',
    loadComponent: () =>
      import('./features/dashboard/pages/dashboard/dashboard').then((module) => module.Dashboard),
  },
  {
    path: 'processes',
    loadComponent: () =>
      import('./features/processes/pages/processes/processes').then((m) => m.Processes),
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
  {
    path: 'routes',
    loadComponent: () => import('./features/routes/pages/routes/routes').then((m) => m.RoutesPage),
  },
  {
    path: 'firewall',
    loadComponent: () =>
      import('./features/firewall/pages/firewall/firewall').then((m) => m.FirewallPage),
  },
  {
    path: 'storage',
    loadComponent: () =>
      import('./features/storage/pages/storage/storage').then((m) => m.StoragePage),
  },
  {
    path: 'files',
    canMatch: [() => environment.protectedAccess],
    canDeactivate: [(page: Files) => page.confirmNavigation()],
    runGuardsAndResolvers: 'paramsOrQueryParamsChange',
    loadComponent: () => import('./features/files/files').then((m) => m.Files),
  },
  {
    path: 'nginx',
    canMatch: [() => environment.protectedAccess],
    loadComponent: () => import('./features/nginx/nginx').then((m) => m.Nginx),
  },
  {
    path: 'audit',
    canMatch: [() => environment.protectedAccess],
    loadComponent: () => import('./features/audit/audit').then((m) => m.Audit),
  },
  {
    path: 'settings',
    loadComponent: () =>
      import('./features/settings/pages/settings/settings').then((m) => m.SettingsPage),
  },
  { path: '**', redirectTo: 'dashboard' },
];
