import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { pruneStaleChunkDirectories } from '../src/server/chunkStorage';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test('prunes only expired session directories and is safe when the root is missing', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vela-chunks-test-'));
  temporaryRoots.push(root);
  const expired = path.join(root, 'expired-session');
  const active = path.join(root, 'active-session');
  const live = path.join(root, 'live-session');
  await mkdir(expired);
  await mkdir(active);
  await mkdir(live);
  await writeFile(path.join(expired, 'chunk.bin'), 'encrypted');
  await writeFile(path.join(active, 'chunk.bin'), 'encrypted');
  await writeFile(path.join(live, 'chunk.bin'), 'encrypted');

  const now = Date.now();
  await utimes(expired, (now - 60_000) / 1000, (now - 60_000) / 1000);
  await utimes(active, now / 1000, now / 1000);
  await utimes(live, (now - 60_000) / 1000, (now - 60_000) / 1000);

  assert.equal(await pruneStaleChunkDirectories(root, 30_000, now, new Set(['live-session'])), 1);
  assert.deepEqual((await readdir(root)).sort(), ['active-session', 'live-session']);
  assert.equal(await pruneStaleChunkDirectories(path.join(root, 'missing'), 30_000, now), 0);
});

test('removes all non-preserved session directories when the age limit is zero', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vela-chunks-startup-test-'));
  temporaryRoots.push(root);
  await mkdir(path.join(root, 'orphaned'));
  await mkdir(path.join(root, 'preserved'));

  assert.equal(await pruneStaleChunkDirectories(root, 0, Date.now(), new Set(['preserved'])), 1);
  assert.deepEqual(await readdir(root), ['preserved']);
});
