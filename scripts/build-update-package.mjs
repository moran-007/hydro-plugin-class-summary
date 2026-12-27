import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const fromIndex = process.argv.indexOf('--from');
const fromVersion = fromIndex >= 0 ? String(process.argv[fromIndex + 1] || '').trim() : '';
if (!/^\d+\.\d+\.\d+$/.test(fromVersion)) {
  throw new Error('Usage: npm run pack:update -- --from <installed-semver>');
}
if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) throw new Error('package.json version must be semver');

const releaseDir = process.env.CLASS_SUMMARY_RELEASE_DIR
  ? path.resolve(process.env.CLASS_SUMMARY_RELEASE_DIR) : path.join(root, 'release');
const filename = `${pkg.name}-update-${fromVersion}-to-${pkg.version}.tgz`;
const output = path.join(releaseDir, filename);
if (existsSync(output)) throw new Error('This version already has an update archive; do not overwrite it. Bump the version for new changes.');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'class-summary-update-'));
const packageDir = path.join(temporary, 'package');
await mkdir(packageDir, { recursive: true });

try {
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath) {
    execFileSync(process.execPath, [npmExecPath, 'run', 'build'], { cwd: root, stdio: 'inherit' });
  } else if (process.platform === 'win32') {
    execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm run build'], { cwd: root, stdio: 'inherit' });
  } else {
    execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
  }
  for (const relative of ['index.js', 'dist', 'templates', 'assets', 'package.json', 'README.md', 'LICENSE']) {
    await cp(path.join(root, relative), path.join(packageDir, relative), { recursive: true });
  }
  await writeFile(path.join(packageDir, 'UPDATE.md'), [
    `# ${pkg.name} ${fromVersion} -> ${pkg.version}`,
    '',
    'This runtime-only update archive intentionally excludes node_modules.',
    'Use it only when package dependencies are unchanged; extract over the existing addon and restart Hydro.',
    '',
  ].join('\n'), 'utf8');
  await mkdir(releaseDir, { recursive: true });
  execFileSync('tar', ['-czf', output, '-C', temporary, 'package'], { stdio: 'inherit' });
  const bytes = readFileSync(output);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await writeFile(`${output}.sha256`, `${sha256}  ${filename}\n`, 'utf8');
  console.log(`${output}\nSHA256 ${sha256}`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
