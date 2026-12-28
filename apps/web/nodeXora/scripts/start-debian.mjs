import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { get } from 'node:https';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const userHome = homedir();
const tlsDirectory = resolve(
  process.env.NX_LOCAL_TLS_DIR ||
    (process.platform === 'win32'
      ? join(process.env.LOCALAPPDATA || join(userHome, 'AppData', 'Local'), 'NodeXora', 'tls')
      : join(userHome, '.config', 'nodexora', 'tls')),
);
const target = process.env.NX_DEV_SSH_TARGET || 'dvor@192.168.1.53';
const identity = resolve(
  process.env.NX_DEV_SSH_KEY || join(userHome, '.ssh', 'id_ed25519_hermes_server'),
);
const cert = join(tlsDirectory, 'localhost.pem');
const key = join(tlsDirectory, 'localhost-key.pem');
const debianCa = join(tlsDirectory, 'debian-ca.pem');

function requireFreePort(host, port) {
  return new Promise((done, fail) => {
    const listener = createServer();
    listener.once('error', (error) =>
      fail(new Error(`Cannot bind local port ${host}:${port}: ${error.code}.`)),
    );
    listener.listen({ host, port, exclusive: true }, () => listener.close(done));
  });
}

function start(label, executable, args, env = process.env) {
  const child = spawn(executable, args, { stdio: 'inherit', env });
  const closed = new Promise((done) => {
    child.once('error', (error) => console.error(`${label}: ${error.message}`));
    child.once('close', (code) => done(code ?? 1));
  });
  return { child, closed };
}

function health(ca, signal) {
  return new Promise((done) => {
    const request = get(
      'https://127.0.0.1:43443/api/v1/health',
      { ca, servername: 'localhost', signal, timeout: 800, agent: false },
      (response) => {
        response.resume();
        done(response.statusCode === 200);
      },
    );
    request.once('timeout', () => request.destroy());
    request.once('error', () => done(false));
  });
}

async function waitForApi(ca, signal) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && !signal.aborted) {
    if (await health(ca, signal)) return;
    await delay(200, undefined, { signal });
  }
  throw new Error(
    'Debian HTTPS API did not answer on the SSH tunnel. Check the target and Debian CA.',
  );
}

async function main() {
  if (!/^[\w.-]+@[\w.-]+$/.test(target)) {
    throw new Error('NX_DEV_SSH_TARGET must be in user@host form.');
  }
  await Promise.all([access(cert), access(key), access(debianCa)]).catch(() => {
    throw new Error(`The local TLS files are missing in ${tlsDirectory}. See the Web README.`);
  });
  await access(identity).catch(() => {
    throw new Error(`The Debian SSH key was not found at ${identity}.`);
  });
  await Promise.all([requireFreePort('127.0.0.1', 43443), requireFreePort('localhost', 4201)]);
  const ca = await readFile(debianCa);
  const startup = new AbortController();
  const tunnel = start('SSH', 'ssh', [
    '-N',
    '-i',
    identity,
    '-o',
    'BatchMode=yes',
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ConnectTimeout=8',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=2',
    '-L',
    '127.0.0.1:43443:127.0.0.1:3443',
    target,
  ]);
  let angular;
  let interrupted = false;
  function stop() {
    startup.abort();
    angular?.child.kill();
    tunnel.child.kill();
  }
  function interrupt() {
    interrupted = true;
    stop();
  }
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    await Promise.race([
      waitForApi(ca, startup.signal),
      tunnel.closed.then(() => {
        if (!interrupted) throw new Error('The Debian SSH tunnel closed before startup.');
      }),
    ]);
    if (interrupted) return;
    console.log(
      `Connected to ${target}. Firewall rules: https://localhost:4201/firewall?view=rules`,
    );
    angular = start(
      'Angular',
      process.execPath,
      [
        'node_modules/@angular/cli/bin/ng.js',
        'serve',
        '--configuration',
        'protected',
        '--ssl-cert',
        cert,
        '--ssl-key',
        key,
      ],
      { ...process.env, NODE_EXTRA_CA_CERTS: debianCa },
    );
    process.exitCode = await Promise.race([
      angular.closed,
      tunnel.closed.then(() => {
        if (!interrupted) console.error('The Debian SSH tunnel closed. Restart npm run start.');
        return 1;
      }),
    ]);
  } catch (error) {
    if (!interrupted) throw error;
  } finally {
    stop();
    await Promise.all([tunnel.closed, angular?.closed]);
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
