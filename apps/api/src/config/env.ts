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
  const protectedAccess = env.NX_ACCESS_PROFILE;
  if (protectedAccess !== undefined && protectedAccess !== 'protected')
    throw new Error('Invalid NX_ACCESS_PROFILE');
  const access = protectedAccess ? readAccessConfig(env, port) : undefined;

  // Nginx exposes LAN access; the API itself stays on loopback.
  return {
    port,
    provider,
    host: '127.0.0.1',
    corsOrigins: parseCorsOrigins(env.CORS_ORIGINS),
    ...(access ? { access } : {}),
  } as const;
}

function readAccessConfig(env: NodeJS.ProcessEnv, port: number) {
  const {
    NX_ACCESS_ORIGIN: origin,
    NX_ACCESS_ACCOUNT: accountFile,
    NX_TLS_CERT: certFile,
    NX_TLS_KEY: keyFile,
  } = env;
  if (
    port === 3000 ||
    !origin ||
    !origin.startsWith('https://') ||
    URL.parse(origin)?.origin !== origin ||
    !accountFile ||
    !certFile ||
    !keyFile
  )
    throw new Error(
      'Protected profile requires its own port, canonical HTTPS origin, account, certificate and key',
    );
  return { origin, accountFile, certFile, keyFile };
}
