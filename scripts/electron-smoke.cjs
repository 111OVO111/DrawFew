/**
 * Headless smoke test for the desktop build: boots Electron, loads the built
 * UI, fails on load errors or console errors, and checks that the app mounted.
 *
 *   npx electron scripts/electron-smoke.cjs
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');

const problems = [];
let finished = false;

function done(code) {
  if (finished) return;
  finished = true;
  app.exit(code);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 820,
    webPreferences: {
      preload: path.join(__dirname, '..', 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.webContents.on('console-message', (_event, level, message) => {
    // Electron's own security banner only appears while unpackaged; everything
    // else at warning level or above is a real problem.
    if (level >= 2 && !message.includes('Electron Security Warning')) {
      problems.push(`console[${level}]: ${message}`);
    }
  });
  win.webContents.on('did-fail-load', (_event, code, description) => {
    problems.push(`did-fail-load ${code} ${description}`);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    problems.push(`render-process-gone ${details.reason}`);
  });

  await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));

  // Give React a moment to mount and run its first effects.
  await new Promise((resolve) => setTimeout(resolve, 2500));

  const state = await win.webContents.executeJavaScript(`(() => {
    const heading = document.querySelector('.brand h1');
    const canvas = document.querySelector('canvas.stitch-canvas');
    const buttons = [...document.querySelectorAll('.format-btn')].map((b) => b.textContent.trim());
    return {
      title: heading ? heading.textContent : null,
      hasCanvas: Boolean(canvas),
      buttons,
      bridge: typeof window.drawfew === 'object' && typeof window.drawfew.saveFile === 'function',
      bodyLength: document.body.innerText.length,
    };
  })()`);

  console.log(JSON.stringify(state, null, 2));

  if (!state.title) problems.push('app did not mount: no .brand h1');
  if (!state.hasCanvas) problems.push('stitch canvas missing');
  // Every format in src/core/format/index.ts gets a top-bar button.
  if (state.buttons.length !== 8) problems.push(`expected 8 format buttons, got ${state.buttons.length}`);
  if (!state.bridge) problems.push('preload bridge not exposed');

  if (problems.length > 0) {
    console.error('SMOKE FAILED');
    for (const problem of problems) console.error(` - ${problem}`);
    done(1);
    return;
  }
  console.log('SMOKE OK');

  // ---- phase 2: feed a real image through the whole UI ---------------------
  const samplePath = path.join(__dirname, '..', 'tmp', 'preview-source.png');
  if (require('node:fs').existsSync(samplePath)) {
    const b64 = require('node:fs').readFileSync(samplePath).toString('base64');
    const run = await win.webContents.executeJavaScript(`(async () => {
      const bin = Uint8Array.from(atob('${b64}'), (c) => c.charCodeAt(0));
      const file = new File([bin], 'smoke.png', { type: 'image/png' });
      const input = document.querySelector('.dropzone input[type=file]');
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 3000));

      const canvas = document.querySelector('canvas.stitch-canvas');
      const ctx = canvas.getContext('2d');
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let ink = 0;
      for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 0) ink += 1;

      return {
        stats: document.querySelector('.stats')?.innerText ?? '',
        threads: document.querySelectorAll('.threads li').length,
        canvasPixels: canvas.width * canvas.height,
        ink,
        error: document.querySelector('.error-bar')?.innerText ?? null,
      };
    })()`);

    console.log(JSON.stringify({ ...run, stats: run.stats.split('\n') }, null, 2));
    if (run.error) problems.push(`ui error: ${run.error}`);
    if (!run.stats.includes('针')) problems.push('stats did not update after loading an image');
    if (run.threads < 2) problems.push(`expected several threads, got ${run.threads}`);
    if (run.ink < run.canvasPixels * 0.02) problems.push('stitch canvas looks empty');

    if (problems.length > 0) {
      console.error('E2E FAILED');
      for (const problem of problems) console.error(` - ${problem}`);
      done(1);
      return;
    }
    console.log('E2E OK');
  }

  done(0);
});

setTimeout(() => {
  console.error('SMOKE TIMEOUT');
  done(1);
}, 30000);
