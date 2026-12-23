import { deploymentTarget } from '../../../api/deployment/target.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const { target } = deploymentTarget();
const ssh = [
  '-o',
  'BatchMode=yes',
  '-o',
  'StrictHostKeyChecking=yes',
  '-o',
  'ConnectTimeout=8',
  '-i',
  process.env.SSH_KEY || join(homedir(), '.ssh', 'id_ed25519_hermes_server'),
];
function remote(command) {
  return execFileSync('ssh', [...ssh, target, command], { encoding: 'utf8' }).trim();
}
const browser = 'dist/nodeXora/browser';
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const digest = hash(browser + '/index.html');
const id = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z-' + digest.slice(0, 12);
const directory = 'nodexora/web-' + id;
const files = readdirSync(browser, { recursive: true, withFileTypes: true });
const manifest = files
  .filter((entry) => !entry.isDirectory())
  .map((entry) => {
    if (!entry.isFile()) throw Error('Unexpected artifact');
    const path = join(entry.parentPath, entry.name).replaceAll('\\', '/');
    const relative = path.slice(browser.length + 1);
    if (!/^(?:ui\/)?[\w.-]+\.(?:html|css|js|woff2|svg|txt|ico)$/.test(relative))
      throw Error('Unexpected file ' + relative);
    return hash(path) + '  browser/' + relative;
  });
for (const file of ['web.conf', 'release.sh'])
  manifest.push(hash('deployment/' + file) + '  ' + file);
mkdirSync('tmp', { recursive: true });
writeFileSync('tmp/manifest.sha256', manifest.join('\n') + '\n');
const site = remote('sha256sum /etc/nginx/sites-available/default').split(' ')[0];
if (!/^[a-f0-9]{64}$/.test(site)) throw Error('Invalid site digest');
remote('umask 077 && mkdir ' + directory);
console.log('Stage', directory, 'site', site);
execFileSync(
  'scp',
  [
    ...ssh,
    '-r',
    browser,
    'deployment/release.sh',
    'deployment/web.conf',
    'tmp/manifest.sha256',
    target + ':' + directory + '/',
  ],
  { stdio: 'inherit' },
);
console.log(remote('cd ' + directory + ' && bash release.sh test ' + id + ' ' + site));
console.log('Activation:', 'sudo bash ' + directory + '/release.sh publish ' + id + ' ' + site);
console.log('Rollback:', 'sudo bash ' + directory + '/release.sh rollback ' + id);
