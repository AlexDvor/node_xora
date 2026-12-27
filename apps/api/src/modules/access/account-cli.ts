import { randomBytes } from 'node:crypto';
import { chmod, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { makeAccount, readAccount } from './account.js';

const [action, path, username] = process.argv.slice(2);
if (!path || (action !== 'set' && action !== 'revoke') || (action === 'set' && !username)) {
  throw new Error(
    'Usage: account-cli.js set <absolute account file> <username> (password via stdin), or revoke <absolute account file>',
  );
}

async function readPassword() {
  if (process.stdin.isTTY) throw new Error('Pass the password through a private stdin pipe');
  process.stdin.setEncoding('utf8');
  let value = '';
  for await (const part of process.stdin) {
    value += part;
    if (value.length > 130) throw new Error('Password is too long');
  }
  return value.replace(/\r?\n$/, '');
}

const file = resolve(path);
const account =
  action === 'set'
    ? await makeAccount(username ?? '', await readPassword())
    : { ...readAccount(file), revision: randomBytes(16).toString('hex') };
const temporary = file + '.' + randomBytes(12).toString('hex');
try {
  await writeFile(temporary, JSON.stringify(account) + '\n', { mode: 0o600, flag: 'wx' });
  await chmod(temporary, 0o600);
  await rename(temporary, file);
} finally {
  await rm(temporary, { force: true });
}
