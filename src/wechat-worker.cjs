'use strict';

const process = require('node:process');
const fs = require('node:fs');
const path = require('node:path');
const qrCode = require('qrcode-terminal');
const { formatCompletion, splitMessage } = require('./formatters.cjs');
const { createCodexExecutor } = require('./codex-executor.cjs');
const { handleIncomingText } = require('./message-router.cjs');
const { readRuntimeConfig } = require('./runtime-config.cjs');
const { createStore } = require('./store.cjs');
const {
  DATA_DIR,
  WECHAT_STORAGE_DIR,
  WORKER_CONTROL_PIPE,
  WORKER_LOCK_PATH,
} = require('./constants.cjs');
const { writeLoginQrPng } = require('./login-qr.cjs');
const { createWorkerControlServer } = require('./worker-control.cjs');
const { acquireWorkerLock } = require('./worker-lock.cjs');

const QR_STATUS_TIMEOUT_MS = 45_000;
const shutdownHandlers = new Set();

function registerShutdownHandler(handler) {
  if (typeof handler !== 'function') {
    throw new TypeError('worker 关闭处理器必须是函数。');
  }

  shutdownHandlers.add(handler);

  return () => shutdownHandlers.delete(handler);
}

async function runShutdownHandlers(context) {
  for (const handler of shutdownHandlers) {
    try {
      await handler(context);
    } catch (error) {
      console.error(`worker 关闭处理器失败：${error.message || error}`);
    }
  }
}

function extendQrStatusTimeout(bot) {
  const originalApiGet = bot.http.apiGet.bind(bot.http);

  bot.http.apiGet = async (baseUrl, endpoint, headers) => {
    if (!endpoint.startsWith('/ilink/bot/get_qrcode_status')) {
      return originalApiGet(baseUrl, endpoint, headers);
    }

    const response = await bot.http.request({
      headers,
      method: 'GET',
      timeoutMs: QR_STATUS_TIMEOUT_MS,
      url: new URL(endpoint, baseUrl).toString(),
    });

    return response.data;
  };
}

function keepQrLoginAlive(bot) {
  const originalPollQrStatus = bot.api.pollQrStatus.bind(bot.api);

  bot.api.pollQrStatus = async (...argumentsToForward) => {
    try {
      return await originalPollQrStatus(...argumentsToForward);
    } catch (error) {
      console.warn(`二维码状态轮询暂时不可用，继续等待：${error.message || error}`);
      return { status: 'wait' };
    }
  };
}

async function loadWeChatBot() {
  try {
    const module = await import('@wechatbot/wechatbot');
    return module.WeChatBot || module.default?.WeChatBot;
  } catch (error) {
    throw new Error(`无法加载微信 SDK。请先运行 npm install。${error.message}`);
  }
}

function isExpiredContextTokenError(error) {
  return (
    Number(error?.errcode) === -2 ||
    Number(error?.payload?.ret) === -2 ||
    Number(error?.payload?.errcode) === -2 ||
    Number(error?.ret) === -2 ||
    Number(error?.data?.ret) === -2 ||
    Number(error?.response?.data?.ret) === -2 ||
    /\bret\s*=\s*-2\b/.test(String(error?.message || error))
  );
}

function isFreshOwnerContextMessage(message, config) {
  const ownerUserId = config.ownerUserIds[0];
  const contextToken = message.raw?.context_token;

  return (
    Boolean(ownerUserId) &&
    message.type === 'text' &&
    message.userId === ownerUserId &&
    typeof contextToken === 'string' &&
    contextToken.trim().length > 0
  );
}

