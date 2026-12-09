/* Builds dist/HRMS.zip for hosts that deploy an uploaded archive instead of a git clone.
   An archive is not a git checkout, so nothing here can lean on .gitignore: the list below
   is the whole story, and the guard at the end fails the pack if a private path crept in. */
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stageRoot = path.join(repoRoot, 'dist');
const stageDir = path.join(stageRoot, 'HRMS');
const zipPath = path.join(stageRoot, 'HRMS.zip');
/* Reuses the modules from the previous pack, for a run without network access. */
const skipInstall = process.argv.includes('--skip-install');

const INCLUDE = [
  'index.html',
  'package.json',
  'js',
  'styles',
  'img',
  'server/package.json',
  'server/package-lock.json',
  'server/src',
  'server/migrations',
  'server/models',
];

const FORBIDDEN = [/(^|\/)\.env/, /(^|\/)\.git($|\/)/, /(^|\/)uploads($|\/)/, /(^|\/)backups($|\/)/, /(^|\/)certs($|\/)/, /\.dump$/, /\.pem$/, /\.key$/];

const human = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

async function sizeOf(target) {
  const entry = await stat(target, { bigint: true });
  if (entry.isFile()) return Number(entry.size);
  let total = 0;
  for (const child of await readdir(target)) total += await sizeOf(path.join(target, child));
  return total;
}

async function walk(target) {
  const out = [];
  for (const child of await readdir(target, { withFileTypes: true })) {
    const full = path.join(target, child.name);
    if (child.isDirectory()) out.push(...await walk(full));
    else out.push(path.relative(stageDir, full).replaceAll('\\', '/'));
  }
  return out;
}

/* Spawning "npm" is rejected on this Node/Windows pairing (EINVAL), and the .cmd shim is the
   only npm on PATH, so run npm-cli.js through the Node executing this file. */
function npmArgs() {
  const bin = path.dirname(process.execPath);
  for (const cli of [
    path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]) {
    if (existsSync(cli)) return [process.execPath, cli];
  }
  throw new Error('could not find npm-cli.js next to node — install by hand, then re-run with --skip-install');
}

if (skipInstall && !existsSync(path.join(stageDir, 'server', 'node_modules'))) {
  throw new Error('--skip-install needs the modules from a previous pack; run it without the flag first');
}
if (!skipInstall) await rm(stageDir, { recursive: true, force: true });
await mkdir(stageDir, { recursive: true });

for (const entry of INCLUDE) {
  const dest = path.join(stageDir, entry);
  await cp(path.join(repoRoot, entry), dest, { recursive: true });
  console.log(`staged  ${entry.padEnd(26)} ${human(await sizeOf(dest))}`);
}

const stagedModules = path.join(stageDir, 'server', 'node_modules');
if (!skipInstall) {
  /* Only production dependencies: supertest and the model-download tooling have no role on a
     host, and a clean install keeps the archive at ~11 MB instead of the local 85 MB. */
  const [node, npmCli] = npmArgs();
  const install = spawnSync(node, [npmCli, 'install', '--omit=dev', '--no-audit', '--no-fund', '--prefix', path.join(stageDir, 'server')], { cwd: stageDir, stdio: 'inherit' });
  if (install.status !== 0) throw new Error(`npm install --omit=dev failed with status ${install.status}`);
}
console.log(`staged  server/node_modules        ${human(await sizeOf(stagedModules))} ${skipInstall ? '(reused)' : ''}`);

const files = await walk(stageDir);
/* Third-party trees are not ours to police, and packages legitimately ship test keys. */
const ours = files.filter((rel) => !rel.includes('node_modules/'));
const leaked = ours.filter((rel) => FORBIDDEN.some((pattern) => pattern.test(rel)));
if (leaked.length) throw new Error(`archive must not contain: ${leaked.join(', ')}`);

await rm(zipPath, { force: true });
/* bsdtar, not the tar on PATH, and not Compress-Archive: PowerShell 5.1 writes backslash
   separators into zip entries, which Linux extraction turns into one flat file per entry. */
const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const pack = spawnSync(tar, ['-a', '-c', '-f', zipPath, '-C', stageRoot, 'HRMS'], { stdio: 'inherit' });
if (pack.status !== 0) throw new Error(`zip failed with status ${pack.status}`);

console.log(`\n${files.length} files, ${human(await sizeOf(stageDir))} staged`);
console.log(`${zipPath} → ${human((await stat(zipPath)).size)}`);
console.log('\nHost settings: root directory HRMS · build "npm install --omit=dev --prefix server" · start "node server/src/server.js"');
console.log('Variables: DATABASE_URL · JWT_SECRET · ADMIN_NAME/ADMIN_LOGIN_ID/ADMIN_PASSWORD · SERVE_UI=true · UPLOAD_DIR=<writable path>');
