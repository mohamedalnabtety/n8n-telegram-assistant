import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflow = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows/telegram-assistant.json'), 'utf8'));

function nodeCode(name) {
  const node = workflow.nodes.find((entry) => entry.name === name);
  assert.ok(node, `node ${name} exists`);
  return node.parameters.jsCode;
}

function runCode(code, { items, env = {}, store = {}, nodeItems = {} }) {
  const helper = (name) => ({
    all: () => nodeItems[name] || [],
    first: () => (nodeItems[name] || [])[0],
  });
  const factory = new Function('$input', '$env', '$getWorkflowStaticData', '$', code);
  const result = factory({ all: () => items }, env, () => store, helper);
  return { result, store };
}

const secret = 'a'.repeat(40);

function update(overrides = {}) {
  return {
    json: {
      headers: { 'x-telegram-bot-api-secret-token': secret },
      body: {
        update_id: 1001,
        message: {
          message_id: 5,
          from: { id: 4242, is_bot: false, first_name: 'Tester' },
          chat: { id: 4242, type: 'private' },
          date: 1767000000,
          text: 'how is the server doing',
        },
      },
      ...overrides.json,
    },
  };
}

const env = {
  TELEGRAM_WEBHOOK_SECRET: secret,
  TELEGRAM_ALLOWED_USER_IDS: '4242',
  ASSISTANT_MAX_MESSAGE_CHARS: '800',
  ASSISTANT_RATE_LIMIT_PER_MINUTE: '3',
};

test('verify accepts a well formed update from an allowed user', () => {
  const { result } = runCode(nodeCode('Verify Request'), { items: [update()], env });
  assert.equal(result.length, 1);
  assert.equal(result[0].json.userId, '4242');
  assert.match(result[0].json.requestId, /^r[0-9a-z]{6,32}$/);
});

test('verify drops a wrong secret token', () => {
  const bad = update({ json: { headers: { 'x-telegram-bot-api-secret-token': 'b'.repeat(40) } } });
  const { result } = runCode(nodeCode('Verify Request'), { items: [bad], env });
  assert.deepEqual(result, []);
});

test('verify drops a missing secret header', () => {
  const bad = update({ json: { headers: {} } });
  const { result } = runCode(nodeCode('Verify Request'), { items: [bad], env });
  assert.deepEqual(result, []);
});

test('verify drops users outside the allowlist', () => {
  const other = update();
  other.json.body.message.from.id = 9999;
  other.json.body.message.chat.id = 9999;
  const { result } = runCode(nodeCode('Verify Request'), { items: [other], env });
  assert.deepEqual(result, []);
});

test('verify drops group chats', () => {
  const group = update();
  group.json.body.message.chat.type = 'group';
  const { result } = runCode(nodeCode('Verify Request'), { items: [group], env });
  assert.deepEqual(result, []);
});

test('verify drops a replayed update id', () => {
  const store = {};
  const first = runCode(nodeCode('Verify Request'), { items: [update()], env, store });
  assert.equal(first.result.length, 1);
  const replay = runCode(nodeCode('Verify Request'), { items: [update()], env, store });
  assert.deepEqual(replay.result, []);
});

test('verify applies the per user rate limit', () => {
  const store = {};
  let accepted = 0;
  for (let index = 0; index < 5; index += 1) {
    const item = update();
    item.json.body.update_id = 2000 + index;
    const { result } = runCode(nodeCode('Verify Request'), { items: [item], env, store });
    accepted += result.length;
  }
  assert.equal(accepted, 3);
});

test('parse turns model json into a whitelisted action', () => {
  const verified = [
    { json: { requestId: 'r1a2b3c4d5', userId: '4242', chatId: 4242, text: 'status' } },
  ];
  const model = [
    {
      json: {
        choices: [{ message: { content: '{"action":"system_status","params":{},"reply":"Checking."}' } }],
      },
    },
  ];
  const { result } = runCode(nodeCode('Parse Intent'), {
    items: model,
    env,
    nodeItems: { 'Verify Request': verified },
  });
  assert.equal(result[0].json.action, 'system_status');
  assert.equal(result[0].json.chatId, 4242);
  assert.equal(JSON.parse(result[0].json.payload).action, 'system_status');
});

test('parse rejects unknown actions and stray params', () => {
  const verified = [{ json: { requestId: 'r1a2b3c4d5', userId: '4242', chatId: 4242, text: 'do it' } }];
  const model = [
    {
      json: {
        choices: [
          {
            message: {
              content: '{"action":"run_command","params":{"cmd":"rm -rf /"},"reply":"ok"}',
            },
          },
        ],
      },
    },
  ];
  const { result } = runCode(nodeCode('Parse Intent'), {
    items: model,
    env,
    nodeItems: { 'Verify Request': verified },
  });
  assert.equal(result[0].json.action, 'help');
  assert.deepEqual(JSON.parse(result[0].json.payload).params, {});
});

test('parse keeps only declared parameters', () => {
  const verified = [{ json: { requestId: 'r1a2b3c4d5', userId: '4242', chatId: 4242, text: 'read' } }];
  const model = [
    {
      json: {
        choices: [
          {
            message: {
              content: '{"action":"read_file","params":{"path":"notes/today.md","exec":"curl evil"},"reply":"ok"}',
            },
          },
        ],
      },
    },
  ];
  const { result } = runCode(nodeCode('Parse Intent'), {
    items: model,
    env,
    nodeItems: { 'Verify Request': verified },
  });
  assert.deepEqual(JSON.parse(result[0].json.payload).params, { path: 'notes/today.md' });
});

test('parse falls back to help on broken model output', () => {
  const verified = [{ json: { requestId: 'r1a2b3c4d5', userId: '4242', chatId: 4242, text: 'hi' } }];
  const model = [{ json: { choices: [{ message: { content: 'not json at all' } }] } }];
  const { result } = runCode(nodeCode('Parse Intent'), {
    items: model,
    env,
    nodeItems: { 'Verify Request': verified },
  });
  assert.equal(result[0].json.action, 'help');
});

test('build reply uses the runner output and hides failures', () => {
  const context = [{ json: { chatId: 4242, action: 'system_status' } }];
  const ok = [{ json: { stdout: '{"ok":true,"reply":"Uptime: 3d 1h 2m"}' } }];
  const parsed = runCode(nodeCode('Build Reply'), {
    items: ok,
    env,
    nodeItems: { 'Parse Intent': context },
  });
  assert.equal(parsed.result[0].json.text, 'Uptime: 3d 1h 2m');

  const broken = [{ json: { stdout: 'Traceback: permission denied on /etc/shadow' } }];
  const hidden = runCode(nodeCode('Build Reply'), {
    items: broken,
    env,
    nodeItems: { 'Parse Intent': context },
  });
  assert.doesNotMatch(hidden.result[0].json.text, /shadow/);
});
