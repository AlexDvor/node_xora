import { environment } from '../../environments/environment';

export const navigation = [
  {
    label: 'Monitoring',
    pages: [
      { path: '/dashboard', name: 'Dashboard', icon: 'house' },
      { path: '/processes', name: 'Processes', icon: 'monitor' },
      { path: '/storage', name: 'Storage', icon: 'database' },
    ],
  },
  {
    label: 'Management',
    pages: [
      { path: '/services', name: 'Services', icon: 'layers' },
      { path: '/network', name: 'Network', icon: 'radio' },
      { path: '/routes', name: 'Routes', icon: 'git-branch' },
      { path: '/firewall', name: 'Firewall', icon: 'shield' },
      ...(environment.protectedAccess
        ? [
            { path: '/nginx', name: 'Nginx', icon: 'nginx' },
            { path: '/files', name: 'File Manager', icon: 'file-text' },
          ]
        : []),
    ],
  },
  {
    label: 'System',
    pages: [
      { path: '/logs', name: 'Logs', icon: 'file-text' },
      ...(environment.protectedAccess
        ? [{ path: '/audit', name: 'Audit Log', icon: 'shield' }]
        : []),
      { path: '/settings', name: 'Settings', icon: 'settings' },
    ],
  },
] as const;

export const pages = navigation.flatMap(({ pages }) => [...pages]);
