const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');

/** @type {BrowserWindow | null} */
let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 620,
    backgroundColor: '#101218',
    title: '几笔 DrawFew',
    icon: path.join(__dirname, 'icon.ico'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));

  // Keep external links out of the app window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('save-file', async (_event, payload) => {
  const name = typeof payload?.name === 'string' ? payload.name : 'design.pes';
  const data = payload?.data;
  if (!data) return { saved: false, error: 'no data' };

  const extension = path.extname(name).replace('.', '') || 'pes';
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: '保存刺绣文件',
    defaultPath: path.join(app.getPath('documents'), name),
    filters: [
      { name: `${extension.toUpperCase()} 刺绣文件`, extensions: [extension] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (canceled || !filePath) return { saved: false };

  try {
    await fs.writeFile(filePath, Buffer.from(data));
    return { saved: true, filePath };
  } catch (error) {
    return { saved: false, error: String(error) };
  }
});

ipcMain.handle('save-many', async (_event, files) => {
  if (!Array.isArray(files) || files.length === 0) return { saved: 0 };
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: '选择导出文件夹',
    properties: ['openDirectory', 'createDirectory'],
  });
  const dir = canceled ? null : filePaths[0];
  if (!dir) return { saved: 0 };

  let saved = 0;
  for (const file of files) {
    if (!file?.name || !file?.data) continue;
    await fs.writeFile(path.join(dir, file.name), Buffer.from(file.data));
    saved += 1;
  }
  return { saved, dir };
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
