const icons: Record<string, string> = {
  'node-api.service': 'nodedotjs',
  'avahi-daemon.service': 'radio',
  'cron.service': 'clock',
  'cups-browsed.service': 'printer',
  'cups.service': 'printer',
  'dbus.service': 'arrow-right-left',
  'NetworkManager.service': 'network',
  'systemd-journald.service': 'file-text',
  'nginx.service': 'nginx',
  'ssh.service': 'terminal',
  'sshd.service': 'terminal',
  'docker.service': 'docker',
  'postgresql.service': 'postgresql',
  'cloudflared.service': 'cloudflare',
  'nodexora-api.service': 'nodedotjs',
};

export function unitIcon(name: string) {
  return Object.hasOwn(icons, name) ? icons[name] : 'server';
}
