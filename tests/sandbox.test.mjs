import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-root-'));
const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-outside-'));
process.env.ASSISTANT_WORKSPACE_ROOT = root;

const sandbox = await import('../scripts/lib/sandbox.mjs');

test('rejects parent traversal', () => {
  assert.throws(() => sandbox.normalizeRelative('../etc/passwd'), /parent segments/);
  assert.throws(() => sandbox.normalizeRelative('docs/../../etc/passwd'), /parent segments/);
});

test('rejects absolute paths', () => {
  assert.throws(() => sandbox.normalizeRelative('/etc/passwd'), /absolute paths/);
  assert.throws(() => sandbox.normalizeRelative('C:\\Windows\\system32'), /absolute paths/);
});

test('rejects null bytes and hidden entries', () => {
  assert.throws(() => sandbox.normalizeRelative('notes\u0000.md'), /null byte/);
  assert.throws(() => sandbox.normalizeRelative('.ssh/id_rsa'), /hidden entries/);
});

test('accepts a normal relative path', () => {
  assert.equal(sandbox.normalizeRelative('notes/2026-12-29.md'), 'notes/2026-12-29.md');
  assert.equal(sandbox.normalizeRelative('./notes//today.md'), 'notes/today.md');
});

test('resolves paths inside the root only', async () => {
  await fs.writeFile(path.join(root, 'hello.txt'), 'hello', 'utf8');
  const resolved = await sandbox.resolveInsideRoot('hello.txt', { mustExist: true });
  assert.equal(resolved.absolute, path.join(root, 'hello.txt'));
});

test('blocks a symlink that points outside the root', async () => {
  await fs.writeFile(path.join(outside, 'secret.txt'), 'top secret', 'utf8');
  await fs.symlink(outside, path.join(root, 'escape'), 'dir');
  await assert.rejects(() => sandbox.readTextFile('escape/secret.txt'), /outside the workspace root/);
});

test('reads text files and refuses binary content', async () => {
  await fs.writeFile(path.join(root, 'notes.txt'), 'line one', 'utf8');
  const file = await sandbox.readTextFile('notes.txt');
  assert.equal(file.text, 'line one');

  await fs.writeFile(path.join(root, 'blob.bin'), Buffer.from([0, 1, 2, 3]));
  await assert.rejects(() => sandbox.readTextFile('blob.bin'), /looks binary/);
});

test('lists directory entries without hidden files', async () => {
  await fs.mkdir(path.join(root, 'reports'), { recursive: true });
  await fs.writeFile(path.join(root, 'reports', 'q1.md'), 'ok', 'utf8');
  await fs.writeFile(path.join(root, 'reports', '.env'), 'nope', 'utf8');
  const listing = await sandbox.listDirectory('reports');
  assert.deepEqual(
    listing.entries.map((entry) => entry.name),
    ['q1.md'],
  );
});

test('appendText keeps writes inside the root', async () => {
  await sandbox.appendText('notes/2026-12-29.md', 'first entry\n');
  const content = await fs.readFile(path.join(root, 'notes/2026-12-29.md'), 'utf8');
  assert.equal(content, 'first entry\n');
  await assert.rejects(() => sandbox.appendText('../escape.md', 'nope'), /parent segments/);
});
