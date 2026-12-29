function readFlag(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value === undefined || value.startsWith('--') ? fallback : value;
}

const url = readFlag('--url', process.env.ASSISTANT_WEBHOOK_URL || 'http://127.0.0.1:5678/webhook/telegram-assistant');
const secret = readFlag('--secret', process.env.TELEGRAM_WEBHOOK_SECRET || '');
const userId = Number(readFlag('--user', '1001'));
const text = readFlag('--text', 'how is the server doing');
const updateId = Number(readFlag('--update-id', String(Math.floor(Date.now() / 1000))));

if (!secret) {
  process.stderr.write('Set TELEGRAM_WEBHOOK_SECRET or pass --secret. The webhook rejects updates without it.\n');
  process.exit(1);
}

const update = {
  update_id: updateId,
  message: {
    message_id: Math.floor(Date.now() / 1000) % 100000,
    from: { id: userId, is_bot: false, first_name: 'Local', language_code: 'en' },
    chat: { id: userId, type: 'private', first_name: 'Local' },
    date: Math.floor(Date.now() / 1000),
    text,
  },
};

const response = await fetch(url, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'x-telegram-bot-api-secret-token': secret,
  },
  body: JSON.stringify(update),
});

const body = await response.text();
process.stdout.write(`webhook ${response.status}\n`);
if (body) process.stdout.write(`${body.slice(0, 400)}\n`);
