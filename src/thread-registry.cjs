'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { CODEX_HOME, SESSION_INDEX_PATH } = require('./thread-title.cjs');

const MAX_INDEX_LINE_LENGTH = 64 * 1024;
const THREAD_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSIONS_DIR = path.join(CODEX_HOME, 'sessions');

function normalizeThreadTitle(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function titleKey(value) {
  return normalizeThreadTitle(value).toLocaleLowerCase('zh-CN');
}

function findThreadSessionFile(threadId, sessionsDirectory = SESSIONS_DIR) {
  const normalizedThreadId = String(threadId || '').trim().toLocaleLowerCase('en-US');

  if (!THREAD_ID_PATTERN.test(normalizedThreadId)) {
    return null;
  }

  const stack = [sessionsDirectory];
  const candidates = [];

  while (stack.length > 0) {
    const directory = stack.pop();
    let entries;

    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);

      if (entry.isDirectory()) {
        stack.push(entryPath);
        continue;
      }

      if (
        entry.isFile() &&
        entry.name.toLocaleLowerCase('en-US').endsWith(`${normalizedThreadId}.jsonl`)
      ) {
        candidates.push(entryPath);
      }
    }
  }

  candidates.sort((left, right) => {
    try {
      return fs.statSync(right).mtimeMs - fs.statSync(left).mtimeMs;
    } catch {
      return 0;
    }
  });

  return candidates[0] || null;
}

function readThreadSessionCwd(threadId, sessionsDirectory = SESSIONS_DIR) {
  const sessionFile = findThreadSessionFile(threadId, sessionsDirectory);

  if (!sessionFile) {
    return null;
  }

  let source;

  try {
    source = fs.readFileSync(sessionFile, 'utf8');
  } catch {
    return null;
  }

  let cwd = null;

  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }

    try {
      const entry = JSON.parse(line);
      const candidate =
        entry?.type === 'turn_context'
          ? entry.payload?.cwd
          : entry?.type === 'session_meta'
            ? entry.payload?.cwd
            : null;

      if (typeof candidate === 'string' && candidate.trim()) {
        cwd = candidate.trim();
      }
    } catch {
      continue;
    }
  }

  return cwd;
}

function readLatestThreadRegistry(sessionIndexPath = SESSION_INDEX_PATH) {
  let source;

  try {
    source = fs.readFileSync(sessionIndexPath, 'utf8');
  } catch {
    return [];
  }

  const lines = source.split(/\r?\n/);
  const seenThreadIds = new Set();
  const threads = [];

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];

    if (!line.trim() || line.length > MAX_INDEX_LINE_LENGTH) {
      continue;
    }

    try {
      const entry = JSON.parse(line);

      if (!entry || Array.isArray(entry) || typeof entry !== 'object') {
        continue;
      }

      const threadId = String(entry.id || '').trim();

      if (!THREAD_ID_PATTERN.test(threadId) || seenThreadIds.has(threadId)) {
        continue;
      }

      seenThreadIds.add(threadId);
      const threadTitle = normalizeThreadTitle(entry.thread_name);

      if (!threadTitle || threadTitle.length > 240) {
        continue;
      }

      threads.push({
        cwd: null,
        projectId: `thread:${threadId}`,
        projectName: threadTitle,
        threadId,
        updatedAt: typeof entry.updated_at === 'string' ? entry.updated_at : null,
      });
    } catch {
      continue;
    }
  }

  return threads;
}

function findLatestThreadsByTitle(
  threadTitle,
  sessionIndexPath = SESSION_INDEX_PATH,
  sessionsDirectory = SESSIONS_DIR,
) {
  const normalizedTitleKey = titleKey(threadTitle);

  if (!normalizedTitleKey) {
    return [];
  }

  return readLatestThreadRegistry(sessionIndexPath)
    .filter((thread) => titleKey(thread.projectName) === normalizedTitleKey)
    .map((thread) => ({
      ...thread,
      cwd: readThreadSessionCwd(thread.threadId, sessionsDirectory),
    }));
}

module.exports = {
  SESSIONS_DIR,
  findThreadSessionFile,
  findLatestThreadsByTitle,
  normalizeThreadTitle,
  readLatestThreadRegistry,
  readThreadSessionCwd,
};
