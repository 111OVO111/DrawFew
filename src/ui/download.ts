export interface FilePayload {
  name: string;
  data: Uint8Array;
}

interface DesktopBridge {
  platform?: string;
  saveFile?: (name: string, data: Uint8Array) => Promise<unknown>;
  saveMany?: (files: FilePayload[]) => Promise<unknown>;
}

function bridge(): DesktopBridge | undefined {
  return (window as unknown as { drawfew?: DesktopBridge }).drawfew;
}

function isNative(): boolean {
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

function toBlob(bytes: Uint8Array): Blob {
  // Copy into a fresh buffer so the Blob does not alias a subarray view.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: 'application/octet-stream' });
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Phones have no download shelf, so the files go to the app cache and then into
 * the system share sheet, where "保存到文件" writes them anywhere the user likes.
 */
async function saveOnDevice(files: FilePayload[]): Promise<void> {
  const { Filesystem, Directory } = await import('@capacitor/filesystem');
  const { Share } = await import('@capacitor/share');

  const uris: string[] = [];
  for (const file of files) {
    const result = await Filesystem.writeFile({
      path: `DrawFew/${file.name}`,
      data: toBase64(file.data),
      directory: Directory.Cache,
      recursive: true,
    });
    uris.push(result.uri);
  }

  await Share.share({
    title: '导出刺绣文件',
    text: files.length === 1 ? files[0]!.name : `${files.length} 个刺绣文件`,
    files: uris,
    dialogTitle: '导出 DrawFew 文件',
  });
}

function downloadInBrowser(bytes: Uint8Array, fileName: string): void {
  const url = URL.createObjectURL(toBlob(bytes));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoke late: some browsers cancel the download if the URL dies too early.
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Hand one file to the user: a save dialog on the desktop, share sheet on a phone. */
export async function saveBytes(bytes: Uint8Array, fileName: string): Promise<void> {
  const api = bridge();
  if (api?.saveFile) {
    await api.saveFile(fileName, bytes);
    return;
  }
  if (isNative()) {
    await saveOnDevice([{ name: fileName, data: bytes }]);
    return;
  }
  downloadInBrowser(bytes, fileName);
}

/**
 * Save a batch. The desktop build asks for one folder and writes everything
 * into it; phones share the whole set at once; the browser gets one download
 * per file.
 */
export async function saveManyFiles(files: FilePayload[]): Promise<void> {
  const api = bridge();
  if (api?.saveMany) {
    await api.saveMany(files);
    return;
  }
  if (isNative()) {
    await saveOnDevice(files);
    return;
  }
  for (const file of files) {
    downloadInBrowser(file.data, file.name);
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}
