import os from 'node:os';
import fs from 'node:fs/promises';
import { appendText, listDirectory, readTextFile, workspaceRoot, SandboxError } from './sandbox.mjs';

const MAX_NOTE_CHARS = 1500;
const MAX_REPLY_CHARS = 3000;

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = value >= 10 || unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unit]}`;
}

function formatDuration(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  parts.push(`${minutes}m`);
  return parts.join(' ');
}

function trimReply(text) {
  const value = String(text || '').trim();
  return value.length > MAX_REPLY_CHARS ? `${value.slice(0, MAX_REPLY_CHARS)}\n...` : value;
}

async function systemStatus() {
  const load = os.loadavg();
  const total = os.totalmem();
  const free = os.freemem();
  const lines = [
    `Host: ${os.hostname()} (${os.platform()} ${os.arch()})`,
    `Node: ${process.version}`,
    `Uptime: ${formatDuration(os.uptime())}`,
    `Load: ${load.map((value) => value.toFixed(2)).join(' / ')} on ${os.cpus().length} cores`,
    `Memory: ${formatBytes(total - free)} used of ${formatBytes(total)}`,
  ];
  return lines.join('\n');
}

async function diskUsage() {
  const root = workspaceRoot();
  let stats = null;
  try {
    stats = await fs.statfs(root);
  } catch {
    throw new SandboxError('disk_unavailable', 'disk statistics are not available on this host');
  }
  const total = stats.blocks * stats.bsize;
  const free = stats.bavail * stats.bsize;
  const used = Math.max(0, (stats.blocks - stats.bfree) * stats.bsize);
  const percent = total ? Math.round((used / total) * 100) : 0;
  return [
    `Volume: ${root}`,
    `Total: ${formatBytes(total)}`,
    `Used: ${formatBytes(used)} (${percent}%)`,
    `Free: ${formatBytes(free)}`,
  ].join('\n');
}

async function listFiles(params) {
  const target = typeof params.path === 'string' && params.path.trim() ? params.path.trim() : '.';
  const { relative, total, entries } = await listDirectory(target, 40);
  if (!entries.length) return `${relative} is empty`;
  const rows = entries.map((entry) => (entry.type === 'dir' ? `${entry.name}/` : `${entry.name} (${formatBytes(entry.size)})`));
  const footer = total > entries.length ? `\nShowing ${entries.length} of ${total} entries` : '';
  return `${relative}\n${rows.join('\n')}${footer}`;
}

async function readFile(params) {
  if (typeof params.path !== 'string' || !params.path.trim()) {
    throw new SandboxError('invalid_path', 'a file path is required');
  }
  const file = await readTextFile(params.path.trim());
  return `${file.relative} (${formatBytes(file.size)})\n\n${file.text}`;
}

function slugify(value) {
  const slug = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'note';
}

async function writeNote(params) {
  const content = String(params.content || '').trim();
  if (!content) {
    throw new SandboxError('empty_note', 'note content is empty');
  }
  if (content.length > MAX_NOTE_CHARS) {
    throw new SandboxError('note_too_long', `note is longer than ${MAX_NOTE_CHARS} characters`);
  }
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const stamp = now.toISOString().slice(11, 16);
  const entry = `## ${stamp} ${slugify(params.title)}\n\n${content}\n\n`;
  const saved = await appendText(`notes/${day}.md`, entry);
  return `Saved to ${saved.relative}`;
}

async function help() {
  return [
    'I can do these things:',
    '',
    'system status: cpu, memory, uptime, load',
    'disk usage: free and used space on the workspace volume',
    'list files: browse the workspace folder',
    'read file: read a text file from the workspace folder',
    'write note: append a note to today\'s notes file',
    '',
    'Ask in plain language, for example "how is the server doing" or "save a note: call the hosting provider tomorrow".',
    'Files are limited to the workspace folder. I never run shell commands.',
  ].join('\n');
}

export const ACTIONS = {
  system_status: {
    summary: 'cpu, memory, uptime and load of the host',
    params: {},
    run: systemStatus,
  },
  disk_usage: {
    summary: 'used and free space on the workspace volume',
    params: {},
    run: diskUsage,
  },
  list_files: {
    summary: 'list entries inside the workspace folder',
    params: { path: { type: 'string', optional: true, maxLength: 200 } },
    run: listFiles,
  },
  read_file: {
    summary: 'read a text file from the workspace folder',
    params: { path: { type: 'string', optional: false, maxLength: 200 } },
    run: readFile,
  },
  write_note: {
    summary: 'append a note to the notes file of the day',
    params: {
      title: { type: 'string', optional: true, maxLength: 60 },
      content: { type: 'string', optional: false, maxLength: MAX_NOTE_CHARS },
    },
    run: writeNote,
  },
  help: {
    summary: 'list what the assistant can do',
    params: {},
    run: help,
  },
};

export const ACTION_NAMES = Object.keys(ACTIONS);

export function validateParams(actionName, params) {
  const action = ACTIONS[actionName];
  if (!action) {
    throw new SandboxError('unknown_action', 'that action is not supported');
  }
  if (params !== undefined && params !== null && (typeof params !== 'object' || Array.isArray(params))) {
    throw new SandboxError('invalid_params', 'params must be an object');
  }
  const input = params || {};
  const spec = action.params;
  for (const key of Object.keys(input)) {
    if (!Object.prototype.hasOwnProperty.call(spec, key)) {
      throw new SandboxError('invalid_params', `unexpected parameter: ${key}`);
    }
  }
  const clean = {};
  for (const [key, rule] of Object.entries(spec)) {
    const value = input[key];
    if (value === undefined || value === null || value === '') {
      if (rule.optional) continue;
      throw new SandboxError('invalid_params', `missing parameter: ${key}`);
    }
    if (rule.type === 'string' && typeof value !== 'string') {
      throw new SandboxError('invalid_params', `parameter ${key} must be a string`);
    }
    if (rule.maxLength && String(value).length > rule.maxLength) {
      throw new SandboxError('invalid_params', `parameter ${key} is too long`);
    }
    clean[key] = typeof value === 'string' ? value.trim() : value;
  }
  return clean;
}

export async function runAction(actionName, params) {
  const clean = validateParams(actionName, params);
  const text = await ACTIONS[actionName].run(clean);
  return trimReply(text);
}
