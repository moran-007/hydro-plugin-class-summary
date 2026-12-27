import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const releaseDir = process.env.CLASS_SUMMARY_RELEASE_DIR
  ? path.resolve(process.env.CLASS_SUMMARY_RELEASE_DIR) : path.join(root, 'release');
const name = `${pkg.name}-${pkg.version}-source.tgz`, target = path.join(releaseDir, name);
if (existsSync(target)) throw new Error('This version already has an original source archive; do not overwrite it.');
// List portable docs and scripts individually to keep machine-specific test material out of a source release.
const include = [
  'src', 'types', 'templates', 'assets', 'test', '.gitignore',
  'scripts/build-source-package.mjs', 'scripts/build-update-package.mjs', 'scripts/template-check.mjs',
  'docs/attendance-summary-0.7.2.md', 'docs/classroom-profile-learning.md', 'docs/statistics-integration.md',
  'docs/summary-unification-0.7.8.md', 'docs/output-token-options-0.7.9.md',
  'index.js', 'package.json', 'package-lock.json', 'tsconfig.json', 'vitest.config.ts', 'README.md', 'UPDATE.md', 'LICENSE',
];
mkdirSync(releaseDir, { recursive: true });
execFileSync('tar', ['-czf', target, '-C', root, ...include], { stdio: 'inherit' });
const hash = createHash('sha256').update(readFileSync(target)).digest('hex');
writeFileSync(target + '.sha256', `${hash}  ${name}\n`);
console.log(`${target}\nSHA256 ${hash}`);
