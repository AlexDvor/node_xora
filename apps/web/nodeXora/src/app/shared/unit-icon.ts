const icons: Record<string, string> = {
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
