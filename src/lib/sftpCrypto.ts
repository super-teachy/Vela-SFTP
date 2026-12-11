export interface EphemeralIdentity {
  keyPair: CryptoKeyPair;
  publicKeyJwk: JsonWebKey;
  fingerprint: string;
}

export function arrayBufferToBase64(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bufferToHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function generateEphemeralIdentity(): Promise<EphemeralIdentity> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  );

  const publicKeyJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const rawPub = await crypto.subtle.exportKey('raw', keyPair.publicKey);
  const digest = await crypto.subtle.digest('SHA-256', rawPub);
  const fingerprint = 'SHA256:' + arrayBufferToBase64(digest).replace(/=+$/, '').slice(0, 32);

  return { keyPair, publicKeyJwk, fingerprint };
}

export async function createLocalAesKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function deriveSharedAesKey(
  localPrivateKey: CryptoKey,
  peerPublicKeyJwk: JsonWebKey,
  sessionCode: string
): Promise<CryptoKey> {
  const peerPublicKey = await crypto.subtle.importKey(
    'jwk',
    peerPublicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerPublicKey },
    localPrivateKey,
    256
  );

  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const encoder = new TextEncoder();

  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode(`vela-sftp-salt-${sessionCode}`),
      info: encoder.encode('vela-sftp-aes-256-gcm-v1'),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

function readWithFileReader(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error('File could not be read as binary data.'));
      }
    };
    reader.onerror = () => {
      reject(reader.error || new Error('File could not be read.'));
    };
    reader.readAsArrayBuffer(blob);
  });
}

export function formatFileReadError(err: unknown, fileName?: string): string {
  const label = fileName ? `"${fileName}"` : 'the selected file';
  const rawMsg = err instanceof Error ? err.message : String(err || '');
  const isPermOrStale =
    (err instanceof DOMException && err.name === 'NotReadableError') ||
    /could not be read|permission|notreadable/i.test(rawMsg);

  if (isPermOrStale) {
    return `Could not read ${label} because its file permission expired or the file changed on disk. Please select it again.`;
  }
  return rawMsg || `Could not read ${label}. Please select the file again.`;
}

/**
 * Resiliently reads a Blob/File (or byte slice) into an ArrayBuffer.
 * Falls back to FileReader when Blob.arrayBuffer() encounters transient browser/WebView permission errors.
 */
export async function readBlobSlice(
  blob: Blob,
  start?: number,
  end?: number
): Promise<ArrayBuffer> {
  const target = start !== undefined || end !== undefined ? blob.slice(start, end) : blob;
  if (target.size === 0) {
    return new ArrayBuffer(0);
  }
  try {
    return await target.arrayBuffer();
  } catch (primaryErr) {
    try {
      return await readWithFileReader(target);
    } catch {
      const fileName = blob instanceof File ? blob.name : undefined;
      throw new Error(formatFileReadError(primaryErr, fileName));
    }
  }
}

export const SAFE_MEMORY_SNAPSHOT_BYTES = 64 * 1024 * 1024; // 64 MB

/**
 * Immediately snapshots files <= maxSnapshotBytes into memory-backed File objects while the
 * user-gesture file handle is fresh (preventing Chrome/Android NotReadableError later).
 * For larger files (> 64 MB up to 10 GB), probes the first 64 bytes to confirm readability
 * without buffering the full file in RAM.
 */
export async function trySnapshotFile(
  file: File,
  maxSnapshotBytes = SAFE_MEMORY_SNAPSHOT_BYTES
): Promise<{ file: File; readable: boolean; error?: string }> {
  try {
    if (file.size === 0) {
      return { file: new File([], file.name, { type: file.type, lastModified: file.lastModified }), readable: true };
    }
    if (file.size <= maxSnapshotBytes) {
      const buf = await readBlobSlice(file);
      const cloned = new File([buf], file.name, {
        type: file.type || 'application/octet-stream',
        lastModified: file.lastModified,
      });
      return { file: cloned, readable: true };
    }
    // Probe first 64 bytes for multi-hundred-MB / multi-GB files so we fail fast on directory stubs
    await readBlobSlice(file, 0, Math.min(64, file.size));
    return { file, readable: true };
  } catch (err) {
    return { file, readable: false, error: formatFileReadError(err, file.name) };
  }
}

export async function computeSha256(file: Blob): Promise<string> {
  const buffer = await readBlobSlice(file);
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return bufferToHex(digest);
}

