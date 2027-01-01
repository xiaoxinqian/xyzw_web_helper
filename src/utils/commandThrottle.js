/**
 * 全页共享的命令节流与按账号自适应的命令间隔。
 *
 * 游戏服务器会按账号/IP 限流：单个账号被限流后，除了等待本次重试，还需要放慢该账号
 * 后续命令（500ms 起，逐次放大，最高 5 秒，连续成功后逐步恢复）；同时通过共享节流
 * 让同页其他账号的批量任务也一起等待，避免继续撞限流。
 */
export const COMMAND_MIN_INTERVAL_MS = 500;
export const COMMAND_MAX_INTERVAL_MS = 5000;
export const COMMAND_INTERVAL_STEP_MS = 500;
export const COMMAND_RECOVERY_STEP_MS = 200;
export const COMMAND_RECOVERY_SUCCESS_COUNT = 3;

const defaultSleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/**
 * 创建一个全页共享的发送节流器：每次 wait 之间至少间隔 minIntervalMs，
 * penalize 会让之后所有账号的 wait 额外等待。
 * @param {object} [options] 配置
 * @param {number} [options.minIntervalMs] 最小发送间隔
 * @param {() => number} [options.now] 可注入时钟
 * @returns {{ wait: Function, penalize: Function, reset: Function }} 节流器
 */
export function createCommandThrottle({
  minIntervalMs = COMMAND_MIN_INTERVAL_MS,
  now = () => Date.now(),
} = {}) {
  let tail = Promise.resolve();
  let nextAllowedAt = 0;

  function wait(sleepFn = defaultSleep, check = () => {}) {
    const next = tail.then(async () => {
      check();
      for (;;) {
        const remaining = nextAllowedAt - now();
        if (remaining <= 0) break;
        await sleepFn(remaining);
        check();
      }
      check();
      nextAllowedAt = now() + minIntervalMs;
    });
    tail = next.catch(() => {});
    return next;
  }

  function penalize(ms) {
    const delay = Number(ms);
    if (!Number.isFinite(delay) || delay <= 0) return;
    nextAllowedAt = Math.max(nextAllowedAt, now() + delay);
  }

  function reset() {
    tail = Promise.resolve();
    nextAllowedAt = 0;
  }

  return { wait, penalize, reset };
}

/**
 * 创建按账号自适应的命令间隔：被限流后间隔按 max(+500ms, ×1.5) 放大，最高 5 秒；
 * 连续成功 3 次后每次成功缩短 200ms，最低回到 500ms。
 * @param {object} [options] 配置
 * @param {number} [options.minIntervalMs] 初始/最小间隔
 * @param {number} [options.maxIntervalMs] 最大间隔
 * @param {number} [options.stepMs] 限流时至少增加的间隔
 * @param {number} [options.recoveryStepMs] 每次恢复缩短的间隔
 * @param {number} [options.recoverySuccessCount] 开始恢复所需的连续成功次数
 * @param {() => number} [options.now] 可注入时钟
 * @returns {{ wait: Function, onSuccess: Function, onRateLimit: Function, getInterval: Function, reset: Function }} 间隔管理器
 */
export function createAdaptiveCommandIntervals({
  minIntervalMs = COMMAND_MIN_INTERVAL_MS,
  maxIntervalMs = COMMAND_MAX_INTERVAL_MS,
  stepMs = COMMAND_INTERVAL_STEP_MS,
  recoveryStepMs = COMMAND_RECOVERY_STEP_MS,
  recoverySuccessCount = COMMAND_RECOVERY_SUCCESS_COUNT,
  now = () => Date.now(),
} = {}) {
  const states = new Map();

  const stateFor = (tokenId) => {
    const key = String(tokenId ?? "");
    let state = states.get(key);
    if (!state) {
      state = {
        intervalMs: minIntervalMs,
        consecutiveSuccess: 0,
        lastCommandAt: 0,
        tail: Promise.resolve(),
      };
      states.set(key, state);
    }
    return state;
  };

  function wait(tokenId, sleepFn = defaultSleep, check = () => {}) {
    const state = stateFor(tokenId);
    const next = state.tail.then(async () => {
      check();
      for (;;) {
        const remaining = state.lastCommandAt + state.intervalMs - now();
        if (remaining <= 0) break;
        await sleepFn(remaining);
        check();
      }
      check();
      state.lastCommandAt = now();
    });
    state.tail = next.catch(() => {});
    return next;
  }

  function onSuccess(tokenId) {
    const state = stateFor(tokenId);
    state.consecutiveSuccess += 1;
    if (state.consecutiveSuccess >= recoverySuccessCount) {
      state.intervalMs = Math.max(
        minIntervalMs,
        state.intervalMs - recoveryStepMs,
      );
    }
    return state.intervalMs;
  }

  function onRateLimit(tokenId) {
    const state = stateFor(tokenId);
    state.consecutiveSuccess = 0;
    state.intervalMs = Math.min(
      maxIntervalMs,
      Math.max(state.intervalMs + stepMs, Math.round(state.intervalMs * 1.5)),
    );
    return state.intervalMs;
  }

  function getInterval(tokenId) {
    return stateFor(tokenId).intervalMs;
  }

  function reset(tokenId) {
    if (tokenId === undefined) {
      states.clear();
    } else {
      states.delete(String(tokenId));
    }
  }

  return { wait, onSuccess, onRateLimit, getInterval, reset };
}

/** 同页所有账号共享的发送节流器 */
export const globalCommandThrottle = createCommandThrottle();
/** 按账号自适应的命令间隔 */
export const accountCommandIntervals = createAdaptiveCommandIntervals();

/** 重置共享状态，主要用于测试 */
export function resetCommandThrottles() {
  globalCommandThrottle.reset();
  accountCommandIntervals.reset();
}
