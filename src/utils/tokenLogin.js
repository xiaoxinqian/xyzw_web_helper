const MAINTENANCE_PATTERN = /停机维护|停服维护|正在维护|维护中|服务器维护/;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAINTENANCE_DATE_PATTERN =
  /预计\s*(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T]+(\d{1,2})[:：](\d{2})(?::(\d{2}))?)?\s*开服/;
const MAINTENANCE_MONTH_DAY_PATTERN =
  /预计\s*(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2})[:：](\d{2})(?::(\d{2}))?)?\s*开服/;

function pushLoginText(value, texts) {
  if (typeof value === "string") {
    if (value.trim()) texts.push(value);
    return;
  }
  if (value && typeof value === "object") {
    for (const key of [
      "content",
      "text",
      "message",
      "notice",
      "announcement",
      "hint",
      "description",
    ]) {
      pushLoginText(value[key], texts);
    }
  }
}

function collectLoginErrorTexts(error) {
  const texts = [];
  if (typeof error === "string") {
    pushLoginText(error, texts);
    return texts;
  }
  if (!error || typeof error !== "object") return texts;
  for (const key of [
    "rawMessage",
    "message",
    "error",
    "hint",
    "announcement",
    "notice",
    "description",
  ]) {
    pushLoginText(error[key], texts);
  }
  if (error.response && typeof error.response === "object") {
    pushLoginText(error.response.data, texts);
  }
  return texts;
}

function normalizeLoginTexts(input) {
  if (Array.isArray(input)) {
    return input.flatMap((item) => normalizeLoginTexts(item));
  }
  if (typeof input === "string") {
    return input.trim() ? [input] : [];
  }
  return collectLoginErrorTexts(input);
}

function parseBeijingTimestamp(
  year,
  month,
  day,
  hour = 0,
  minute = 0,
  second = 0,
) {
  const values = [year, month, day, hour, minute, second].map(Number);
  if (!values.every(Number.isFinite)) return null;
  const [y, mo, d, h, mi, s] = values;
  if (
    mo < 1 ||
    mo > 12 ||
    d < 1 ||
    d > 31 ||
    h < 0 ||
    h > 23 ||
    mi < 0 ||
    mi > 59 ||
    s < 0 ||
    s > 59
  ) {
    return null;
  }
  const timestamp = Date.UTC(y, mo - 1, d, h, mi, s) - BEIJING_OFFSET_MS;
  const check = new Date(timestamp + BEIJING_OFFSET_MS);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return timestamp;
}

/**
 * 判断登录失败文本是否属于服务器停机维护。
 * @param {unknown} input 错误对象或文本
 * @returns {boolean} 停机维护提示返回 true
 */
export function isMaintenanceError(input) {
  return normalizeLoginTexts(input).some((text) =>
    MAINTENANCE_PATTERN.test(text),
  );
}

/**
 * 从公告或错误文本中解析「预计 YYYY-MM-DD HH:mm(:ss) 开服」的北京时间。
 * @param {unknown} input 错误对象、公告文本或文本数组
 * @param {number} [now] 当前时间戳（用于补全年份）
 * @returns {number | null} 开服时间戳，无法解析时为 null
 */
export function parseMaintenanceOpenAt(input, now = Date.now()) {
  const source = normalizeLoginTexts(input).join(" ");
  const dateMatch = source.match(MAINTENANCE_DATE_PATTERN);
  if (dateMatch) {
    const timestamp = parseBeijingTimestamp(
      dateMatch[1],
      dateMatch[2],
      dateMatch[3],
      dateMatch[4] ?? 0,
      dateMatch[5] ?? 0,
      dateMatch[6] ?? 0,
    );
    if (timestamp !== null) return timestamp;
  }
  const monthDayMatch = source.match(MAINTENANCE_MONTH_DAY_PATTERN);
  if (monthDayMatch) {
    const year = new Date(now + BEIJING_OFFSET_MS).getUTCFullYear();
    const timestamp = parseBeijingTimestamp(
      year,
      monthDayMatch[1],
      monthDayMatch[2],
      monthDayMatch[3] ?? 0,
      monthDayMatch[4] ?? 0,
      monthDayMatch[5] ?? 0,
    );
    if (timestamp !== null) return timestamp;
  }
  return null;
}