export async function encryptChunk(
  aesKey: CryptoKey,
  plainChunk: ArrayBuffer
): Promise<{ ciphertext: ArrayBuffer; ivBase64: string; durationMs: number }> {
  const start = performance.now();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    plainChunk
  );
  const durationMs = Math.max(0.2, performance.now() - start);
  return {
    ciphertext,
    ivBase64: arrayBufferToBase64(iv),
    durationMs,
  };
}

export async function decryptChunk(
  aesKey: CryptoKey,
  ciphertext: ArrayBuffer,
  ivBase64: string
): Promise<ArrayBuffer> {
  const ivBytes = base64ToUint8Array(ivBase64);
  const ivBuffer = ivBytes.buffer.slice(ivBytes.byteOffset, ivBytes.byteOffset + ivBytes.byteLength) as ArrayBuffer;
  return crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(ivBuffer) },
    aesKey,
    ciphertext
  );
}

export function arrayBufferToBase64Url(buffer: ArrayBuffer | Uint8Array): string {
  return arrayBufferToBase64(buffer).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToUint8Array(base64Url: string): Uint8Array {
  const padded = base64Url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return base64ToUint8Array(padded + '='.repeat(padLen));
}

export async function generateGlobalShareKey(): Promise<{ key: CryptoKey; keyBase64Url: string }> {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
  const raw = await crypto.subtle.exportKey('raw', key);
  return { key, keyBase64Url: arrayBufferToBase64Url(raw) };
}

export async function importGlobalShareKey(keyBase64Url: string): Promise<CryptoKey> {
  const rawBytes = base64UrlToUint8Array(keyBase64Url);
  const rawBuf = rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength) as ArrayBuffer;
  return crypto.subtle.importKey('raw', rawBuf, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export const STANDARD_PBKDF2_ITERATIONS = 200_000;
export const FOLDER_HIGH_SECURITY_PBKDF2_ITERATIONS = 310_000;

export interface PasswordStrengthResult {
  valid: boolean;
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Empty' | 'Weak' | 'Fair' | 'Strong' | 'High Security';
  checks: {
    minLength: boolean;
    hasUpper: boolean;
    hasLower: boolean;
    hasNumber: boolean;
    hasSymbol: boolean;
  };
}

export function evaluateFolderPasswordStrength(password: string): PasswordStrengthResult {
  const checks = {
    minLength: password.length >= 12,
    hasUpper: /[A-Z]/.test(password),
    hasLower: /[a-z]/.test(password),
    hasNumber: /[0-9]/.test(password),
    hasSymbol: /[^A-Za-z0-9\s]/.test(password),
  };

  if (password.length === 0) {
    return { valid: false, score: 0, label: 'Empty', checks };
  }

  const classCount = [checks.hasUpper, checks.hasLower, checks.hasNumber, checks.hasSymbol].filter(
    Boolean
  ).length;
  const valid = checks.minLength && classCount === 4;

  if (valid && password.length >= 14) {
    return { valid: true, score: 4, label: 'High Security', checks };
  }
  if (valid) {
    return { valid: true, score: 3, label: 'Strong', checks };
  }
  if (password.length >= 8 && classCount >= 3) {
    return { valid: false, score: 2, label: 'Fair', checks };
  }
  return { valid: false, score: 1, label: 'Weak', checks };
}

function pickRandomChar(charset: string): string {
  const maxByte = Math.floor(256 / charset.length) * charset.length;
  const buf = new Uint8Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < maxByte) {
      return charset[buf[0] % charset.length];
    }
  }
}

export function generateHighSecurityPassword(length = 18): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*()-_=+[]?';
  const all = upper + lower + digits + symbols;

  const chars: string[] = [
    pickRandomChar(upper),
    pickRandomChar(upper),
    pickRandomChar(lower),
    pickRandomChar(lower),
    pickRandomChar(digits),
    pickRandomChar(digits),
    pickRandomChar(symbols),
    pickRandomChar(symbols),
  ];

  while (chars.length < Math.max(14, length)) {
    chars.push(pickRandomChar(all));
  }

  // Cryptographic Fisher-Yates shuffle
  const rand = new Uint32Array(chars.length);
  crypto.getRandomValues(rand);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = rand[i] % (i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }

  return chars.join('');
}

