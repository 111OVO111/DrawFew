// Capacitor copies the web bundle into the Android project but never removes
// the bundles from earlier builds, so every install would carry a dozen dead
// hashed chunks. Clear the copy target first, then let `cap sync` refill it.
import { rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const target = join('android', 'app', 'src', 'main', 'assets', 'public');
await rm(target, { recursive: true, force: true });
console.log(`cleared ${target}`);

const result = spawnSync('npx', ['cap', 'sync', 'android'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, NODE_OPTIONS: '' },
});
process.exit(result.status ?? 1);
