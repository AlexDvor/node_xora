export function parseCorsOrigins(value = 'http://localhost:4200') {
  const origins = value.split(',').map((origin) => origin.trim());

  for (const origin of origins) {
    const url = URL.parse(origin);

    if (
      !url ||
      !['http:', 'https:'].includes(url.protocol) ||
      url.hostname.includes('*') ||
      url.origin !== origin
    ) {
      throw new Error('Invalid CORS_ORIGINS: expected comma-separated canonical HTTP(S) origins');
    }
  }

  return [...new Set(origins)];
}

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const port = Number(env.PORT ?? '3000');

  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');

  const provider = env.SYSTEM_PROVIDER ?? 'linux';

  if (provider !== 'linux' && provider !== 'mock') throw new Error('Invalid SYSTEM_PROVIDER');

  // Nginx exposes LAN access; the API itself stays on loopback.
  return {
    port,
    provider,
    host: '127.0.0.1',
    corsOrigins: parseCorsOrigins(env.CORS_ORIGINS),
  } as const;
}
