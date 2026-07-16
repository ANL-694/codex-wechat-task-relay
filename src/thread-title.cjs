'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const SESSION_INDEX_PATH = path.join(CODEX_HOME, 'session_index.jsonl');

function normalizeTitle(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function readThreadTitle(threadId, sessionIndexPath = SESSION_INDEX_PATH) {
  const normalizedThreadId = String(threadId || '').trim();

  if (!normalizedThreadId) {
    return null;
  }

  let source;

  try {
    source = fs.readFileSync(sessionIndexPath, 'utf8');
  } catch {
    return null;
  }

  const lines = source.split(/\r?\n/);

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];

    if (!line.trim()) {
      continue;
    }

    try {
      const entry = JSON.parse(line);
      const title = normalizeTitle(entry.thread_name);

      if (entry.id !== normalizedThreadId || !title) {
        continue;
      }

      return title;
    } catch {
      continue;
    }
  }

  return null;
}

function resolveThreadTitle({ threadId, sessionIndexPath }) {
  return readThreadTitle(threadId, sessionIndexPath);
}

module.exports = {
  CODEX_HOME,
  SESSION_INDEX_PATH,
  readThreadTitle,
  resolveThreadTitle,
};
