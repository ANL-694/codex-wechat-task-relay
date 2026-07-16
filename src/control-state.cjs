'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  CONFIG_PATH,
  DATABASE_PATH,
  INSTALL_STATE_PATH,
  PROJECT_ROOT,
  WECHAT_CONTEXT_TOKENS_PATH,
  WECHAT_CREDENTIALS_PATH,
  WECHAT_CURSOR_PATH,
  WECHAT_STORAGE_DIR,
  WORKER_LOCK_PATH,
  WORKER_SCRIPT_PATH,
  WORKER_START_LOCK_PATH,
  WORKER_STDERR_LOG_PATH,
  WORKER_STDOUT_LOG_PATH,
} = require('./constants.cjs');
const { readRuntimeConfig } = require('./runtime-config.cjs');
const { createStore } = require('./store.cjs');
const { getWorkerStatus } = require('./worker-lock.cjs');

function readJsonFile(filePath, onDiagnostic = () => {}) {
  if (!fs.existsSync(filePath)) {
    return { updatedAt: null, value: null };
  }

  try {
    return {
      updatedAt: fs.statSync(filePath).mtime.toISOString(),
      value: JSON.parse(fs.readFileSync(filePath, 'utf8')),
    };
  } catch (error) {
    onDiagnostic(`无法读取 ${filePath}：${error.message || error}`);
    return { updatedAt: null, value: null };
  }
}

function parseTopLevelNotifyCommand(configContent) {
  for (const line of String(configContent || '').split(/\r?\n/)) {
    const trimmed = line.trim();

    if (/^\[\[?[^\]]+\]\]?$/.test(trimmed)) {
      break;
    }

    if (!/^notify\s*=/.test(trimmed)) {
      continue;
    }

    const literal = trimmed.replace(/^notify\s*=\s*/, '');

    try {
      const command = JSON.parse(literal);
      return Array.isArray(command) && command.every((value) => typeof value === 'string')
        ? command
        : [];
    } catch {
      return [];
    }
  }

  return [];
}

function normalizeComparablePath(value) {
  return path.win32.normalize(String(value || '')).toLocaleLowerCase('en-US');
}

function detectHookInstalled(configContent, relayScriptPath = path.join(PROJECT_ROOT, 'src', 'codex-notify.cjs')) {
  const expected = normalizeComparablePath(relayScriptPath);

  return parseTopLevelNotifyCommand(configContent).some(
    (argument) => normalizeComparablePath(argument) === expected,
  );
}

function buildWeChatStatus({
  contextTokens,
  contextUpdatedAt,
  credentials,
  credentialsUpdatedAt,
  cursorUpdatedAt,
  now,
  ownerUserIds,
  workerRunning,
}) {
  const ownerUserId = String(ownerUserIds?.[0] || '').trim() || null;
  const validCredentials =
    credentials &&
    typeof credentials === 'object' &&
    typeof credentials.token === 'string' &&
    credentials.token.trim().length > 0 &&
    typeof credentials.baseUrl === 'string' &&
    credentials.baseUrl.trim().length > 0;
  const validContexts =
    contextTokens && typeof contextTokens === 'object' && !Array.isArray(contextTokens)
      ? Object.entries(contextTokens).filter(
          ([userId, token]) =>
            String(userId).trim().length > 0 &&
            typeof token === 'string' &&
            token.trim().length > 0,
        )
      : [];
  const nowTimestamp = now instanceof Date ? now.getTime() : Date.parse(now);
  const cursorTimestamp = Date.parse(cursorUpdatedAt);
  const cursorAge = nowTimestamp - cursorTimestamp;

  return {
    contextCount: validContexts.length,
    contextPresent: validContexts.length > 0,
    contextUpdatedAt,
    credentialsPresent: Boolean(validCredentials),
    credentialsUpdatedAt,
    cursorUpdatedAt,
    online: Boolean(
      workerRunning &&
      Number.isFinite(nowTimestamp) &&
      Number.isFinite(cursorTimestamp) &&
      cursorAge >= 0 &&
      cursorAge <= 90_000,
    ),
    ownerConfigured: Boolean(ownerUserId),
    ownerContextReady: Boolean(
      ownerUserId && validContexts.some(([userId]) => userId === ownerUserId),
    ),
  };
}

