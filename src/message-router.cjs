'use strict';

const { formatTaskList } = require('./formatters.cjs');
const { findLatestThreadsByTitle } = require('./thread-registry.cjs');

function helpText() {
  return [
    '请按完成通知中的线程名字回复：',
    '线程名字：根据这次结果继续……',
    '',
    '命令：/任务 [线程名字]、/完成 T-编号、/帮助',
    '微信消息会进入原 Codex 线程的执行队列。',
  ].join('\n');
}

function completionTarget(completion) {
  return {
    completionId: completion.completion_id,
    cwd: completion.cwd || null,
    projectId: `thread:${completion.thread_id}`,
    projectName: completion.project_name,
    threadId: completion.thread_id,
  };
}

function findThreadTargets(store, threadTitle, sessionIndexPath, sessionsDirectory) {
  const completions = store.findLatestCompletionsByThreadTitle(threadTitle);

  if (completions.length > 0) {
    return completions.map(completionTarget);
  }

  return findLatestThreadsByTitle(threadTitle, sessionIndexPath, sessionsDirectory);
}

function handleIncomingText({ config, message, sessionIndexPath, sessionsDirectory, store }) {
  const userId = String(message?.userId || '').trim();
  const text = String(message?.text || '').trim();

  if (!userId || !text) {
    return { reply: null };
  }

  if (!config.ownerUserIds.includes(userId)) {
    store.recordUnauthorizedUser(userId);
    return { reply: '当前微信收件箱未授权。' };
  }

  if (/^\s*\/(?:帮助|help)\s*$/i.test(text)) {
    return { reply: helpText() };
  }

  const taskListMatch = text.match(/^\s*\/(?:任务|tasks?)(?:\s+(.+?))?\s*$/i);

  if (taskListMatch) {
    if (!taskListMatch[1]) {
      return { reply: formatTaskList(store.listIncompleteThreadTasks()) };
    }

    const matches = findThreadTargets(
      store,
      taskListMatch[1],
      sessionIndexPath,
      sessionsDirectory,
    );

    if (matches.length !== 1) {
      return { reply: `没有找到唯一线程「${taskListMatch[1]}」。\n\n${helpText()}` };
    }

    return {
      reply: formatTaskList(
        store.listIncompleteThreadTasks(matches[0].projectId),
        matches[0].projectName,
      ),
    };
  }

  const completeTaskMatch = text.match(/^\s*\/(?:完成|done)\s+T?-(\d+)\s*$/i);

  if (completeTaskMatch) {
    const task = store.markTaskDone(Number(completeTaskMatch[1]));
    return {
      reply: task ? `已将 T-${task.task_id} 标为完成。` : `没有找到 T-${completeTaskMatch[1]}。`,
    };
  }

  const projectTaskMatch = text.match(/^\s*([^：:\n]{1,240}?)\s*[:：]\s*([\s\S]+?)\s*$/i);

  if (!projectTaskMatch) {
    return { reply: helpText() };
  }

  const threadTitle = projectTaskMatch[1].trim();
  const matches = findThreadTargets(store, threadTitle, sessionIndexPath, sessionsDirectory);

  if (matches.length === 0) {
    return { reply: `没有找到侧栏线程「${threadTitle}」。\n请复制 Codex 侧栏中的线程名字。` };
  }

  if (matches.length > 1) {
    return { reply: `有多个同名线程「${threadTitle}」。请先在 Codex 中改成不同的线程名字后再回复。` };
  }

  const target = matches[0];

  const task = store.createTask({
    completionId: target.completionId || null,
    cwd: target.cwd,
    instruction: projectTaskMatch[2],
    projectId: target.projectId,
    projectName: target.projectName,
    sourceUserId: userId,
    threadId: target.threadId,
  });

  return {
    reply: `已收录 T-${task.task_id} 到「${target.projectName}」。\n已进入 Codex 执行队列。`,
    task,
  };
}

module.exports = {
  handleIncomingText,
  helpText,
};
