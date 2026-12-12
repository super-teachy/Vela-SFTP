import { lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

export async function pruneStaleChunkDirectories(
  root: string,
  maxAgeMs: number,
  now = Date.now(),
  preserveNames: ReadonlySet<string> = new Set()
): Promise<number> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }

  let removed = 0;
  for (const entry of entries) {
    if (preserveNames.has(entry.name)) continue;
    const entryPath = path.join(root, entry.name);
    let metadata;
    try {
      metadata = await lstat(entryPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (maxAgeMs > 0 && now - metadata.mtimeMs <= maxAgeMs) continue;

    await rm(entryPath, { recursive: entry.isDirectory(), force: true });
    removed += 1;
  }
  return removed;
}
