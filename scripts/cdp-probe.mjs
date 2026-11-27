/**
 * Ask the running WebView what it has on screen, over the Chrome DevTools
 * Protocol. Used to verify the Android build without an image viewer.
 *
 * usage: node scripts/cdp-probe.mjs [port] [expression|@file.js]
 */
import { get } from 'node:http';
import { readFileSync } from 'node:fs';

const port = Number(process.argv[2] ?? 9222);
const given = process.argv[3] ?? '';
const shotMatch = given.match(/^@shot:(.+)$/);
// Long expressions survive better in a file: pass @tmp/probe.js instead of quoting.
const expression = shotMatch
  ? ''
  : given.startsWith('@')
    ? readFileSync(given.slice(1), 'utf8')
    : given ||
      `JSON.stringify({
    title: document.title,
    rootChildren: document.getElementById('root')?.childElementCount ?? -1,
    dropzone: Boolean(document.querySelector('.dropzone')),
    formatButtons: document.querySelectorAll('.format-btn').length,
    canvases: document.querySelectorAll('canvas').length,
    bodyBackground: getComputedStyle(document.body).backgroundColor,
    panels: [...document.querySelectorAll('.brand, .controls, .stage, .side')].length,
    innerText: document.body.innerText.slice(0, 400),
  })`;

function httpJson(path) {
  return new Promise((resolve, reject) => {
    // Plain http (not fetch) so a system HTTP proxy cannot hijack 127.0.0.1.
    get({ host: '127.0.0.1', port, path, timeout: 10000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(new Error(`bad json: ${body.slice(0, 200)}`));
        }
      });
    })
      .on('timeout', function () {
        this.destroy(new Error('timeout'));
      })
      .on('error', reject);
  });
}

const list = await httpJson('/json/list');
const page = list.find((entry) => entry.type === 'page');
if (!page) {
  console.error('no page target; targets:', list.map((entry) => entry.type).join(','));
  process.exit(1);
}
console.log(`target ${page.url}`);

const socket = new WebSocket(page.webSocketDebuggerUrl);
const request = shotMatch
  ? { id: 1, method: 'Page.captureScreenshot', params: { format: 'png', captureBeyondViewport: false } }
  : {
      id: 1,
      method: 'Runtime.evaluate',
      params: { expression, returnByValue: true, awaitPromise: true },
    };

const reply = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), 20000);
  socket.addEventListener('open', () => socket.send(JSON.stringify(request)));
  socket.addEventListener('message', (event) => {
    const data = JSON.parse(event.data);
    if (data.id !== 1) return;
    clearTimeout(timer);
    resolve(data);
    socket.close();
  });
  socket.addEventListener('error', (error) => {
    clearTimeout(timer);
    reject(error);
  });
});

if (shotMatch) {
  const data = reply.result?.data;
  if (!data) {
    console.error('no screenshot data', reply.error ?? '');
    process.exit(1);
  }
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { dirname } = await import('node:path');
  mkdirSync(dirname(shotMatch[1]), { recursive: true });
  writeFileSync(shotMatch[1], Buffer.from(data, 'base64'));
  console.log(`wrote ${shotMatch[1]}`);
  process.exit(0);
}

if (reply.error) {
  console.error('cdp error', reply.error);
  process.exit(1);
}
const result = reply.result?.result;
if (result?.subtype === 'error') {
  console.error('page threw:', result.description);
  process.exit(1);
}
const value = result?.value;
try {
  console.log(JSON.stringify(JSON.parse(value), null, 2));
} catch {
  console.log(value);
}
