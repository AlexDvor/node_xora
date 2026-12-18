import { existsSync, readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { parseEnv } from 'node:util';

export function deploymentTarget() {
  const local = new URL('.env', import.meta.url);
  const file = existsSync(local) ? local : new URL('.env.example', import.meta.url);
  const target = process.env.DEPLOY_HOST ?? parseEnv(readFileSync(file, 'utf8')).DEPLOY_HOST;
  const match = /^([a-zA-Z0-9_][a-zA-Z0-9_.-]*)@([a-zA-Z0-9.-]+)$/.exec(target ?? '');
  const host = match?.[2];

  if (
    !host ||
    host.length > 253 ||
    host
      .split('.')
      .some((label) => !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label)) ||
    (/^[0-9.]+$/.test(host) && !isIPv4(host))
  ) {
    throw new Error('Expected DEPLOY_HOST=user@hostname or user@IPv4');
  }

  return { target, host };
}

if (import.meta.main) console.log(deploymentTarget().target);
