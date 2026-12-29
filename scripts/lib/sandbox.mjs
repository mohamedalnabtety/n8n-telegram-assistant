import path from 'node:path';
import fs from 'node:fs/promises';

const MAX_READ_BYTES = 64 * 1024;
const MAX_SEGMENTS = 12;

export class SandboxError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SandboxError';
    this.code = code;
  }
}

export function workspaceRoot() {
  const configured = process.env.ASSISTANT_WORKSPACE_ROOT;
  return path.resolve(configured && configured.trim() ? configured : path.join(process.cwd(), 'workspace'));
}

export function normalizeRelative(input) {
  if (typeof input !== 'string') {
    throw new SandboxError('invalid_path', 'path must be a string');
  }
  if (input.includes('\0')) {
    throw new SandboxError('invalid_path', 'path contains a null byte');
  }
  const cleaned = input.replace(/\\/g, '/').trim();
  if (!cleaned) {
    throw new SandboxError('invalid_path', 'path is empty');
  }
  if (cleaned.length > 200) {
    throw new SandboxError('invalid_path', 'path is too long');
  }
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned)) {
    throw new SandboxError('path_outside_root', 'absolute paths are not allowed');
  }
  const segments = cleaned.split('/').filter((segment) => segment && segment !== '.');
  if (!segments.length) {
    return '.';
  }
  if (segments.length > MAX_SEGMENTS) {
    throw new SandboxError('invalid_path', 'path is nested too deeply');
  }
  for (const segment of segments) {
    if (segment === '..') {
      throw new SandboxError('path_outside_root', 'parent segments are not allowed');
    }
    if (segment.startsWith('.')) {
      throw new SandboxError('invalid_path', 'hidden entries are not accessible');
    }
  }
  return segments.join('/');
}

async function realRoot(root) {
  try {
    return await fs.realpath(root);
  } catch {
    return root;
  }
}

async function assertNoSymlinkEscape(target, root) {
  let probe = target;
  for (let depth = 0; depth < 40; depth += 1) {
    try {
      const real = await fs.realpath(probe);
      const base = await realRoot(root);
      if (real !== base && !real.startsWith(base + path.sep)) {
        throw new SandboxError('path_outside_root', 'path resolves outside the workspace root');
      }
      return;
    } catch (error) {
      if (error instanceof SandboxError) throw error;
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      const parent = path.dirname(probe);
      if (parent === probe) return;
      probe = parent;
    }
  }
  throw new SandboxError('invalid_path', 'could not resolve path');
}

export async function resolveInsideRoot(input, { mustExist = false } = {}) {
  const relative = normalizeRelative(input);
  const root = workspaceRoot();
  const absolute = relative === '.' ? root : path.resolve(root, relative);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (absolute !== root && !absolute.startsWith(prefix)) {
    throw new SandboxError('path_outside_root', 'path escapes the workspace root');
  }
  await assertNoSymlinkEscape(absolute, root);
  if (mustExist) {
    let stat;
    try {
      stat = await fs.stat(absolute);
    } catch {
      throw new SandboxError('not_found', 'path not found');
    }
    if (!stat.isFile() && !stat.isDirectory()) {
      throw new SandboxError('not_found', 'path is not a file or directory');
    }
  }
  return { absolute, relative, root };
}

export async function listDirectory(input, limit = 40) {
  const { absolute, relative } = await resolveInsideRoot(input || '.');
  let stat;
  try {
    stat = await fs.stat(absolute);
  } catch {
    throw new SandboxError('not_found', 'directory not found');
  }
  if (!stat.isDirectory()) {
    throw new SandboxError('not_a_directory', 'path is not a directory');
  }
  const entries = await fs.readdir(absolute, { withFileTypes: true });
  const visibleEntries = entries.filter((entry) => !entry.name.startsWith('.'));
  const visible = visibleEntries.slice(0, limit);
  const rows = [];
  for (const entry of visible) {
    let size = 0;
    if (entry.isFile()) {
      try {
        size = (await fs.stat(path.join(absolute, entry.name))).size;
      } catch {
        size = 0;
      }
    }
    rows.push({ name: entry.name, type: entry.isDirectory() ? 'dir' : 'file', size });
  }
  return { relative, total: visibleEntries.length, entries: rows };
}

export async function readTextFile(input) {
  const { absolute, relative } = await resolveInsideRoot(input, { mustExist: true });
  const stat = await fs.stat(absolute);
  if (!stat.isFile()) {
    throw new SandboxError('not_a_file', 'path is not a regular file');
  }
  if (stat.size > MAX_READ_BYTES) {
    throw new SandboxError('file_too_large', `file is larger than ${MAX_READ_BYTES} bytes`);
  }
  const buffer = await fs.readFile(absolute);
  if (buffer.includes(0)) {
    throw new SandboxError('binary_file', 'file looks binary');
  }
  return { relative, size: stat.size, text: buffer.toString('utf8') };
}

export async function appendText(relativePath, text) {
  const { absolute, relative } = await resolveInsideRoot(relativePath);
  await fs.mkdir(path.dirname(absolute), { recursive: true });
  await fs.appendFile(absolute, text, 'utf8');
  return { relative, bytes: Buffer.byteLength(text) };
}

export const limits = { MAX_READ_BYTES, MAX_SEGMENTS };
