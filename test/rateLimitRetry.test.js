import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS,
  isAmbiguousSendError,
  isRateLimitError,
  isReadOnlyCommand,
  READ_ONLY_TIMEOUT_MAX_RETRIES,
  READ_ONLY_TIMEOUT_RETRY_DELAYS_MS,
  retryOnRateLimit,
  sendWithRateLimitRetry,
} from "../src/utils/rateLimitRetry.js";
import { loadModule } from "./helpers/loadModule.js";

test("isRateLimitError recognizes explicit server rate-limit codes and texts", () => {
  const messages = [
    "服务器错误: 400312 - 操作过快，请稍后再试",
    "服务器错误: 200400 - 操作太快，请稍后再试",
    "服务器错误: 400340 - 操作过快，请稍后重试",
    "服务器错误: 429 - 未知错误",
    "服务器错误: 12400000 - 挂机奖励领取过于频繁",
    "请求过于频繁，请稍后再试",
    "操作过于频繁",
    "触发限流",
    "Too Many Requests",
  ];
  for (const message of messages) {
    assert.equal(isRateLimitError(new Error(message)), true, message);
  }
  assert.equal(isRateLimitError({ code: 400312 }), true);
  assert.equal(isRateLimitError({ serverErrorCode: "200400" }), true);
  assert.equal(isRateLimitError({ response: { status: 429 } }), true);
});

test("isRateLimitError ignores timeout, disconnect and network errors", () => {
  const messages = [
    "请求超时",
    "WebSocket 连接已关闭",
    "WebSocket未连接 [token-1]",
    "network error",
    "服务器错误: 400010 - 物品数量不足",
    "socket hang up",
  ];
  for (const message of messages) {
    assert.equal(isRateLimitError(new Error(message)), false, message);
  }
  assert.equal(isRateLimitError({ code: "ECONNRESET" }), false);
  assert.equal(isRateLimitError(null), false);
});

test("retryOnRateLimit waits and retries explicit rate-limit failures until success", async () => {
  const sleeps = [];
  let calls = 0;
  const result = await retryOnRateLimit(
    async () => {
      calls += 1;
      if (calls < 3) {
        throw new Error("服务器错误: 400312 - 操作过快，请稍后再试");
      }
      return { ok: true };
    },
    {
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    },
  );
  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [1000, 2000]);
  assert.deepEqual(DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS, [1000, 2000, 4000]);
});

test("retryOnRateLimit does not retry non-rate-limit server errors", async () => {
  const sleeps = [];
  let calls = 0;
  await assert.rejects(
    retryOnRateLimit(
      async () => {
        calls += 1;
        throw new Error("服务器错误: 400010 - 物品数量不足");
      },
      {
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      },
    ),
    /400010/,
  );
  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
});

test("retryOnRateLimit does not retry timeouts or disconnects", async () => {
  for (const message of ["请求超时", "WebSocket 连接已关闭"]) {
    const sleeps = [];
    let calls = 0;
    await assert.rejects(
      retryOnRateLimit(
        async () => {
          calls += 1;
          throw new Error(message);
        },
        {
          sleepFn: async (ms) => {
            sleeps.push(ms);
          },
        },
      ),
      new RegExp(message),
    );
    assert.equal(calls, 1, message);
    assert.deepEqual(sleeps, [], message);
  }
});

test("retryOnRateLimit throws the rate-limit error after retries are exhausted", async () => {
  const sleeps = [];
  let calls = 0;
  await assert.rejects(
    retryOnRateLimit(
      async () => {
        calls += 1;
        throw new Error("服务器错误: 400340 - 操作过快，请稍后重试");
      },
      {
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      },
    ),
    /400340/,
  );
  assert.equal(calls, 4);
  assert.deepEqual(sleeps, [1000, 2000, 4000]);
});

test("isReadOnlyCommand allows queries and rejects write commands", () => {
  for (const cmd of [
    "role_getroleinfo",
    "store_goodslist",
    "legion_storegoodslist",
    "collection_goodslist",
    "presetteam_getinfo",
    "arena_getareatarget",
  ]) {
    assert.equal(isReadOnlyCommand(cmd), true, cmd);
  }
  for (const cmd of [
    "hero_recruit",
    "item_openbox",
    "store_purchase",
    "fight_startareaarena",
    "fight_startboss",
    "system_claimhangupreward",
    "task_claimdailypoint",
  ]) {
    assert.equal(isReadOnlyCommand(cmd), false, cmd);
  }
  assert.equal(isReadOnlyCommand(""), false);
  assert.equal(isReadOnlyCommand(null), false);
});

test("isAmbiguousSendError recognizes timeout and disconnect results", () => {
  for (const message of [
    "请求超时: role_getroleinfo (15000ms)",
    "WebSocket 连接已关闭",
    "WebSocket 连接在建立前已关闭",
    "WebSocket未连接 [token-1]",
    "socket hang up",
    "request timed out",
  ]) {
    assert.equal(isAmbiguousSendError(new Error(message)), true, message);
  }
  assert.equal(isAmbiguousSendError({ code: "ECONNRESET" }), true);
  assert.equal(
    isAmbiguousSendError(new Error("服务器错误: 400122 - 宝箱数量不符合要求")),
    false,
  );
  assert.equal(
    isAmbiguousSendError(new Error("服务器错误: 400312 - 操作过快")),
    false,
  );
});

