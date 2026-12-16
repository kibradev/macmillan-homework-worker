import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const distDir = join(root, 'dist');
const manifest = JSON.parse(readFileSync(join(distDir, 'manifest.json'), 'utf8'));
const zipName = `macmillan-homework-worker-v${manifest.version}.zip`;
const outPath = join(root, zipName);

if (existsSync(outPath)) rmSync(outPath);

if (process.platform === 'win32') {
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${distDir}\\*' -DestinationPath '${outPath}' -Force`,
    ],
    { stdio: 'inherit' }
  );
} else {
  execFileSync('zip', ['-r', outPath, '.'], { cwd: distDir, stdio: 'inherit' });
}

console.log(`Created ${zipName}`);
