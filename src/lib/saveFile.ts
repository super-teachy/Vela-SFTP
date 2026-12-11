import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { arrayBufferToBase64 } from './sftpCrypto';

function sanitizeOutputName(name: string): string {
  const base = name.split(/[/\\]/).pop() || 'vela-download.bin';
  const cleaned = base.replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '_').trim();
  return cleaned.length > 0 && cleaned !== '.' && cleaned !== '..' ? cleaned : 'vela-download.bin';
}

function triggerWebDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Saves a decrypted Blob to disk. On native Android (Capacitor), writes directly via
 * `@capacitor/filesystem` into `Documents/VelaSFTP/` in chunked base64 writes so
 * `blob:` URL downloads never stall in Android WebView. Falls back to `<a download>` on web.
 */
export async function saveDownloadedBlob(blob: Blob, fileName: string): Promise<string | null> {
  const safeName = sanitizeOutputName(fileName);
  if (!Capacitor.isNativePlatform()) {
    triggerWebDownload(blob, safeName);
    return null;
  }

  const relativePath = `VelaSFTP/${Date.now()}-${safeName}`;
  // 3 MB chunk size (multiple of 3 bytes so base64 encoding stays unpadded except possibly at EOF)
  const CHUNK_SIZE = 3 * 1024 * 1024;
  try {
    if (blob.size === 0) {
      await Filesystem.writeFile({
        path: relativePath,
        data: '',
        directory: Directory.Documents,
        recursive: true,
      });
      return `Documents/${relativePath}`;
    }

    let offset = 0;
    let first = true;
    while (offset < blob.size) {
      const end = Math.min(blob.size, offset + CHUNK_SIZE);
      const buf = await blob.slice(offset, end).arrayBuffer();
      const b64 = arrayBufferToBase64(buf);
      if (first) {
        await Filesystem.writeFile({
          path: relativePath,
          data: b64,
          directory: Directory.Documents,
          recursive: true,
        });
        first = false;
      } else {
        await Filesystem.appendFile({
          path: relativePath,
          data: b64,
          directory: Directory.Documents,
        });
      }
      offset = end;
    }
    return `Documents/${relativePath}`;
  } catch {
    triggerWebDownload(blob, safeName);
    return null;
  }
}