function createCompletionDeliveryLoop({
  deliverOnce,
  onContextExpired = () => {},
  shouldStop = () => false,
}) {
  let activeDelivery = null;
  let contextVersion = 0;
  let waitingForFreshContext = false;

  function startDelivery() {
    const deliveryContextVersion = contextVersion;
    const currentDelivery = (async () =>
      deliverOnce({
        onFailure(error, completion) {
          if (!isExpiredContextTokenError(error)) {
            return;
          }

          if (deliveryContextVersion === contextVersion) {
            waitingForFreshContext = true;
            onContextExpired(error, completion);
          }
        },
      }))();
    activeDelivery = currentDelivery;

    return currentDelivery;
  }

  async function deliver({ rerunIfBusy = false } = {}) {
    if (shouldStop() || waitingForFreshContext) {
      return 0;
    }

    if (activeDelivery) {
      const currentDelivery = activeDelivery;

      if (!rerunIfBusy) {
        return currentDelivery;
      }

      await currentDelivery;

      if (activeDelivery === currentDelivery) {
        activeDelivery = null;
      }

      if (shouldStop() || waitingForFreshContext) {
        return 0;
      }

      return deliver();
    }

    const currentDelivery = startDelivery();

    try {
      return await currentDelivery;
    } finally {
      if (activeDelivery === currentDelivery) {
        activeDelivery = null;
      }
    }
  }

  function acceptFreshContext(message, config) {
    if (!isFreshOwnerContextMessage(message, config)) {
      return false;
    }

    contextVersion += 1;
    waitingForFreshContext = false;

    return true;
  }

  return {
    acceptFreshContext,
    deliver,
    get waitingForFreshContext() {
      return waitingForFreshContext;
    },
  };
}

async function deliverQueuedCompletions(
  bot,
  store,
  config = readRuntimeConfig(),
  callbacks = {},
) {
  const ownerUserId = config.ownerUserIds[0];

  if (!ownerUserId) {
    return 0;
  }

  const queued = store.listQueuedCompletions(20);
  let delivered = 0;

  for (const completion of queued) {
    try {
      const messages = splitMessage(
        formatCompletion(completion),
        config.completionCharsPerMessage,
      );
      const firstUndeliveredChunk = Math.min(
        Math.max(Number(completion.delivery_cursor) || 0, 0),
        messages.length,
      );

      for (let index = firstUndeliveredChunk; index < messages.length; index += 1) {
        await bot.send(ownerUserId, messages[index]);
        store.markCompletionChunkSent(completion.completion_id, index + 1);
      }

      store.markCompletionSent(completion.completion_id);
      delivered += 1;
    } catch (error) {
      store.markCompletionDeliveryFailure(completion.completion_id, error.message || error);
      await callbacks.onFailure?.(error, completion);
      break;
    }
  }

  return delivered;
}

