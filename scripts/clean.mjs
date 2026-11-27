/**
 * Prune build output directories. Kept as a script because some environments
 * block recursive deletes from inside build tools, so this is the one place
 * that is allowed to empty them.
 */
import { rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const targets = ['dist', 'release', 'tmp'];

for (const target of targets) {
  if (!existsSync(target)) continue;
  await rm(target, { recursive: true, force: true });
  console.log(`removed ${target}`);
}