async function derivePassphraseKey(
  passphrase: string,
  urlFragmentSecret: string,
  salt: Uint8Array,
  iterations: number
): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  // Combine both user passphrase AND URL fragment secret so neither server nor brute-forcer alone can unlock
  const combined = encoder.encode(`${passphrase}::${urlFragmentSecret}`);
  const baseKey = await crypto.subtle.importKey('raw', combined, 'PBKDF2', false, ['deriveKey']);
  const saltBuf = salt.buffer.slice(salt.byteOffset, salt.byteOffset + salt.byteLength) as ArrayBuffer;
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBuf,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function wrapShareKeyWithPassphrase(
  fileKey: CryptoKey,
  passphrase: string,
  iterations = STANDARD_PBKDF2_ITERATIONS
): Promise<{
  fragmentToken: string;
  pbkdf2SaltBase64: string;
  wrappedKeyBase64: string;
  wrapIvBase64: string;
  pbkdf2Iterations: number;
}> {
  const fragmentBytes = crypto.getRandomValues(new Uint8Array(16));
  const fragmentToken = arrayBufferToBase64Url(fragmentBytes);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const wrapIv = crypto.getRandomValues(new Uint8Array(12));
  const kek = await derivePassphraseKey(passphrase, fragmentToken, salt, iterations);
  const rawFileKey = await crypto.subtle.exportKey('raw', fileKey);
  const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: wrapIv }, kek, rawFileKey);

  return {
    fragmentToken,
    pbkdf2SaltBase64: arrayBufferToBase64(salt),
    wrappedKeyBase64: arrayBufferToBase64(wrapped),
    wrapIvBase64: arrayBufferToBase64(wrapIv),
    pbkdf2Iterations: iterations,
  };
}

export async function unwrapShareKeyWithPassphrase(
  passphrase: string,
  fragmentToken: string,
  pbkdf2SaltBase64: string,
  wrappedKeyBase64: string,
  wrapIvBase64: string,
  iterations = STANDARD_PBKDF2_ITERATIONS
): Promise<CryptoKey> {
  const salt = base64ToUint8Array(pbkdf2SaltBase64);
  const wrapped = base64ToUint8Array(wrappedKeyBase64);
  const wrapIv = base64ToUint8Array(wrapIvBase64);
  const kek = await derivePassphraseKey(passphrase, fragmentToken, salt, iterations);
  const wrappedBuf = wrapped.buffer.slice(wrapped.byteOffset, wrapped.byteOffset + wrapped.byteLength) as ArrayBuffer;
  const ivBuf = wrapIv.buffer.slice(wrapIv.byteOffset, wrapIv.byteOffset + wrapIv.byteLength) as ArrayBuffer;
  const rawFileKey = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(ivBuf) },
    kek,
    wrappedBuf
  );
  return crypto.subtle.importKey('raw', rawFileKey, { name: 'AES-GCM', length: 256 }, false, [
    'decrypt',
  ]);
}

export async function encryptJsonPayload(
  aesKey: CryptoKey,
  payload: unknown
): Promise<{ ciphertextBase64: string; ivBase64: string }> {
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, encoded);
  return {
    ciphertextBase64: arrayBufferToBase64(ciphertext),
    ivBase64: arrayBufferToBase64(iv),
  };
}

export async function decryptJsonPayload<T>(
  aesKey: CryptoKey,
  ciphertextBase64: string,
  ivBase64: string
): Promise<T> {
  const cipherBytes = base64ToUint8Array(ciphertextBase64);
  const ivBytes = base64ToUint8Array(ivBase64);
  const cipherBuf = cipherBytes.buffer.slice(
    cipherBytes.byteOffset,
    cipherBytes.byteOffset + cipherBytes.byteLength
  ) as ArrayBuffer;
  const ivBuf = ivBytes.buffer.slice(ivBytes.byteOffset, ivBytes.byteOffset + ivBytes.byteLength) as ArrayBuffer;
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(ivBuf) },
    aesKey,
    cipherBuf
  );
  const text = new TextDecoder().decode(plainBuf);
  return JSON.parse(text) as T;
}

function buildBinaryPayload(byteLength: number, seedByte: number): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(byteLength);
  const out = new Uint8Array(buffer);
  const block = new Uint8Array(65536);
  for (let i = 0; i < block.length; i++) {
    block[i] = (i * 31 + seedByte) & 0xff;
  }
  for (let offset = 0; offset < byteLength; offset += block.length) {
    const sliceLen = Math.min(block.length, byteLength - offset);
    out.set(block.subarray(0, sliceLen), offset);
  }
  return out;
}

