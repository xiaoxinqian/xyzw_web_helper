/**
 * 共享的服务器限流判断与自动重试工具。
 *
 * 游戏服务器对高频操作会返回明确的限流业务码（如 400312 / 200400 / 400340 / 429 /
 * 12400000），此时请求已被服务器拒绝、没有产生实际效果，可以安全等待后重试。
 * 超时、断线、网络错误不在此列——这些错误无法确认服务器是否已处理，重试可能重复消耗
 * 招募令、宝箱等不可逆资源，因此绝不能被当作限流重试。
 */
/** 明确的服务器限流业务码 */
export const RATE_LIMIT_CODES = Object.freeze([
  400312, 200400, 400340, 429, 12400000,
]);
const RATE_LIMIT_CODE_SET = new Set(RATE_LIMIT_CODES);
/** 错误消息中的限流码或文案 */
const RATE_LIMIT_TEXT_PATTERN =
  /(?:^|\D)(?:400312|200400|400340|429|12400000)(?!\d)|操作过快|操作太快|请求过于频繁|操作过于频繁|领取过于频繁|限流|too many/i;
/** 单条命令遇到限流后的默认重试等待（毫秒），对应第 1/2/3 次重试 */
export const DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS = Object.freeze([
  1000, 2000, 4000,
]);
/** 批量循环里额外兜底的限流重试等待（毫秒） */
export const BATCH_RATE_LIMIT_RETRY_DELAYS_MS = Object.freeze([
  2000, 4000, 8000,
]);
/** 只读查询遇到超时/回包未确认时的最大重试次数 */
export const READ_ONLY_TIMEOUT_MAX_RETRIES = 2;
/** 只读查询超时重试前的等待（毫秒），对应第 1/2 次重试 */
export const READ_ONLY_TIMEOUT_RETRY_DELAYS_MS = Object.freeze([1000, 2000]);
const READ_ONLY_COMMANDS = new Set([
  "store_goodslist",
  "legion_storegoodslist",
  "collection_goodslist",
]);
const READ_ONLY_COMMAND_PATTERN =
  /(?:^|_)(?:get|list|info|rank|state|details|record|goodslist)/i;
const AMBIGUOUS_SEND_PATTERN =
  /请求超时|连接已关闭|连接在建立前已关闭|未连接|socket|ECONN|EPIPE|closed|timed out|timeout/i;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * 读取错误对象上的数值型业务码。
 * @param {unknown} value 原始值
 * @returns {number | null} 有限整数，无法解析时为 null
 */
function toErrorCode(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return null;
}
/**
 * 收集错误对象上可能携带的限流线索。
 * @param {unknown} error 捕获到的异常
 * @returns {string[]} 待检查的文本
 */
function collectErrorTexts(error) {
  if (error === null || error === undefined) {
    return [];
  }
  if (typeof error !== "object") {
    return [String(error)];
  }
  const record = /** @type {Record<string, unknown>} */ (error);
  const texts = [];
  for (const key of ["message", "rawMessage", "hint", "error", "msg"]) {
    if (typeof record[key] === "string" && record[key]) {
      texts.push(record[key]);
    }
  }
  const response = /** @type {Record<string, unknown> | undefined} */ (
    record.response
  );
  if (response && typeof response === "object") {
    for (const key of ["data", "message", "error"]) {
      const value = response[key];
      if (typeof value === "string" && value) {
        texts.push(value);
      } else if (value && typeof value === "object") {
        const nested = /** @type {Record<string, unknown>} */ (value);
        if (typeof nested.message === "string" && nested.message) {
          texts.push(nested.message);
        }
      }
    }
  }
  return texts;
}
/**
 * 判断错误是否为服务器明确返回的限流错误。
 * @param {unknown} error 捕获到的异常
 * @returns {boolean} 明确的限流错误返回 true；超时/断线/网络错误返回 false
 */
export function isRateLimitError(error) {
  if (error === null || error === undefined) {
    return false;
  }
  if (typeof error === "object") {
    const record = /** @type {Record<string, unknown>} */ (error);
    const codeCandidates = [
      record.code,
      record.serverErrorCode,
      record.errorCode,
      record.status,
      record.statusCode,
      /** @type {Record<string, unknown> | undefined} */ (record.response)
        ?.status,
      /** @type {Record<string, unknown> | undefined} */ (record.response)?.data
        ?.code,
    ];
    for (const candidate of codeCandidates) {
      const code = toErrorCode(candidate);
      if (code !== null && RATE_LIMIT_CODE_SET.has(code)) {
        return true;
      }
    }
  }
  return collectErrorTexts(error).some((text) =>
    RATE_LIMIT_TEXT_PATTERN.test(text),
  );
}
/**
 * 判断命令是否为只读查询（可安全重试超时/回包未确认）。
 * 写操作（招募、开箱、购买、战斗等）必须返回 false。
 * @param {unknown} cmd 协议命令
 * @returns {boolean} 只读查询命令返回 true
 */
export function isReadOnlyCommand(cmd) {
  if (typeof cmd !== "string" || !cmd.trim()) return false;
  const normalized = cmd.trim();
  if (READ_ONLY_COMMANDS.has(normalized)) return true;
  return READ_ONLY_COMMAND_PATTERN.test(normalized);
}
/**
 * 判断错误是否为无法确认服务器是否已处理的结果（超时、断线等）。
 * 这类错误只允许对只读查询重试。
 * @param {unknown} error 捕获到的异常
 * @returns {boolean} 无法确认发送结果时返回 true
 */