async function main() {
  const releaseWorkerLock = acquireWorkerLock(WORKER_LOCK_PATH, {
    pipe: WORKER_CONTROL_PIPE,
  });
  const workerLock = releaseWorkerLock.lock;
  let bot;
  let controlServer;
  let executor;
  let store;
  let timer;
  let unregisterExecutorShutdown;
  let stopping = false;
  let shutdownPromise = null;

  function shutdown(reason = 'shutdown') {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    stopping = true;
    shutdownPromise = (async () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }

      await runShutdownHandlers({ reason });

      if (bot) {
        try {
          await bot.stop();
        } catch (error) {
          console.error(`停止微信连接失败：${error.message || error}`);
        }
      }

      if (controlServer) {
        try {
          await controlServer.close();
        } catch (error) {
          console.error(`关闭 worker 控制管道失败：${error.message || error}`);
        }
      }
    })();

    return shutdownPromise;
  }

  const handleSigint = () => {
    void shutdown('SIGINT');
  };
  const handleSigterm = () => {
    void shutdown('SIGTERM');
  };

  process.once('SIGINT', handleSigint);
  process.once('SIGTERM', handleSigterm);

  try {
    controlServer = createWorkerControlServer({
      controlToken: workerLock.controlToken,
      onDiagnostic(message) {
        console.error(message);
      },
      onShutdown({ reason }) {
        return shutdown(reason);
      },
      pid: workerLock.pid,
      pipe: workerLock.pipe,
    });
    await controlServer.listen();

    const WeChatBot = await loadWeChatBot();

    if (!WeChatBot) {
      throw new Error('微信 SDK 没有导出 WeChatBot。');
    }

    if (stopping) {
      return;
    }

    store = createStore();
    const loginQrPath = path.join(DATA_DIR, 'wechat-login-qr.png');
    const loginCallbacks = {
      onQrUrl(url) {
        console.log('\n请用微信扫描下面二维码登录：\n');
        qrCode.generate(url, { small: true });
        writeLoginQrPng(url, loginQrPath);
        console.log(`二维码图片：${loginQrPath}`);
        console.log(`\n登录链接：${url}\n`);
      },
      onScanned() {
        console.log('已扫码，正在完成微信登录。');
      },
      onExpired() {
        console.log('微信服务端确认二维码已过期，正在申请新二维码。');
      },
    };
    bot = new WeChatBot({
      logLevel: 'info',
      storage: 'file',
      storageDir: WECHAT_STORAGE_DIR,
    });
    extendQrStatusTimeout(bot);
    keepQrLoginAlive(bot);
    const deliveryLoop = createCompletionDeliveryLoop({
      deliverOnce(callbacks) {
        return deliverQueuedCompletions(bot, store, readRuntimeConfig(), callbacks);
      },
      onContextExpired() {
        console.warn('微信发送上下文已失效，等待 owner 发送新的文字消息后再继续推送。');
      },
      shouldStop() {
        return stopping;
      },
    });
    const startupConfig = readRuntimeConfig();

    if (startupConfig.executorEnabled) {
      executor = createCodexExecutor({
        logger: {
          error(message) {
            console.error(message);
          },
          info(message) {
            console.log(message);
          },
          warn(message) {
            console.warn(message);
          },
        },
        store,
      });
      unregisterExecutorShutdown = registerShutdownHandler(() => executor.stop());
      executor.start();
      console.log('Codex 自动执行器已启用。');
    }

    bot.onMessage(async (message) => {
      if (stopping || message.type !== 'text') {
        return;
      }

      const config = readRuntimeConfig();
      const result = handleIncomingText({
        config,
        message,
        store,
      });

      if (result.reply) {
        await bot.reply(message, result.reply);
        executor?.wake();

        if (deliveryLoop.acceptFreshContext(message, config)) {
          await deliveryLoop.deliver({ rerunIfBusy: true });
        }
      }
    });

    bot.on('error', (error) => {
      console.error(`微信连接错误：${error.message || error}`);
    });

    bot.on('session:expired', () => {
      console.error('微信登录已失效，请重新启动并扫码登录。');
    });

    bot.on('login', () => {
      fs.rmSync(loginQrPath, { force: true });
    });

    timer = setInterval(() => {
      deliveryLoop
        .deliver()
        .catch((error) => console.error(`推送失败：${error.message || error}`));
    }, 5000);
    await bot.run({ callbacks: loginCallbacks });
  } finally {
    try {
      await shutdown('finalize');
    } finally {
      process.off('SIGINT', handleSigint);
      process.off('SIGTERM', handleSigterm);
      unregisterExecutorShutdown?.();

      if (store) {
        store.close();
      }

      releaseWorkerLock();
    }
  }
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function runWithLoginRetry() {
  for (;;) {
    try {
      await main();
      return;
    } catch (error) {
      if (error?.code === 'WORKER_ALREADY_RUNNING') {
        throw error;
      }

      console.error(`微信登录会话中断：${error.message || error}；2 秒后自动刷新二维码。`);
      await wait(2000);
    }
  }
}

if (require.main === module) {
  runWithLoginRetry().catch((error) => {
    console.error(`微信中继未启动：${error.message || error}`);
    process.exitCode = 1;
  });
}

module.exports = {
  createCompletionDeliveryLoop,
  deliverQueuedCompletions,
  extendQrStatusTimeout,
  isExpiredContextTokenError,
  isFreshOwnerContextMessage,
  keepQrLoginAlive,
  loadWeChatBot,
  main,
  registerShutdownHandler,
  runWithLoginRetry,
  runShutdownHandlers,
};
