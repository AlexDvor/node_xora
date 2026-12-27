import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
export const accountName = /^[a-z][a-z0-9_-]{0,31}$/;
const hex = /^[a-f0-9]+$/;

export interface Account {
  username: string;
  salt: string;
  digest: string;
  revision: string;
}

export function readAccount(file: string): Account {
  const stat = lstatSync(file);
  if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0))
    throw new Error('Operator account file must be a private regular file');

  const account = JSON.parse(readFileSync(file, 'utf8')) as Account;
  if (
    !account ||
    !accountName.test(account.username) ||
    ![account.salt, account.digest, account.revision].every(
      (value) => typeof value === 'string' && hex.test(value),
    ) ||
    account.salt.length !== 32 ||
    account.digest.length !== 128 ||
    account.revision.length !== 32
  )
    throw new Error('Invalid operator account file');
  return account;
}

async function passwordDigest(password: string, salt: string) {
  return (await derive(password, Buffer.from(salt, 'hex'), 64)) as Buffer;
}

export async function makeAccount(username: string, password: string): Promise<Account> {
  if (!accountName.test(username) || password.length < 15 || password.length > 128)
    throw new Error('Use a lowercase account name and a passphrase of 15 to 128 characters');
  const salt = randomBytes(16).toString('hex');
  return {
    username,
    salt,
    digest: (await passwordDigest(password, salt)).toString('hex'),
    revision: randomBytes(16).toString('hex'),
  };
}

export async function verifies(account: Account, username: string, password: string) {
  const digest = await passwordDigest(password, account.salt);
  return (
    timingSafeEqual(digest, Buffer.from(account.digest, 'hex')) && username === account.username
  );
}
