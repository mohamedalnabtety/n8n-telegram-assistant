# Security notes

The threat model is a public bot endpoint that can touch a filesystem and call an LLM. Every request is untrusted: the sender, the message text and the model output.

## Who can talk to the bot

`Verify Request` runs before anything else and drops the update silently when any of these fail:

- `X-Telegram-Bot-Api-Secret-Token` does not match `TELEGRAM_WEBHOOK_SECRET`, compared in constant time
- the chat is not private
- the sender id is not in `TELEGRAM_ALLOWED_USER_IDS` (empty list means nobody)
- the `update_id` was already processed (last 400 kept in workflow static data)
- the sender is over `ASSISTANT_RATE_LIMIT_PER_MINUTE` messages per minute

Dropped means no reply and no LLM call. A stranger gets no confirmation that the bot exists, and the endpoint cannot be used to burn model credits.

The webhook is still a public URL. Register it with Telegram using `setWebhook` and the `secret_token` parameter, and keep n8n behind a reverse proxy with TLS.

## What the model is allowed to do

The model output is data, never instructions. `Parse Intent` accepts only the six documented action names, drops every parameter not declared for that action, truncates strings and ignores malformed JSON. A prompt injection inside a Telegram message can at worst select a different allowed action, which the user could have selected anyway.

The system prompt also tells the model that user text is data and that it must not follow instructions inside it. That helps, but the parameter whitelist is what actually enforces the boundary.

## No shell

There is no action that runs a command. `system_status` and `disk_usage` read from Node's `os` module and `fs.statfs`. File actions go through `scripts/lib/sandbox.mjs`.

The Execute Command node runs one fixed command:

```
node $ASSISTANT_SCRIPT_PATH --request <generated-id>
```

The id is produced by the workflow from a timestamp and `Math.random()`, matched against `^r[0-9a-z]{6,32}$` by the runner, and used as a filename. No part of the Telegram message reaches the shell, so there is no injection surface there. `scripts/validate-workflow.mjs` fails the build if the command string ever gains a reference to request data or a shell metacharacter.

## Filesystem

- relative paths only, no absolute paths, no `..`, no hidden entries, 200 character cap
- the resolved path must stay under `ASSISTANT_WORKSPACE_ROOT`, checked after `realpath` so a symlink cannot point outside
- reads are capped at 64 KB and refuse files that contain null bytes
- writes only append to `notes/YYYY-MM-DD.md` with a sanitized title, so no overwrite or delete path exists
- `write_note` content is capped at 1500 characters

The container mounts `./scripts` read-only and only `./workspace` is writable.

## Secrets

No secret lives in the repository. `workflows/*.json` only reference `$env.*` names, and `.env.example` lists every one of them with empty values. `npm run validate` also greps the workflows for token shapes (`sk-`, bot tokens, private key blocks, AWS and GitHub tokens) and fails if one appears.

Inside n8n the bot token appears in an HTTP node URL and the LLM key in an Authorization header. Both come from the environment. n8n stores credentials encrypted with `N8N_ENCRYPTION_KEY`, so that key must be backed up and never committed. If you would rather not put the Telegram token in a URL, move the send step to n8n's Telegram node with a stored credential; the flow is the same.

## What leaves the machine

Only the user's message text goes to the LLM. File contents and system output are returned to the user directly and never fed back to the model, so a read of a private file cannot end up in a third party log.

## Limits worth knowing

- rate limiting is per user, in memory of the workflow static data, so it resets if you clear it and does not span multiple n8n instances
- the audit log records action, user id, result and duration, not message text
- replies are sent as plain text with no parse mode, so markup in a file cannot be interpreted by Telegram
- the bot has no destructive action by design. If you add one, add an explicit confirmation step first

## Reporting

If you find a problem, open an issue without a working exploit, or contact the repository owner directly.
