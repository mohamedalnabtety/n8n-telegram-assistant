# Architecture

The assistant is a single n8n workflow with one hardened action layer behind it.

```
Telegram  --POST-->  /webhook/telegram-assistant
                          |
                     Verify Request      secret token, allowlist, private chat, dedupe, rate limit
                          |
                     Ask Model           OpenAI compatible chat completion, JSON output
                          |
                     Parse Intent        schema check, parameter whitelist
                          |
                     Write Request       payload -> $ASSISTANT_WORK_DIR/<id>.json
                          |
                     Run Action          node run-action.mjs --request <id>
                          |
                     Build Reply         stdout JSON -> reply text
                          |
                     Send Reply          api.telegram.org/sendMessage
```

## Why the action layer is a separate process

The workflow could hold all the logic in Code nodes, but then the filesystem code would live inside a workflow you can only test through Telegram. Keeping it in `scripts/` means:

- the same code runs in tests, in local development and in production
- the security checks (path handling, parameter validation) sit in one place
- the workflow stays readable: receive, parse, execute, reply

n8n calls it with a fixed command and a generated request id. No user text ever reaches the shell.

## Request contract

The workflow writes a small JSON file, the runner reads it, answers on stdout:

```json
{"requestId": "r1a2b3c4d5", "userId": "123456789", "chatId": 123456789, "action": "read_file", "params": {"path": "notes/2026-12-29.md"}}
```

```json
{"ok": true, "action": "read_file", "chatId": 123456789, "reply": "notes/2026-12-29.md (120 B)\n\n..."}
```

A failure is still a 0 exit code with `ok: false`, so the workflow can answer the user instead of failing the execution. Unexpected crashes are caught in the runner and end up in the error workflow.

## State

Two things are stateful:

- workflow static data: recent `update_id` values (replay protection) and per user rate counters
- files under `$ASSISTANT_WORK_DIR`: the request payload and the audit log

Static data survives restarts of the n8n container because it is written to the n8n database.

## Failure path

`workflows/error-handler.json` is a separate workflow with an Error Trigger. It formats the failing node, execution id and message and sends it to `TELEGRAM_ADMIN_CHAT_ID`. The user gets nothing except the generic reply from Build Reply, so internal details stay internal.