function formatBeijingDateTime(timestamp) {
  const date = new Date(timestamp + BEIJING_OFFSET_MS);
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

function describeMaintenanceError(input) {
  const openAt = parseMaintenanceOpenAt(input);
  if (openAt !== null) {
    return `游戏服务器停机维护中，公告预计 ${formatBeijingDateTime(openAt)} 开服，请稍后再试`;
  }
  return "游戏服务器停机维护中，请稍后再试";
}

function describeTokenError(error, text, errorCode) {
  // A message already formatted by this module may pass through another catch.
  if (/（错误码：\d+）$/.test(text)) return text;
  if (text.includes("其他标签页")) return text;
  const maintenanceTexts = [text, ...collectLoginErrorTexts(error)];
  if (isMaintenanceError(maintenanceTexts)) {
    return describeMaintenanceError(maintenanceTexts);
  }
  if (/check\s+token\s+error/i.test(text)) {
    return "Token 校验失败，登录凭证可能已失效，请刷新 Token 或重新导入后再登录";
  }
  if (/token.*expir|token.*过期|凭证.*过期|登录.*过期/i.test(text)) {
    return "Token 已过期，请刷新 Token 或重新导入 BIN 文件后再登录";
  }
  if (
    [400340, 200400, 400312, 429].includes(errorCode) ||
    /频繁|限流|too many/i.test(text)
  ) {
    return "操作过于频繁，请稍后重试";
  }
  if (/timeout|timed out|超时/i.test(text) || error?.code === "ECONNABORTED") {
    return "登录超时，请检查网络后重试";
  }
  if (
    /invalid.*token|token.*invalid|token.*无效|凭证.*失效|认证.*失效/i.test(
      text,
    )
  ) {
    return "Token 无效，请重新导入后再登录";
  }
  if (/kick|other.*login|异地|其他.*登录|重复登录/i.test(text)) {
    return "账号已在其他地方登录，请退出其他连接后重试";
  }
  if ([401, 403].includes(errorCode)) {
    return "登录认证失败，请刷新 Token 或重新导入后再试";
  }
  if (
    !text ||
    /\[object (?:Event|Object)\]|network error|failed to fetch|websocket.*error/i.test(
      text,
    )
  ) {
    return "连接失败，请检查网络；若仍无法登录，请刷新 Token 后重试";
  }
  return text;
}

/** Translate login failures while preserving the actual server error code. */
export function getTokenErrorMessage(error, code = 0) {
  const text = String(
    error?.rawMessage ||
      error?.message ||
      error?.error ||
      error?.hint ||
      error ||
      "",
  );
  const errorCode = Number(code || error?.code || error?.response?.status);
  const message = describeTokenError(error, text, errorCode);
  if (!Number.isInteger(errorCode) || errorCode <= 0) return message;
  const withoutCode = message.replace(/\s*（错误码：\d+）$/, "");
  return `${withoutCode}（错误码：${errorCode}）`;
}

/** Reject missing credentials before an auth response can become a stored token. */
export function getAuthUserData(message) {
  const code = Number(message?.code) || 0;
  if (message?.error || code) {
    const rawMessage = message?.error || message?.hint || "认证失败";
    const context = {
      ...(message && typeof message === "object" ? message : {}),
      rawMessage,
    };
    throw Object.assign(new Error(getTokenErrorMessage(context, code)), {
      code,
      rawMessage,
    });
  }
  const data = message?.getData?.();
  const credential = data?.roleToken || data?.token;
  if (typeof credential === "string" && credential.trim()) return data;
  throw new Error(
    "认证响应中没有有效 Token，BIN 文件可能已失效，请重新获取后导入",
  );
}
