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
 * Saves a decrypted Blob to disk. On native Android (`window.VelaNative`), writes directly via
 * `openSaveStream` / `appendChunkBase64` / `closeSaveStream` into `Downloads/VelaSFTP`
 * in chunked base64 writes so `blob:` downloads never freeze WebView. Falls back to `<a download>` on web.
 */
export async function saveDownloadedBlob(blob: Blob, fileName: string): Promise<string | null> {
  const safeName = sanitizeOutputName(fileName);
  if (typeof window !== 'undefined' && typeof (window as any).VelaNative !== 'undefined') {
    const vn = (window as any).VelaNative;
    if (typeof vn.openSaveStream === 'function') {
      try {
        const handleId = vn.openSaveStream(safeName, blob.type || 'application/octet-stream');
        if (handleId && handleId.length > 0) {
          const CHUNK_SIZE = 1 * 1024 * 1024;
          let offset = 0;
          while (offset < blob.size) {
            const end = Math.min(blob.size, offset + CHUNK_SIZE);
            const buf = await blob.slice(offset, end).arrayBuffer();
            const b64 = arrayBufferToBase64(buf);
            vn.appendChunkBase64(handleId, b64);
            offset = end;
          }
          const finalPath = vn.closeSaveStream(handleId);
          return finalPath || `Downloads/VelaSFTP/${safeName}`;
        }
      } catch {
        // fallback to web download
      }
    }
  }

  triggerWebDownload(blob, safeName);
  return null;
}
