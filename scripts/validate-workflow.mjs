import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const ALLOWED_NODE_TYPES = new Set([
  'n8n-nodes-base.webhook',
  'n8n-nodes-base.code',
  'n8n-nodes-base.httpRequest',
  'n8n-nodes-base.readWriteFile',
  'n8n-nodes-base.convertToFile',
  'n8n-nodes-base.executeCommand',
  'n8n-nodes-base.errorTrigger',
]);

const SECRET_PATTERNS = [
  { name: 'openai style key', pattern: /\bsk-[A-Za-z0-9_-]{16,}/ },
  { name: 'telegram bot token', pattern: /\b\d{8,10}:[A-Za-z0-9_-]{30,}/ },
  { name: 'private key block', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'aws access key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'github token', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
];

const UNSAFE_COMMAND_MARKERS = ['$json.text', '$json.body', '$json.query', '$input', 'Telegram Webhook'];

function envNames(text) {
  const names = new Set();
  const pattern = /\$env\.([A-Z0-9_]+)/g;
  let match = pattern.exec(text);
  while (match) {
    names.add(match[1]);
    match = pattern.exec(text);
  }
  return names;
}

export function readEnvExample() {
  const file = path.join(ROOT, '.env.example');
  if (!fs.existsSync(file)) return new Set();
  const names = new Set();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [key] = trimmed.split('=');
    if (key) names.add(key.trim());
  }
  return names;
}

export function validateWorkflow(file) {
  const problems = [];
  const raw = fs.readFileSync(file, 'utf8');
  let workflow;
  try {
    workflow = JSON.parse(raw);
  } catch (error) {
    return { file, problems: [`invalid JSON: ${error.message}`], nodeCount: 0 };
  }

  if (typeof workflow.name !== 'string' || !workflow.name.trim()) {
    problems.push('workflow has no name');
  }
  if (!Array.isArray(workflow.nodes) || !workflow.nodes.length) {
    problems.push('workflow has no nodes');
    return { file, problems, nodeCount: 0 };
  }
  if (!workflow.connections || typeof workflow.connections !== 'object') {
    problems.push('workflow has no connections');
  }

  const names = new Set();
  const ids = new Set();
  for (const node of workflow.nodes) {
    if (!node.name || !node.type) {
      problems.push('a node is missing name or type');
      continue;
    }
    if (names.has(node.name)) problems.push(`duplicate node name: ${node.name}`);
    names.add(node.name);
    if (ids.has(node.id)) problems.push(`duplicate node id: ${node.id}`);
    ids.add(node.id);
    if (!ALLOWED_NODE_TYPES.has(node.type)) problems.push(`unexpected node type on ${node.name}: ${node.type}`);
    if (!Array.isArray(node.position) || node.position.length !== 2) problems.push(`node ${node.name} has no position`);
  }

  const connections = workflow.connections || {};
  for (const [source, outputs] of Object.entries(connections)) {
    if (!names.has(source)) problems.push(`connection starts at unknown node: ${source}`);
    for (const branch of outputs.main || []) {
      for (const link of branch || []) {
        if (!names.has(link.node)) problems.push(`connection points at unknown node: ${link.node}`);
      }
    }
  }

  for (const node of workflow.nodes) {
    if (node.type === 'n8n-nodes-base.webhook') {
      if (!node.parameters || !node.parameters.path) problems.push(`webhook node ${node.name} has no path`);
      if (!node.parameters || node.parameters.httpMethod !== 'POST') problems.push(`webhook node ${node.name} is not POST only`);
      if (!node.parameters || node.parameters.responseMode !== 'onReceived') {
        problems.push(`webhook node ${node.name} does not respond on receipt`);
      }
    }
    if (node.type === 'n8n-nodes-base.executeCommand') {
      const command = String(node.parameters && node.parameters.command ? node.parameters.command : '');
      if (!command.startsWith('=node {{ $env.')) problems.push(`command on ${node.name} is not a fixed script call`);
      for (const marker of UNSAFE_COMMAND_MARKERS) {
        if (command.includes(marker)) problems.push(`command on ${node.name} embeds request data (${marker})`);
      }
      if (/[;|&`$()]/.test(command.replace(/\{\{[^}]*\}\}/g, ''))) {
        problems.push(`command on ${node.name} contains shell metacharacters`);
      }
    }
  }

  for (const { name, pattern } of SECRET_PATTERNS) {
    if (pattern.test(raw)) problems.push(`possible hardcoded secret (${name})`);
  }

  const declared = readEnvExample();
  for (const name of envNames(raw)) {
    if (!declared.has(name)) problems.push(`env var used but missing from .env.example: ${name}`);
  }

  return { file, problems, nodeCount: workflow.nodes.length };
}

function main() {
  const dir = path.join(ROOT, 'workflows');
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => path.join(dir, name));

  let failed = 0;
  for (const file of files) {
    const result = validateWorkflow(file);
    const label = path.basename(file);
    if (result.problems.length) {
      failed += 1;
      process.stdout.write(`FAIL ${label}\n`);
      for (const problem of result.problems) process.stdout.write(`  - ${problem}\n`);
    } else {
      process.stdout.write(`ok   ${label} (${result.nodeCount} nodes)\n`);
    }
  }

  if (failed) {
    process.stdout.write(`\n${failed} workflow file(s) failed validation\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`\n${files.length} workflow file(s) passed\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
