/**
 * Assemble a portable Windows build without electron-builder.
 *
 * electron-builder is the normal path (`npm run desktop:build`), but it can hang
 * while copying the Electron runtime in restricted environments. This script
 * reproduces the same layout by hand: the Electron runtime next to an
 * `resources/app` folder that holds our main process and the web bundle.
 *
 * If the target folder cannot be removed (a crashed instance of the app can hold
 * a handle on `resources/default_app.asar` long after its processes are gone),
 * the script falls back to refreshing `resources/app` in place instead of
 * failing — the Electron runtime next to it is already the right one.
 *
 * usage: node scripts/package-desktop.mjs
 */
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const outDir = join(root, 'release', 'DrawFew');
const electronDist = join(root, 'node_modules', 'electron', 'dist');
const appDir = join(outDir, 'resources', 'app');

if (!existsSync(electronDist)) {
  console.error('electron runtime missing — run: node node_modules/electron/install.js');
  process.exit(1);
}
if (!existsSync(join(root, 'dist', 'index.html'))) {
  console.error('web bundle missing — run: npm run build');
  process.exit(1);
}

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

console.log(`assembling ${outDir}`);
// A previous run may have left a second copy of the 200 MB launcher behind, so
// the folder is rebuilt from scratch instead of merged into. When a stale lock
// blocks that, fall back to replacing only the app payload — the runtime files
// are identical between runs anyway.
let fresh = true;
try {
  await rm(outDir, { recursive: true, force: true });
} catch (error) {
  fresh = false;
  console.warn(`target is locked (${error.code ?? error.message}) — refreshing resources/app in place`);
}
await mkdir(outDir, { recursive: true });
if (fresh) {
  await cp(electronDist, outDir, { recursive: true });
} else {
  // Copy entry by entry so one locked file cannot abort the whole runtime.
  for (const name of await readdir(electronDist)) {
    try {
      await cp(join(electronDist, name), join(outDir, name), { recursive: true, force: true });
    } catch (error) {
      console.warn(`skipped ${name} (${error.code ?? error.message})`);
    }
  }
}

// The launcher has to be named after the app; Electron does not care. Copy then
// drop the original so the payload is not shipped twice (~200 MB).
// A running instance locks DrawFew.exe; the launcher is identical between runs,
// so keep the existing one instead of aborting the whole build.
const exe = join(outDir, 'electron.exe');
if (existsSync(exe)) {
  try {
    await cp(exe, join(outDir, 'DrawFew.exe'));
    await rm(exe);
  } catch (error) {
    console.warn(`launcher locked (${error.code ?? error.message}) — keeping existing DrawFew.exe`);
    await rm(exe, { force: true }).catch(() => {});
  }
}

// Drop the old payload so no stale bundle survives; only `dist` is rewritten.
await rm(appDir, { recursive: true, force: true });
await mkdir(join(appDir, 'electron'), { recursive: true });
await cp(join(root, 'electron', 'main.cjs'), join(appDir, 'electron', 'main.cjs'));
await cp(join(root, 'electron', 'preload.cjs'), join(appDir, 'electron', 'preload.cjs'));
await cp(join(root, 'dist'), join(appDir, 'dist'), { recursive: true });

// Written by hand (not copied) so the whitespace and encoding stay exact.
const appManifest = {
  name: 'drawfew',
  productName: 'DrawFew',
  version: pkg.version,
  description: pkg.description,
  main: 'electron/main.cjs',
  author: pkg.author ?? 'DrawFew',
};
await writeFile(join(appDir, 'package.json'), `${JSON.stringify(appManifest, null, 2)}\n`, 'utf8');

console.log('done — run release\\DrawFew\\DrawFew.exe');
