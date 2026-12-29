import fs from 'node:fs/promises';
import path from 'node:path';
import { runAction, ACTION_NAMES } from './lib/actions.mjs';
import { SandboxError } from './lib/sandbox.mjs';

const REQUEST_ID = /^r[0-9a-z]{6,32}$/;
const ACTION_TIMEOUT_MS = 8000;

function workDir() {
  return process.env.ASSISTANT_WORK_DIR || '/tmp/telegram-assistant';
}

function auditPath() {
  return process.env.ASSISTANT_AUDIT_LOG || path.join(workDir(), 'audit.jsonl');
}

function readFlag(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return null;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : null;
}

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function audit(entry) {
  try {
    await fs.mkdir(path.dirname(auditPath()), { recursive: true });
    await fs.appendFile(auditPath(), `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    return;
  }
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new SandboxError('timeout', 'the action took too long')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function fail(code, message, extra = {}) {
  emit({
    ok: false,
    action: extra.action || null,
    chatId: extra.chatId || null,
    error: { code, message },
    reply: 'I could not finish that request. Try rephrasing it or ask for help.',
  });
  await audit({
    ts: new Date().toISOString(),
    ok: false,
    action: extra.action || null,
    errorCode: code,
    userId: extra.userId || null,
    durationMs: extra.durationMs || 0,
  });
}

async function main() {
  const started = Date.now();
  const requestId = readFlag('--request');
  if (!requestId || !REQUEST_ID.test(requestId)) {
    await fail('invalid_request_id', 'request id missing or malformed', { durationMs: Date.now() - started });
    return;
  }

  const file = path.join(workDir(), `${requestId}.json`);
  let request;
  try {
    request = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    await fail('request_not_found', 'request payload could not be read', { durationMs: Date.now() - started });
    return;
  }

  const action = typeof request.action === 'string' ? request.action : '';
  const chatId = request.chatId ?? null;
  const userId = request.userId ? String(request.userId) : null;

  if (!ACTION_NAMES.includes(action)) {
    await fail('unknown_action', 'that action is not supported', { action, chatId, durationMs: Date.now() - started });
    await fs.unlink(file).catch(() => {});
    return;
  }

  try {
    const reply = await withTimeout(runAction(action, request.params || {}), ACTION_TIMEOUT_MS);
    emit({ ok: true, action, chatId, reply });
    await audit({
      ts: new Date().toISOString(),
      ok: true,
      action,
      userId,
      durationMs: Date.now() - started,
    });
  } catch (error) {
    const code = error instanceof SandboxError ? error.code : 'action_failed';
    const message = error instanceof SandboxError ? error.message : 'the action failed';
    await fail(code, message, { action, chatId, userId, durationMs: Date.now() - started });
  } finally {
    fs.unlink(file).catch(() => {});
  }
}

main().catch(async (error) => {
  await fail('unhandled_error', error && error.message ? error.message : 'unexpected error', {});
  process.exitCode = 0;
});