test("retryOnRateLimit retries read-only timeouts twice with backoff", async () => {
  const sleeps = [];
  const retries = [];
  let calls = 0;
  await assert.rejects(
    retryOnRateLimit(
      async () => {
        calls += 1;
        throw new Error("请求超时: role_getroleinfo (15000ms)");
      },
      {
        cmd: "role_getroleinfo",
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
        onReadOnlyRetry: (info) => retries.push(info),
      },
    ),
    /请求超时/,
  );
  assert.equal(READ_ONLY_TIMEOUT_MAX_RETRIES, 2);
  assert.deepEqual(READ_ONLY_TIMEOUT_RETRY_DELAYS_MS, [1000, 2000]);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [1000, 2000]);
  assert.deepEqual(
    retries.map((info) => info.attempt),
    [1, 2],
  );
});

test("retryOnRateLimit succeeds when a read-only query recovers after a timeout", async () => {
  const sleeps = [];
  let calls = 0;
  const result = await retryOnRateLimit(
    async () => {
      calls += 1;
      if (calls === 1) throw new Error("请求超时: store_goodslist (5000ms)");
      return { goods: [] };
    },
    {
      cmd: "store_goodslist",
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    },
  );
  assert.deepEqual(result, { goods: [] });
  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [1000]);
});

test("retryOnRateLimit never retries write-command timeouts", async () => {
  for (const cmd of [
    "hero_recruit",
    "item_openbox",
    "store_purchase",
    "fight_startareaarena",
  ]) {
    const sleeps = [];
    let calls = 0;
    await assert.rejects(
      retryOnRateLimit(
        async () => {
          calls += 1;
          throw new Error("请求超时");
        },
        {
          cmd,
          sleepFn: async (ms) => {
            sleeps.push(ms);
          },
        },
      ),
      /请求超时/,
    );
    assert.equal(calls, 1, cmd);
    assert.deepEqual(sleeps, [], cmd);
  }
});

test("retryOnRateLimit does not retry non-timeout business errors on read-only commands", async () => {
  const sleeps = [];
  let calls = 0;
  await assert.rejects(
    retryOnRateLimit(
      async () => {
        calls += 1;
        throw new Error("服务器错误: 400010 - 物品数量不足");
      },
      {
        cmd: "role_getroleinfo",
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      },
    ),
    /400010/,
  );
  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
});

test("sendWithRateLimitRetry retries through tokenStore only on rate limits", async () => {
  const sends = [];
  const sleeps = [];
  let first = true;
  const tokenStore = {
    async sendMessageWithPromise(tokenId, cmd, params, timeout) {
      sends.push({ tokenId, cmd, params, timeout });
      if (first) {
        first = false;
        throw new Error("服务器错误: 429 - 请求过于频繁");
      }
      return { ok: true };
    },
  };
  const result = await sendWithRateLimitRetry({
    tokenStore,
    tokenId: "token-1",
    cmd: "item_openbox",
    params: { itemId: 2004, number: 10 },
    timeout: 1234,
    delays: [50, 60],
    sleepFn: async (ms) => {
      sleeps.push(ms);
    },
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(sends.length, 2);
  assert.deepEqual(sleeps, [50]);
  assert.deepEqual(sends[0], sends[1]);
});

test("batch recruit completes all remaining pulls after a mid-run rate limit", async () => {
  const tasksItem = await loadModule(
    new URL("../src/utils/batch/tasksItem.js", import.meta.url),
    {
      "@/utils/HeroList": { HERO_DICT: {} },
      "@/utils/PeachTaskIds": { PEACH_TASKS: {} },
      "@/utils/rateLimitRetry": {
        isRateLimitError,
        sendWithRateLimitRetry: (options) =>
          sendWithRateLimitRetry({
            ...options,
            delays: [0, 0, 0],
            sleepFn: async () => {},
          }),
      },
    },
  );
  const recruited = [];
  const tokenStatus = { value: {} };
  let recruitCalls = 0;
  let limitTriggered = false;
  const tokenStore = {
    async sendMessageWithPromise(_tokenId, cmd, params) {
      if (cmd === "hero_recruit") {
        recruitCalls += 1;
        if (!limitTriggered && recruitCalls === 2) {
          limitTriggered = true;
          throw new Error("服务器错误: 400312 - 操作过快，请稍后再试");
        }
        recruited.push(params.recruitNumber);
      }
      return {};
    },
    sendMessage() {},
    closeWebSocketConnection() {},
  };
  const tasks = tasksItem.createTasksItem({
    selectedTokens: { value: ["token-1"] },
    tokens: { value: [{ id: "token-1", name: "测试号" }] },
    tokenStatus,
    isRunning: { value: false },
    shouldStop: { value: false },
    ensureConnection: async () => {},
    releaseConnectionSlot: () => {},
    connectionQueue: { active: 0 },
    batchSettings: { maxActive: 2 },
    tokenStore,
    addLog() {},
    message: { success() {}, warning() {}, error() {}, info() {} },
    currentRunningTokenId: { value: null },
    helperSettings: { count: 100 },
    delayConfig: { action: 0 },
  });
  await tasks.batchRecruit();
  assert.equal(limitTriggered, true);
  assert.equal(recruitCalls, 11);
  assert.equal(recruited.length, 10);
  assert.equal(
    recruited.reduce((sum, amount) => sum + amount, 0),
    100,
  );
  assert.equal(tokenStatus.value["token-1"], "completed");
});