export function createSampleTransferBatch(): File[] {
  const specs = [
    { name: 'Pixel9_Pro_RAW_0418.dng', sizeMB: 9.5, type: 'image/x-adobe-dng', seed: 17 },
    { name: 'Studio_Field_Master.wav', sizeMB: 7.2, type: 'audio/wav', seed: 53 },
    { name: 'Android_App_Release.apk', sizeMB: 11.4, type: 'application/vnd.android.package-archive', seed: 89 },
    { name: 'Architecture_Notes.pdf', sizeMB: 3.6, type: 'application/pdf', seed: 131 },
  ];

  return specs.map((spec) => {
    const bytes = buildBinaryPayload(Math.round(spec.sizeMB * 1024 * 1024), spec.seed);
    return new File([bytes], spec.name, {
      type: spec.type,
      lastModified: Date.now(),
    });
  });
}

export interface FolderSelectedFile {
  file: File;
  relativePath: string;
}

/**
 * Safely collects dropped files and recursively traverses dropped folders via FileSystemEntry,
 * skipping unreadable directory stubs so dropping a folder never causes NotReadableError.
 */
export async function collectDroppedFiles(
  dataTransfer: DataTransfer
): Promise<{ isFolderDrop: boolean; folderName: string; files: FolderSelectedFile[] }> {
  const items = Array.from(dataTransfer.items || []);
  const collected: FolderSelectedFile[] = [];
  let rootFolderName = 'Shared_Folder';
  let isFolderDrop = false;

  type FsEntryLike = {
    isFile: boolean;
    isDirectory: boolean;
    name: string;
    file?: (cb: (f: File) => void, err?: () => void) => void;
    createReader?: () => {
      readEntries: (cb: (entries: FsEntryLike[]) => void, err?: () => void) => void;
    };
  };

  // Capture all entries synchronously before any await (DataTransferItemList clears after drop event)
  const entries: FsEntryLike[] = [];
  for (const item of items) {
    const withEntry = item as DataTransferItem & { webkitGetAsEntry?: () => FsEntryLike | null };
    const entry = typeof withEntry.webkitGetAsEntry === 'function' ? withEntry.webkitGetAsEntry() : null;
    if (entry) {
      entries.push(entry);
    }
  }

  const walkEntry = async (entry: FsEntryLike, prefix: string): Promise<void> => {
    if (entry.isFile && entry.file) {
      const file = await new Promise<File | null>((resolve) => {
        entry.file!(
          (f) => resolve(f),
          () => resolve(null)
        );
      });
      if (file) {
        const rel = prefix ? `${prefix}/${file.name}` : file.name;
        collected.push({ file, relativePath: rel });
      }
      return;
    }
    if (entry.isDirectory && entry.createReader) {
      const reader = entry.createReader();
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      while (true) {
        const batch = await new Promise<FsEntryLike[]>((resolve) => {
          reader.readEntries(
            (batchEntries) => resolve(batchEntries),
            () => resolve([])
          );
        });
        if (batch.length === 0) break;
        for (const child of batch) {
          await walkEntry(child, nextPrefix);
        }
      }
    }
  };

  if (entries.length > 0) {
    for (const entry of entries) {
      if (entry.isDirectory) {
        isFolderDrop = true;
        if (rootFolderName === 'Shared_Folder') {
          rootFolderName = entry.name || 'Shared_Folder';
        }
      }
      await walkEntry(entry, '');
    }
  } else {
    for (const file of Array.from(dataTransfer.files || [])) {
      const withRel = file as File & { webkitRelativePath?: string };
      const rel = withRel.webkitRelativePath || file.name;
      collected.push({ file, relativePath: rel });
    }
  }

  const prefixWithSlash = `${rootFolderName}/`;
  const normalized = collected.map((item) => ({
    file: item.file,
    relativePath:
      isFolderDrop && item.relativePath.startsWith(prefixWithSlash)
        ? item.relativePath.slice(prefixWithSlash.length)
        : item.relativePath,
  }));

  return { isFolderDrop, folderName: rootFolderName, files: normalized };
}

export function createSampleFolderBundle(): { folderName: string; files: FolderSelectedFile[] } {
  const batch = createSampleTransferBatch();
  const subPaths = [
    'Photos/RAW/Pixel9_Pro_RAW_0418.dng',
    'Audio/Studio_Field_Master.wav',
    'Builds/Android_App_Release.apk',
    'Docs/Architecture_Notes.pdf',
  ];

  return {
    folderName: 'Pixel9_Project_Transfer',
    files: batch.map((file, idx) => ({
      file,
      relativePath: subPaths[idx] || file.name,
    })),
  };
}
