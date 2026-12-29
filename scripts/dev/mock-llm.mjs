import http from 'node:http';

const PORT = Number(process.env.PORT || 4010);

const SYSTEM_REPLY = {
  action: 'system_status',
  params: {},
  reply: 'Checking the host now.',
};

function intentFor(text) {
  const value = text.toLowerCase();
  if (/(status|health|cpu|memory|ram|uptime|load|حالة|الجهاز|الذاكرة)/.test(value)) {
    return SYSTEM_REPLY;
  }
  if (/(disk|space|storage|مساحة|هارد)/.test(value)) {
    return { action: 'disk_usage', params: {}, reply: 'Checking disk usage.' };
  }
  if (/(note|remember|remind|سجل|فكرني|ملاحظة)/.test(value)) {
    const body = text.replace(/^[^:]*:\s*/, '').trim() || text;
    return {
      action: 'write_note',
      params: { title: 'note', content: body.slice(0, 1500) },
      reply: 'Saving that note.',
    };
  }
  if (/(list|show|files|folder|ملفات|فولدر)/.test(value)) {
    const path = text.split(/\s+/).find((word) => word.includes('/') || word.startsWith('.')) || '.';
    return { action: 'list_files', params: { path }, reply: 'Listing that folder.' };
  }
  const read = text.match(/(?:read|open|اقرا|افتح)\s+([\w./-]+)/i);
  if (read) {
    return { action: 'read_file', params: { path: read[1] }, reply: 'Reading that file.' };
  }
  return { action: 'help', params: {}, reply: 'Here is what I can do.' };
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > 200000) {
        reject(new Error('payload too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

const server = http.createServer(async (request, response) => {
  if (request.method !== 'POST' || !request.url || !request.url.startsWith('/v1/chat/completions')) {
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'not found' } }));
    return;
  }

  let body;
  try {
    body = JSON.parse(await readBody(request));
  } catch {
    response.writeHead(400, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'invalid json' } }));
    return;
  }

  const messages = Array.isArray(body.messages) ? body.messages : [];
  const userMessage = messages.filter((message) => message.role === 'user').pop();
  const text = userMessage ? String(userMessage.content || '') : '';
  const intent = intentFor(text);

  const payload = {
    id: `chatcmpl-dev-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: body.model || 'dev-stub',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: JSON.stringify(intent) },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };

  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(payload));
  process.stdout.write(`[mock-llm] "${text.slice(0, 60)}" -> ${intent.action}\n`);
});

server.listen(PORT, () => {
  process.stdout.write(`mock LLM listening on http://127.0.0.1:${PORT}/v1\n`);
});