function getControlPaths(environment = process.env) {
  const codexConfigPath =
    environment.CODEX_CONFIG_PATH || path.join(os.homedir(), '.codex', 'config.toml');

  return {
    codexConfigPath,
    configPath: CONFIG_PATH,
    databasePath: DATABASE_PATH,
    notifyInstallStatePath: INSTALL_STATE_PATH,
    projectRoot: PROJECT_ROOT,
    wechatCursorPath: WECHAT_CURSOR_PATH,
    wechatStorageDir: WECHAT_STORAGE_DIR,
    workerLockPath: WORKER_LOCK_PATH,
    workerScriptPath: WORKER_SCRIPT_PATH,
    workerStartLockPath: WORKER_START_LOCK_PATH,
    workerStderrLogPath: WORKER_STDERR_LOG_PATH,
    workerStdoutLogPath: WORKER_STDOUT_LOG_PATH,
  };
}

function createControlStatus(options = {}) {
  const onDiagnostic = options.onDiagnostic || (() => {});
  const paths = options.paths || getControlPaths(options.environment);
  const now = options.now || new Date();
  const credentials = readJsonFile(
    options.credentialsPath || WECHAT_CREDENTIALS_PATH,
    onDiagnostic,
  );
  const contextTokens = readJsonFile(
    options.contextTokensPath || WECHAT_CONTEXT_TOKENS_PATH,
    onDiagnostic,
  );
  const cursor = readJsonFile(options.cursorPath || WECHAT_CURSOR_PATH, onDiagnostic);
  const installState = readJsonFile(paths.notifyInstallStatePath, onDiagnostic);
  let config = null;
  let configValid = false;
  let hookInstalled = false;
  let executorSnapshot = { lastError: null, runningTask: null };
  let queueCounts = {
    failedTasks: 0,
    pendingTasks: 0,
    queuedCompletions: 0,
    runningTasks: 0,
  };

  try {
    config = readRuntimeConfig(paths.configPath);
    configValid = true;
  } catch (error) {
    onDiagnostic(error.message || String(error));
  }

  try {
    hookInstalled = detectHookInstalled(
      fs.readFileSync(paths.codexConfigPath, 'utf8'),
      path.join(PROJECT_ROOT, 'src', 'codex-notify.cjs'),
    );
  } catch (error) {
    onDiagnostic(`无法检查 Codex 通知钩子：${error.message || error}`);
  }

  const storeFactory = options.storeFactory || createStore;
  let store;

  try {
    store = storeFactory(paths.databasePath);
    queueCounts = store.getQueueCounts();
    executorSnapshot = store.getExecutorSnapshot?.() || executorSnapshot;
  } catch (error) {
    onDiagnostic(`无法读取任务队列：${error.message || error}`);
    queueCounts = {
      failedTasks: null,
      pendingTasks: null,
      queuedCompletions: null,
      runningTasks: null,
    };
  } finally {
    store?.close();
  }

  const worker = getWorkerStatus(paths.workerLockPath);

  return {
    command: 'status',
    executor: {
      enabled: Boolean(config?.executorEnabled),
      lastError: executorSnapshot.lastError
        ? {
            at: executorSnapshot.lastError.completed_at,
            message: executorSnapshot.lastError.last_error,
            projectName: executorSnapshot.lastError.project_name,
            taskId: Number(executorSnapshot.lastError.task_id),
          }
        : null,
      runningTask: executorSnapshot.runningTask
        ? {
            instruction: executorSnapshot.runningTask.instruction,
            projectName: executorSnapshot.runningTask.project_name,
            startedAt: executorSnapshot.runningTask.started_at,
            taskId: Number(executorSnapshot.runningTask.task_id),
          }
        : null,
    },
    generatedAt: now.toISOString(),
    hook: {
      installed: hookInstalled,
      installedAt:
        installState.value?.status === 'installed' ? installState.value.installedAt || null : null,
      statePresent: Boolean(installState.value),
    },
    ok: true,
    paths,
    queues: queueCounts,
    schemaVersion: 1,
    wechat: {
      configValid,
      ...buildWeChatStatus({
        contextTokens: contextTokens.value,
        contextUpdatedAt: contextTokens.updatedAt,
        credentials: credentials.value,
        credentialsUpdatedAt: credentials.updatedAt,
        cursorUpdatedAt: cursor.updatedAt,
        now,
        ownerUserIds: config?.ownerUserIds || [],
        workerRunning: worker.running,
      }),
    },
    worker,
  };
}

module.exports = {
  buildWeChatStatus,
  createControlStatus,
  detectHookInstalled,
  getControlPaths,
  parseTopLevelNotifyCommand,
  readJsonFile,
};
