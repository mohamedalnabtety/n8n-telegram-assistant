import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-actions-'));
process.env.ASSISTANT_WORKSPACE_ROOT = root;

const { runAction, validateParams, ACTION_NAMES } = await import('../scripts/lib/actions.mjs');

test('exposes only the documented actions', () => {
  assert.deepEqual(ACTION_NAMES.sort(), [
    'disk_usage',
    'help',
    'list_files',
    'read_file',
    'system_status',
    'write_note',
  ]);
});

test('system status reports host facts', async () => {
  const reply = await runAction('system_status', {});
  assert.match(reply, /Uptime:/);
  assert.match(reply, /Memory:/);
  assert.match(reply, /Node: v/);
});

test('disk usage reports a free space line', async () => {
  const reply = await runAction('disk_usage', {});
  assert.match(reply, /Free:/);
});

test('notes are written and can be read back', async () => {
  await runAction('write_note', { title: 'Call host', content: 'Renew the VPS on Friday.' });
  const files = await fs.readdir(path.join(root, 'notes'));
  assert.equal(files.length, 1);
  const reply = await runAction('read_file', { path: `notes/${files[0]}` });
  assert.match(reply, /Renew the VPS on Friday\./);
});

test('rejects unknown actions and stray parameters', () => {
  assert.throws(() => validateParams('rm_rf', {}), /not supported/);
  assert.throws(() => validateParams('system_status', { force: true }), /unexpected parameter/);
  assert.throws(() => validateParams('read_file', {}), /missing parameter/);
});

test('rejects oversized notes', async () => {
  await assert.rejects(() => runAction('write_note', { title: 'big', content: 'x'.repeat(2000) }), /too long/);
});

test('refuses to read outside the workspace', async () => {
  await assert.rejects(() => runAction('read_file', { path: '../package.json' }), /parent segments/);
  await assert.rejects(() => runAction('read_file', { path: '/etc/passwd' }), /absolute paths/);
});
