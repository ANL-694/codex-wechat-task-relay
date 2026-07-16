'use strict';

const { spawn } = require('node:child_process');
const { createStore } = require('./store.cjs');
const { resolveThreadTitle } = require('./thread-title.cjs');

function parsePayload(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function forwardLegacyNotification(argumentsToForward, rawPayload) {
  if (argumentsToForward.length === 0 || !rawPayload) {
    return;
  }

  try {
    const child = spawn(
      argumentsToForward[0],
      [...argumentsToForward.slice(1), rawPayload],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    child.once('error', () => {});
    child.unref();
  } catch {
    return;
  }
}

function describeThread(threadId, title) {
  const normalizedThreadId = String(threadId || '').trim();
  const normalizedTitle = String(title || '').trim();

  return {
    id: `thread:${normalizedThreadId || 'unknown'}`,
    name: normalizedTitle || '未命名对话',
  };
}

function readExecutorTaskId(environment = process.env) {
  const value = Number(environment.CODEX_WECHAT_EXECUTOR_TASK_ID);
  return Number.isInteger(value) && value > 0 ? value : null;
}

function main(argv = process.argv.slice(2), dependencies = {}) {
  const rawPayload = argv.at(-1);
  const forwardIndex = argv.indexOf('--forward');
  const argumentsToForward =
    forwardIndex === -1 ? [] : argv.slice(forwardIndex + 1, Math.max(forwardIndex + 1, argv.length - 1));

  forwardLegacyNotification(argumentsToForward, rawPayload);

  const payload = parsePayload(rawPayload);

  if (!payload || payload.type !== 'agent-turn-complete') {
    return { ignored: true, reason: '不是 Codex 任务完成事件' };
  }

  const finalMessage = String(payload['last-assistant-message'] || '任务已结束，但没有生成最终摘要。');
  const inputMessages = Array.isArray(payload['input-messages']) ? payload['input-messages'] : [];
  const threadId = String(payload['thread-id'] || '');
  const titleResolver = dependencies.resolveThreadTitle || resolveThreadTitle;
  const threadTitle = titleResolver({
    cwd: payload.cwd,
    inputMessages,
    threadId,
  });

  if (!threadTitle) {
    return { ignored: true, reason: '不是 Codex 侧栏中的可见对话线程' };
  }

  const thread = describeThread(
    threadId,
    threadTitle,
  );
  const store = dependencies.store || createStore();
  const ownsStore = !dependencies.store;
  const executorTaskId = readExecutorTaskId(dependencies.environment || process.env);

  try {
    return store.recordCompletion({
      cwd: String(payload.cwd || ''),
      executorTaskId,
      finalMessage,
      inputSummary: inputMessages.join(' | ').slice(0, 1000),
      projectId: thread.id,
      projectName: thread.name,
      threadId,
      turnId: String(payload['turn-id'] || ''),
    });
  } finally {
    if (ownsStore) {
      store.close();
    }
  }
}

if (require.main === module) {
  try {
    main();
  } catch {
    process.exitCode = 0;
  }
}

module.exports = {
  describeThread,
  main,
  parsePayload,
  readExecutorTaskId,
};