export function isAmbiguousSendError(error) {
  if (error === null || error === undefined) return false;
  if (isRateLimitError(error)) return false;
  if (typeof error === "object") {
    const code = /** @type {Record<string, unknown>} */ (error).code;
    if (typeof code === "string" && AMBIGUOUS_SEND_PATTERN.test(code)) {
      return true;
    }
  }
  return collectErrorTexts(error).some((text) =>
    AMBIGUOUS_SEND_PATTERN.test(text),
  );
}
/**
 * 计算第 attempt 次重试（从 0 开始）的等待时间。
 * @param {number} attempt 已失败次数，从 0 开始
 * @param {readonly number[]} delays 等待时间表
 * @returns {number} 等待毫秒数
 */
export function getRateLimitRetryDelay(
  attempt,
  delays = DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS,
) {
  if (!Array.isArray(delays) || delays.length === 0) {
    return 0;
  }
  const index = Math.min(
    Math.max(0, Math.trunc(Number(attempt) || 0)),
    delays.length - 1,
  );
  const delay = Number(delays[index]);
  return Number.isFinite(delay) && delay > 0 ? delay : 0;
}
/**
 * 仅对明确的服务器限流错误等待后重试；只读查询遇到超时/回包未确认时
 * 额外最多重试 2 次；其他错误（尤其写命令的超时）立即抛出。
 * @template T
 * @param {() => Promise<T>} task 实际发送函数
 * @param {object} [options] 重试选项
 * @param {number} [options.maxRetries] 最大重试次数
 * @param {readonly number[]} [options.delays] 每次重试前的等待毫秒数
 * @param {(ms: number) => Promise<void>} [options.sleepFn] 可注入的等待函数
 * @param {(info: { attempt: number, delayMs: number, error: unknown }) => void} [options.onRetry] 重试回调
 * @param {string} [options.cmd] 协议命令，提供后才启用只读查询超时重试
 * @param {number} [options.maxReadOnlyRetries] 只读查询超时最大重试次数
 * @param {readonly number[]} [options.readOnlyDelays] 只读查询超时重试等待时间表
 * @param {(info: { attempt: number, delayMs: number, error: unknown }) => void} [options.onReadOnlyRetry] 只读查询超时重试回调
 * @returns {Promise<T>} 任务结果
 */
export async function retryOnRateLimit(
  task,
  {
    maxRetries = DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS.length,
    delays = DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS,
    sleepFn = defaultSleep,
    onRetry,
    cmd,
    maxReadOnlyRetries = READ_ONLY_TIMEOUT_MAX_RETRIES,
    readOnlyDelays = READ_ONLY_TIMEOUT_RETRY_DELAYS_MS,
    onReadOnlyRetry,
  } = {},
) {
  const retryLimit = Math.max(0, Math.trunc(Number(maxRetries) || 0));
  const readOnlyRetryLimit =
    cmd && isReadOnlyCommand(cmd)
      ? Math.max(0, Math.trunc(Number(maxReadOnlyRetries) || 0))
      : 0;
  let attempt = 0;
  let readOnlyAttempt = 0;
  for (;;) {
    try {
      return await task();
    } catch (error) {
      if (isRateLimitError(error)) {
        if (attempt >= retryLimit) throw error;
        const delayMs = getRateLimitRetryDelay(attempt, delays);
        attempt += 1;
        onRetry?.({ attempt, delayMs, error });
        if (delayMs > 0) {
          await sleepFn(delayMs);
        }
        continue;
      }
      if (
        readOnlyRetryLimit > 0 &&
        isAmbiguousSendError(error) &&
        readOnlyAttempt < readOnlyRetryLimit
      ) {
        const delayMs = getRateLimitRetryDelay(readOnlyAttempt, readOnlyDelays);
        readOnlyAttempt += 1;
        onReadOnlyRetry?.({ attempt: readOnlyAttempt, delayMs, error });
        if (delayMs > 0) {
          await sleepFn(delayMs);
        }
        continue;
      }
      throw error;
    }
  }
}
/**
 * 通过 tokenStore 发送一条命令，遇到明确的服务器限流时等待重试。
 * @param {object} options 发送参数
 * @param {object} options.tokenStore 含 sendMessageWithPromise 的 store
 * @param {string} options.tokenId 账号连接 ID
 * @param {string} options.cmd 协议命令
 * @param {object} [options.params] 命令参数
 * @param {number} [options.timeout] 超时毫秒数
 * @param {number} [options.maxRetries] 最大重试次数
 * @param {readonly number[]} [options.delays] 重试等待时间表
 * @param {(ms: number) => Promise<void>} [options.sleepFn] 可注入的等待函数
 * @param {(info: { attempt: number, delayMs: number, error: unknown }) => void} [options.onRetry] 重试回调
 * @returns {Promise<unknown>} 服务器响应
 */
export function sendWithRateLimitRetry({
  tokenStore,
  tokenId,
  cmd,
  params = {},
  timeout = 5000,
  maxRetries = BATCH_RATE_LIMIT_RETRY_DELAYS_MS.length,
  delays = BATCH_RATE_LIMIT_RETRY_DELAYS_MS,
  sleepFn = defaultSleep,
  onRetry,
}) {
  return retryOnRateLimit(
    () => tokenStore.sendMessageWithPromise(tokenId, cmd, params, timeout),
    { maxRetries, delays, sleepFn, onRetry },
  );
}
