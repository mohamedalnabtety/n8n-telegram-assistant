# Telegram System Assistant

![ci](https://github.com/mohamedalnabtety/n8n-telegram-assistant/actions/workflows/ci.yml/badge.svg)

A Telegram bot built on n8n that takes a request in plain language, asks a language model to turn it into a structured action, and runs that action against a sandboxed workspace on the host.

The model call is the easy part. The rest is what this repository is about: who is allowed to talk to the bot, what the model is allowed to ask for, what the filesystem code is allowed to touch, and what gets written down afterwards.

## What it does

| Message | Action | Result |
| --- | --- | --- |
| how is the server doing | `system_status` | cpu count, load, memory, uptime, node version |
| how much space is left | `disk_usage` | total, used and free space on the workspace volume |
| list the reports folder | `list_files` | first 40 entries with sizes |
| read notes/2026-12-29.md | `read_file` | file text, capped at 64 KB |
| note: renew the VPS on friday | `write_note` | appended to `notes/<date>.md` |
| anything else | `help` | the action list |

Example output from the runner, the same text the bot replies with:

```
you:  how is the server doing
bot:  Host: build-01 (linux x64)
      Node: v22.24.0
      Uptime: 7m
      Load: 1.65 / 1.51 / 0.70 on 1 cores
      Memory: 348 MB used of 1.9 GB

you:  read reports/q1.txt
bot:  reports/q1.txt (18 B)

      quarterly numbers
```

## Pipeline

![workflow](docs/workflow.svg)

1. **Telegram Webhook** receives the update and answers `200` right away, so Telegram does not retry while the model is thinking.
2. **Verify Request** checks the secret token header in constant time, the private chat rule, the user allowlist, replay of `update_id` and a per user rate limit. Anything that fails is dropped without a reply.
3. **Ask Model** posts the message to an OpenAI compatible endpoint and asks for a JSON object only.
4. **Parse Intent** parses that object and accepts only the six documented actions with their declared parameters. Model output is treated as data, never as instructions.
5. **Prepare Payload** and **Write Request** write the validated request to `$ASSISTANT_WORK_DIR/<id>.json`.
6. **Run Action** runs `scripts/run-action.mjs` with that id. The command string is fixed and no part of the message reaches the shell.
7. **Build Reply** reads the runner's stdout and turns it into one message.
8. **Send Reply** posts back to Telegram as plain text, with no parse mode.

More detail in [docs/architecture.md](docs/architecture.md), threat model and controls in [docs/security.md](docs/security.md).

## Quick start

Requirements: Docker with compose, a Telegram bot token, an API key for any OpenAI compatible model endpoint.

```bash
git clone https://github.com/mohamedalnabtety/n8n-telegram-assistant.git
cd n8n-telegram-assistant
cp .env.example .env
```

Fill in `.env`:

- `N8N_ENCRYPTION_KEY`: 32 random characters. Back it up, n8n cannot decrypt credentials without it.
- `TELEGRAM_BOT_TOKEN`: from [@BotFather](https://t.me/BotFather).
- `TELEGRAM_WEBHOOK_SECRET`: 32 random characters. Telegram echoes it back on every call.
- `TELEGRAM_ALLOWED_USER_IDS`: your numeric Telegram id. An empty list lets nobody in.
- `TELEGRAM_ADMIN_CHAT_ID`: where the error workflow reports.
- `LLM_API_KEY` and `LLM_MODEL`.

```bash
docker compose up -d
```

Open `http://localhost:5678`, create the owner account, then:

1. Import `workflows/telegram-assistant.json`.
2. Import `workflows/error-handler.json`.
3. Open the main workflow, Settings, Error Workflow, pick the error handler.
4. Activate the main workflow.

Register the webhook with Telegram. Use a public HTTPS address; `WEBHOOK_URL` in `.env` has to match it:

```bash
curl -s "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  --data-urlencode "url=https://your-host.example.com/webhook/telegram-assistant" \
  --data-urlencode "secret_token=${TELEGRAM_WEBHOOK_SECRET}" \
  --data-urlencode "allowed_updates=[\"message\"]"
```

Message the bot from an account listed in `TELEGRAM_ALLOWED_USER_IDS`. Messages from anyone else are ignored without a reply.

## Local development without keys

The workflow needs an LLM endpoint, but you can run everything else offline:

```bash
# terminal 1: a stub that answers with the same shape as a chat completion
npm run mock-llm

# terminal 2, with n8n running and LLM_BASE_URL=http://host.docker.internal:4010/v1
TELEGRAM_WEBHOOK_SECRET=devsecret npm run send-update -- --text "how is the server doing"
```

`send-update` posts a Telegram shaped update to the webhook with the secret header, so you can drive the workflow without a bot token. The runner itself can be called directly:

```bash
export ASSISTANT_WORK_DIR=/tmp/telegram-assistant
export ASSISTANT_WORKSPACE_ROOT=$PWD/workspace
printf '%s' '{"requestId":"rdemo1","userId":"1","chatId":1,"action":"system_status","params":{}}' \
  > /tmp/telegram-assistant/rdemo1.json
node scripts/run-action.mjs --request rdemo1
```

```json
{"ok":true,"action":"system_status","chatId":1,"reply":"Host: build-01 (linux x64)\n..."}
```

## Configuration

| Variable | Default | Used by |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | none | send reply, error handler |
| `TELEGRAM_WEBHOOK_SECRET` | none | Verify Request, send-update |
| `TELEGRAM_ALLOWED_USER_IDS` | empty (nobody) | Verify Request |
| `TELEGRAM_ADMIN_CHAT_ID` | none | error handler |
| `LLM_BASE_URL` | none | Ask Model |
| `LLM_API_KEY` | none | Ask Model |
| `LLM_MODEL` | none | Ask Model |
| `ASSISTANT_WORK_DIR` | `/tmp/telegram-assistant` | Write Request, runner |
| `ASSISTANT_WORKSPACE_ROOT` | `./workspace` | runner |
| `ASSISTANT_SCRIPT_PATH` | none | Run Action |
| `ASSISTANT_AUDIT_LOG` | `$ASSISTANT_WORK_DIR/audit.jsonl` | runner |
| `ASSISTANT_MAX_MESSAGE_CHARS` | `800` | Verify Request |
| `ASSISTANT_RATE_LIMIT_PER_MINUTE` | `8` | Verify Request |

Any OpenAI compatible endpoint works: OpenAI, Groq, Together, a local Ollama or vLLM. Point `LLM_BASE_URL` at it and set `LLM_MODEL`.

## Security

Short version, details in [docs/security.md](docs/security.md):

- the webhook secret is compared in constant time and every other check runs before any model call
- only the listed Telegram user ids get through, and only in private chats
- `update_id` replay and a per user rate limit are kept in workflow static data
- the model can only pick from six actions with declared parameters, so a prompt injection cannot reach a new capability
- there is no action that runs a shell command; system facts come from `os` and `fs.statfs`
- file actions are confined to `ASSISTANT_WORKSPACE_ROOT`, checked after `realpath`, with no `..`, no absolute paths, no hidden entries, a 64 KB read cap and append only notes
- no secret is committed; the workflow references `$env` names and `npm run validate` fails on anything that looks like a token
- file contents never go to the model, only the user's message does
- every action is appended to an audit log with user id, result and duration

## Tests

```bash
npm test          # 31 tests: sandbox, actions, workflow lint, code node logic
npm run validate  # workflow JSON lint: node types, wiring, secrets, env coverage
```

The test suite runs the actual `jsCode` of the workflow's Code nodes with mocked inputs, so the allowlist, replay, rate limit and intent parsing paths are exercised without an n8n instance. GitHub Actions runs both commands on every push.

## Layout

```
workflows/telegram-assistant.json   main workflow, import as is
workflows/error-handler.json        error trigger, formats and reports failures
scripts/run-action.mjs              request file in, JSON answer out
scripts/lib/actions.mjs             the six actions and their parameter rules
scripts/lib/sandbox.mjs             path resolution and read limits
scripts/validate-workflow.mjs       workflow lint used by CI
scripts/dev/mock-llm.mjs            offline stand in for the model endpoint
scripts/dev/send-update.mjs         post a Telegram shaped update to the webhook
tests/                              node:test suites
docs/                               architecture, security, pipeline diagram
workspace/                          sandbox root for file actions
```

## Status and limits

- The workflow was checked against the node definitions of n8n 1.71.0, the version pinned in `docker-compose.yml`, and the runner was executed for real while building this repository. It has not been run inside a live n8n instance here, and no Telegram bot token is committed, so the Telegram round trip is documented rather than shown.
- Rate limiting lives in workflow static data, so it is per instance and resets if that data is cleared.
- Replies are plain text, so long output is trimmed to 3500 characters.
- There is no destructive action by design. Anything that deletes, moves or overwrites should get a confirmation step before it is added.
