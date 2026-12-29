import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { validateWorkflow } = await import('../scripts/validate-workflow.mjs');

const files = ['workflows/telegram-assistant.json', 'workflows/error-handler.json'];

for (const file of files) {
  test(`${file} passes the workflow checks`, () => {
    const result = validateWorkflow(path.join(ROOT, file));
    assert.deepEqual(result.problems, [], result.problems.join('; '));
    assert.ok(result.nodeCount >= 3);
  });
}

test('main workflow wires the webhook to the reply node in order', async () => {
  const { default: workflow } = await import('../workflows/telegram-assistant.json', {
    with: { type: 'json' },
  });
  const names = workflow.nodes.map((node) => node.name);
  assert.deepEqual(names, [
    'Telegram Webhook',
    'Verify Request',
    'Ask Model',
    'Parse Intent',
    'Prepare Payload',
    'Write Request',
    'Run Action',
    'Build Reply',
    'Send Reply',
  ]);

  const verify = workflow.nodes.find((node) => node.name === 'Verify Request');
  assert.match(verify.parameters.jsCode, /x-telegram-bot-api-secret-token/);
  assert.match(verify.parameters.jsCode, /TELEGRAM_ALLOWED_USER_IDS/);
});
