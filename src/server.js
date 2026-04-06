import crypto from "node:crypto";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAppStateStore } from "./appStateStore.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const DATA_DIR = path.join(ROOT_DIR, "data");
const ENV_PATH = path.join(ROOT_DIR, ".env");
const LINE_API_BASE_URL = "https://api.line.me/v2/bot";
const DEFAULT_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Taipei";
const LINE_WAKE_WORD = "小財";

loadEnvFile(ENV_PATH);

const PORT = Number(process.env.PORT || 8080);
const DISPATCH_SECRET = (process.env.DISPATCH_SECRET || "").trim();
const FRONTEND_PASSWORD_SECRET = (process.env.FRONTEND_PASSWORD_SECRET || "").trim();
const AUTH_COOKIE_NAME = "line_reminder_console_session";
const AUTH_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const AUTH_SIGNING_KEY = FRONTEND_PASSWORD_SECRET
  ? crypto.createHash("sha256").update(`line-reminder-console:${FRONTEND_PASSWORD_SECRET}`).digest()
  : null;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const REMINDER_CATEGORY_LABELS = {
  rent: "收租",
  electric: "查電表",
  water: "查水表",
  other: "其他",
};

const REMINDER_STATUS_LABELS = {
  draft: "待補時間",
  pending: "待提醒",
  sent: "已送出",
  done: "已完成",
  cancelled: "已取消",
};

const REMINDER_RECURRENCE_LABELS = {
  none: "單次",
  monthly: "每月重複",
};

const REMINDER_RECURRENCE_MONTH_PARITY_LABELS = {
  all: "每個月",
  odd: "奇數月",
  even: "偶數月",
};

const REMINDER_DISPATCH_STAGE_LABELS = {
  dayBefore20: "前一天晚上 8 點提醒",
  dayOf7: "當天早上 7 點提醒",
};

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) {
    return;
  }

  const raw = readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const equalIndex = trimmed.indexOf("=");
    if (equalIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, equalIndex).trim();
    let value = trimmed.slice(equalIndex + 1).trim();

    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }

    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function hasLineConfig() {
  return Boolean(process.env.LINE_CHANNEL_SECRET && process.env.LINE_CHANNEL_ACCESS_TOKEN);
}

function hasFrontendPassword() {
  return Boolean(FRONTEND_PASSWORD_SECRET);
}

function getLineWebhookUrl() {
  const baseUrl = (process.env.LINE_WEBHOOK_BASE_URL || "").trim().replace(/\/$/, "");
  return baseUrl ? `${baseUrl}/webhooks/line` : "";
}

function logRuntimeEvent(event, details = {}) {
  console.log(
    JSON.stringify({
      event,
      timestamp: new Date().toISOString(),
      ...details,
    }),
  );
}

function parseCookies(request) {
  const cookieHeader = String(request.headers.cookie || "");
  if (!cookieHeader) {
    return {};
  }

  return cookieHeader.split(";").reduce((result, cookiePart) => {
    const [rawName, ...rawValueParts] = cookiePart.trim().split("=");
    if (!rawName) {
      return result;
    }

    result[rawName] = decodeURIComponent(rawValueParts.join("=") || "");
    return result;
  }, {});
}

function shouldUseSecureCookie(request) {
  const forwardedProto = String(request.headers["x-forwarded-proto"] || "").trim().toLowerCase();
  return forwardedProto.includes("https") || process.env.NODE_ENV === "production";
}

function serializeCookie(name, value, request, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "HttpOnly", "SameSite=Lax"];

  if (typeof options.maxAge === "number") {
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  }

  if (options.expires instanceof Date) {
    parts.push(`Expires=${options.expires.toUTCString()}`);
  }

  if (shouldUseSecureCookie(request)) {
    parts.push("Secure");
  }

  return parts.join("; ");
}

function createAuthSessionSignature(expiresAt) {
  if (!AUTH_SIGNING_KEY) {
    return "";
  }

  return crypto.createHmac("sha256", AUTH_SIGNING_KEY).update(String(expiresAt)).digest("hex");
}

function createAuthSessionToken() {
  const expiresAt = Date.now() + AUTH_SESSION_TTL_MS;
  return `${expiresAt}.${createAuthSessionSignature(expiresAt)}`;
}

function buildAuthCookieHeader(request) {
  return serializeCookie(AUTH_COOKIE_NAME, createAuthSessionToken(), request, {
    maxAge: AUTH_SESSION_TTL_MS / 1000,
    expires: new Date(Date.now() + AUTH_SESSION_TTL_MS),
  });
}

function buildExpiredAuthCookieHeader(request) {
  return serializeCookie(AUTH_COOKIE_NAME, "", request, {
    maxAge: 0,
    expires: new Date(0),
  });
}

function verifyAuthSessionToken(token) {
  if (!hasFrontendPassword()) {
    return false;
  }

  const rawToken = String(token || "").trim();
  if (!rawToken.includes(".")) {
    return false;
  }

  const [rawExpiresAt, signature] = rawToken.split(".", 2);
  const expiresAt = Number(rawExpiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return false;
  }

  const expectedSignature = createAuthSessionSignature(expiresAt);
  if (!signature || signature.length !== expectedSignature.length) {
    return false;
  }

  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature));
}

function isAuthenticatedRequest(request) {
  const cookies = parseCookies(request);
  return verifyAuthSessionToken(cookies[AUTH_COOKIE_NAME]);
}

function redirect(response, location) {
  response.writeHead(302, {
    Location: location,
    "Cache-Control": "no-store",
  });
  response.end();
}

function isProtectedApiPath(pathname) {
  if (!pathname.startsWith("/api/")) {
    return false;
  }

  return !["/api/health", "/api/auth/login", "/api/auth/logout", "/api/auth/session", "/api/dispatch/run"].includes(pathname);
}

function assertAdminAccess(request, response, pathname) {
  if (isAuthenticatedRequest(request)) {
    return true;
  }

  if (pathname.startsWith("/api/")) {
    sendJson(response, 401, {
      error: "auth_required",
      message: "請先輸入管理密碼。",
    });
    return false;
  }

  redirect(response, "/");
  return false;
}

function normalizeIsoDateTime(value) {
  if (!value) {
    return null;
  }

  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return date.toISOString();
}

function createEmptyAppState() {
  return {
    settings: {
      timezone: DEFAULT_TIMEZONE,
      defaultTargetId: null,
      defaultTargetType: null,
    },
    lineConversations: [],
    reminders: [],
    commandLogs: [],
    dispatchLogs: [],
  };
}

function normalizeReminderCategory(value, fallback = "other") {
  const normalized = String(value || fallback).trim().toLowerCase();
  const aliasMap = {
    general: "other",
    meter: "water",
    management: "other",
    bill: "other",
  };
  const canonical = aliasMap[normalized] || normalized;
  const fallbackCanonical = aliasMap[fallback] || fallback;
  return REMINDER_CATEGORY_LABELS[canonical] ? canonical : fallbackCanonical;
}

function normalizeReminderStatus(value, fallback = "pending") {
  const normalized = String(value || fallback).trim().toLowerCase();
  return REMINDER_STATUS_LABELS[normalized] ? normalized : fallback;
}

function inferCategory(text) {
  const raw = String(text || "");
  if (/電表|電錶/.test(raw)) {
    return "electric";
  }

  if (/水表/.test(raw)) {
    return "water";
  }

  if (/收租|房租|租金/.test(raw)) {
    return "rent";
  }

  return "other";
}

function normalizeReminderDispatchState(value) {
  const source = value && typeof value === "object" ? value : {};
  const occurrencesSource = source.occurrences && typeof source.occurrences === "object" ? source.occurrences : {};
  return {
    activatedAt: normalizeIsoDateTime(source.activatedAt),
    dayBefore20SentAt: normalizeIsoDateTime(source.dayBefore20SentAt),
    dayOf7SentAt: normalizeIsoDateTime(source.dayOf7SentAt),
    occurrences: Object.fromEntries(
      Object.entries(occurrencesSource).map(([key, entry]) => [
        key,
        {
          dayBefore20SentAt: normalizeIsoDateTime(entry?.dayBefore20SentAt),
          dayOf7SentAt: normalizeIsoDateTime(entry?.dayOf7SentAt),
        },
      ]),
    ),
  };
}

function normalizeReminderRecurrence(value) {
  const source = value && typeof value === "object" ? value : {};
  const rawType = typeof value === "string" ? value : source.type;
  const type = String(rawType || "none").trim().toLowerCase();
  const aliasType = {
    monthly_odd: "monthly",
    monthly_even: "monthly",
  }[type] || type;
  const rawMonthParity =
    source.monthParity ||
    (type === "monthly_odd" ? "odd" : null) ||
    (type === "monthly_even" ? "even" : null) ||
    "all";
  const monthParity = String(rawMonthParity || "all").trim().toLowerCase();

  return {
    type: aliasType === "monthly" ? "monthly" : "none",
    monthParity: ["odd", "even"].includes(monthParity) ? monthParity : "all",
  };
}

function normalizeReminder(record) {
  const source = record && typeof record === "object" ? record : {};
  const now = new Date().toISOString();
  const scheduledFor = normalizeIsoDateTime(source.scheduledFor);
  const fallbackStatus = scheduledFor ? "pending" : "draft";
  const status = normalizeReminderStatus(source.status, fallbackStatus);

  return {
    id: source.id || crypto.randomUUID(),
    title: String(source.title || source.rawText || "未命名提醒").trim() || "未命名提醒",
    notes: String(source.notes || "").trim(),
    category: normalizeReminderCategory(source.category, inferCategory(source.title || source.rawText || "")),
    scheduledFor,
    status,
    source: ["line", "web", "system"].includes(source.source) ? source.source : "web",
    targetId: source.targetId || null,
    targetType: ["group", "room", "user"].includes(source.targetType) ? source.targetType : null,
    rawText: String(source.rawText || "").trim(),
    parseStatus: String(source.parseStatus || (scheduledFor ? "parsed" : "pending_parse")).trim(),
    createdAt: normalizeIsoDateTime(source.createdAt) || now,
    updatedAt: normalizeIsoDateTime(source.updatedAt) || now,
    sentAt: normalizeIsoDateTime(source.sentAt),
    completedAt: normalizeIsoDateTime(source.completedAt),
    recurrence: normalizeReminderRecurrence(source.recurrence),
    dispatchState: normalizeReminderDispatchState(source.dispatchState),
  };
}

function normalizeConversation(record) {
  const source = record && typeof record === "object" ? record : {};
  return {
    id: String(source.id || "").trim(),
    type: ["group", "room", "user"].includes(source.type) ? source.type : "unknown",
    firstSeenAt: normalizeIsoDateTime(source.firstSeenAt) || new Date().toISOString(),
    lastSeenAt: normalizeIsoDateTime(source.lastSeenAt) || new Date().toISOString(),
    lastMessageText: String(source.lastMessageText || "").trim(),
  };
}

function normalizeCommandLog(record) {
  const source = record && typeof record === "object" ? record : {};
  return {
    id: source.id || crypto.randomUUID(),
    createdAt: normalizeIsoDateTime(source.createdAt) || new Date().toISOString(),
    sourceType: String(source.sourceType || "unknown"),
    conversationId: source.conversationId || null,
    text: String(source.text || "").trim(),
    intent: String(source.intent || "unknown"),
    resultSummary: String(source.resultSummary || "").trim(),
  };
}

function normalizeDispatchLog(record) {
  const source = record && typeof record === "object" ? record : {};
  return {
    id: source.id || crypto.randomUUID(),
    createdAt: normalizeIsoDateTime(source.createdAt) || new Date().toISOString(),
    reminderId: source.reminderId || null,
    reminderTitle: String(source.reminderTitle || "").trim(),
    targetId: source.targetId || null,
    targetType: source.targetType || null,
    status: source.status === "failed" ? "failed" : "sent",
    detail: String(source.detail || "").trim(),
  };
}

function normalizeAppState(value) {
  const state = value && typeof value === "object" ? value : {};
  const empty = createEmptyAppState();

  return {
    settings: {
      timezone: String(state.settings?.timezone || empty.settings.timezone),
      defaultTargetId: state.settings?.defaultTargetId || null,
      defaultTargetType: ["group", "room", "user"].includes(state.settings?.defaultTargetType)
        ? state.settings.defaultTargetType
        : null,
    },
    lineConversations: Array.isArray(state.lineConversations)
      ? state.lineConversations.map(normalizeConversation).filter((item) => item.id)
      : [],
    reminders: Array.isArray(state.reminders) ? state.reminders.map(normalizeReminder) : [],
    commandLogs: Array.isArray(state.commandLogs) ? state.commandLogs.map(normalizeCommandLog) : [],
    dispatchLogs: Array.isArray(state.dispatchLogs) ? state.dispatchLogs.map(normalizeDispatchLog) : [],
  };
}

const appStateStore = createAppStateStore({
  dataDir: DATA_DIR,
  createEmptyAppState,
  normalizeAppState,
  logRuntimeEvent,
});

async function readAppState() {
  return appStateStore.readState();
}

async function writeAppState(state) {
  await appStateStore.writeState(state);
}

function getSourceIdentity(source) {
  if (!source || typeof source !== "object") {
    return null;
  }

  if (source.type === "group" && source.groupId) {
    return { type: "group", id: source.groupId };
  }

  if (source.type === "room" && source.roomId) {
    return { type: "room", id: source.roomId };
  }

  if (source.type === "user" && source.userId) {
    return { type: "user", id: source.userId };
  }

  return null;
}

function upsertLineConversation(state, source, lastMessageText = "") {
  const identity = getSourceIdentity(source);
  if (!identity) {
    return null;
  }

  const now = new Date().toISOString();
  const existing = state.lineConversations.find((item) => item.id === identity.id && item.type === identity.type);

  if (existing) {
    existing.lastSeenAt = now;
    if (lastMessageText) {
      existing.lastMessageText = lastMessageText;
    }
    return existing;
  }

  const entry = normalizeConversation({
    id: identity.id,
    type: identity.type,
    firstSeenAt: now,
    lastSeenAt: now,
    lastMessageText,
  });

  state.lineConversations.unshift(entry);
  state.lineConversations = state.lineConversations.slice(0, 40);

  if (!state.settings.defaultTargetId && identity.type !== "unknown") {
    state.settings.defaultTargetId = identity.id;
    state.settings.defaultTargetType = identity.type;
  }

  return entry;
}
function appendCommandLog(state, commandLog) {
  state.commandLogs.unshift(normalizeCommandLog(commandLog));
  state.commandLogs = state.commandLogs.slice(0, 120);
}

function appendDispatchLog(state, dispatchLog) {
  state.dispatchLogs.unshift(normalizeDispatchLog(dispatchLog));
  state.dispatchLogs = state.dispatchLogs.slice(0, 120);
}

function upsertReminder(state, reminderInput) {
  const reminder = normalizeReminder(reminderInput);
  const index = state.reminders.findIndex((item) => item.id === reminder.id);
  if (index === -1) {
    state.reminders.unshift(reminder);
  } else {
    state.reminders[index] = reminder;
  }
  return reminder;
}

function deleteReminder(state, reminderId) {
  const index = state.reminders.findIndex((item) => item.id === reminderId);
  if (index === -1) {
    return false;
  }

  state.reminders.splice(index, 1);
  return true;
}

function compareNullableDates(left, right) {
  if (!left && !right) {
    return 0;
  }

  if (!left) {
    return 1;
  }

  if (!right) {
    return -1;
  }

  return left.localeCompare(right);
}

function sortReminders(reminders, timeZone = DEFAULT_TIMEZONE, referenceDate = new Date()) {
  return [...reminders].sort((left, right) => {
    const statusWeight = {
      pending: 0,
      draft: 1,
      sent: 2,
      done: 3,
      cancelled: 4,
    };

    const statusDiff = (statusWeight[left.status] ?? 9) - (statusWeight[right.status] ?? 9);
    if (statusDiff !== 0) {
      return statusDiff;
    }

    const scheduledDiff = compareNullableDates(
      getReminderDisplayScheduledFor(left, timeZone, referenceDate),
      getReminderDisplayScheduledFor(right, timeZone, referenceDate),
    );
    if (scheduledDiff !== 0) {
      return scheduledDiff;
    }

    return (right.updatedAt || "").localeCompare(left.updatedAt || "");
  });
}

function pickDefaultTarget(state) {
  if (state.settings.defaultTargetId && state.settings.defaultTargetType) {
    return (
      state.lineConversations.find(
        (item) => item.id === state.settings.defaultTargetId && item.type === state.settings.defaultTargetType,
      ) || {
        id: state.settings.defaultTargetId,
        type: state.settings.defaultTargetType,
      }
    );
  }

  const sorted = [...state.lineConversations].sort((left, right) =>
    (right.lastSeenAt || "").localeCompare(left.lastSeenAt || ""),
  );
  return sorted.find((item) => item.type === "group") || sorted[0] || null;
}

function resolveReminderTarget(state, reminder) {
  if (reminder.targetId && reminder.targetType) {
    return { id: reminder.targetId, type: reminder.targetType };
  }

  return pickDefaultTarget(state);
}

function startOfDay(date) {
  const value = new Date(date);
  value.setHours(0, 0, 0, 0);
  return value;
}

function addDays(date, count) {
  const value = new Date(date);
  value.setDate(value.getDate() + count);
  return value;
}

function isSameDay(left, right) {
  return startOfDay(left).getTime() === startOfDay(right).getTime();
}

function tryParseReminderDate(rawText, now = new Date()) {
  const base = startOfDay(now);

  if (rawText.includes("今天")) {
    return base;
  }

  if (rawText.includes("明天")) {
    return addDays(base, 1);
  }

  if (rawText.includes("後天")) {
    return addDays(base, 2);
  }

  const afterMatch = rawText.match(/(\d{1,3})\s*天後/);
  if (afterMatch) {
    return addDays(base, Number(afterMatch[1]));
  }

  const fullDateMatch = rawText.match(/(\d{4})[\/-年](\d{1,2})[\/-月](\d{1,2})日?/);
  if (fullDateMatch) {
    return startOfDay(new Date(Number(fullDateMatch[1]), Number(fullDateMatch[2]) - 1, Number(fullDateMatch[3])));
  }

  const shortDateMatch = rawText.match(/(\d{1,2})[\/-月](\d{1,2})日?/);
  if (shortDateMatch) {
    const month = Number(shortDateMatch[1]) - 1;
    const day = Number(shortDateMatch[2]);
    const candidate = startOfDay(new Date(base.getFullYear(), month, day));
    if (candidate < base) {
      candidate.setFullYear(candidate.getFullYear() + 1);
    }
    return candidate;
  }

  return null;
}

function normalizeReminderHour(period, hour, minute, meridiem = "") {
  let normalizedHour = parseFlexibleNumberToken(hour);
  const normalizedMinute = parseFlexibleNumberToken(minute || 0);
  const normalizedMeridiem = String(meridiem || "").trim().toLowerCase();

  if (!Number.isFinite(normalizedHour) || !Number.isFinite(normalizedMinute)) {
    return null;
  }

  if (normalizedMeridiem === "pm") {
    if (normalizedHour < 12) {
      normalizedHour += 12;
    }
  } else if (normalizedMeridiem === "am") {
    if (normalizedHour === 12) {
      normalizedHour = 0;
    }
  } else if (period === "下午" || period === "晚上") {
    if (normalizedHour < 12) {
      normalizedHour += 12;
    }
  } else if (period === "中午") {
    if (normalizedHour < 11) {
      normalizedHour += 12;
    }
  } else if (period === "上午" || period === "早上" || period === "清晨") {
    if (normalizedHour === 12) {
      normalizedHour = 0;
    }
  }

  return { hour: normalizedHour, minute: normalizedMinute };
}

function normalizeDigitToken(token) {
  return String(token ?? "")
    .trim()
    .replace(/[０-９]/g, (char) => String(char.charCodeAt(0) - 65248));
}

function parseChineseNumberToken(token) {
  const normalized = String(token ?? "").trim();
  const numberMap = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    兩: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
    十一: 11,
    十二: 12,
    十三: 13,
    十四: 14,
    十五: 15,
    十六: 16,
    十七: 17,
    十八: 18,
    十九: 19,
    二十: 20,
    二十一: 21,
    二十二: 22,
    二十三: 23,
    二十四: 24,
    二十五: 25,
    二十六: 26,
    二十七: 27,
    二十八: 28,
    二十九: 29,
    三十: 30,
    三十一: 31,
  };
  const digitMap = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    兩: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };

  if (!normalized) {
    return Number.NaN;
  }

  if (Number.isFinite(numberMap[normalized])) {
    return numberMap[normalized];
  }

  if (normalized === "十") {
    return 10;
  }

  if (!normalized.includes("十")) {
    return digitMap[normalized] ?? Number.NaN;
  }

  const [left, right] = normalized.split("十");
  const tens = left ? digitMap[left] : 1;
  const ones = right ? digitMap[right] : 0;

  if (!Number.isFinite(tens) || !Number.isFinite(ones)) {
    return Number.NaN;
  }

  return tens * 10 + ones;
}

function replaceChineseTimeNumerals(rawText) {
  return String(rawText || "").replace(
    /([零〇一二兩三四五六七八九十]{1,3})(?=點(?:半)?)/g,
    (token) => {
      const parsed = parseChineseNumberToken(token);
      return Number.isFinite(parsed) ? String(parsed) : token;
    },
  );
}

function parseFlexibleNumberToken(token) {
  const normalized = normalizeDigitToken(token);
  if (/^\d+$/.test(normalized)) {
    return Number(normalized);
  }

  return parseChineseNumberToken(normalized);
}

function parseChineseHourWord(token) {
  const hourMap = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    兩: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
    十一: 11,
    十二: 12,
    十三: 13,
    十四: 14,
    十五: 15,
    十六: 16,
    十七: 17,
    十八: 18,
    十九: 19,
    二十: 20,
    二十一: 21,
    二十二: 22,
    二十三: 23,
    二十四: 24,
  };

  return hourMap[String(token ?? "").trim()] ?? Number.NaN;
}

function tryParseReminderTime(rawText) {
  const normalizedText = replaceChineseTimeNumerals(rawText);
  const colonMatch = normalizedText.match(/(清晨|早上|上午|中午|下午|晚上)?\s*(\d{1,2})[:：](\d{2})\s*(am|pm)?/i);
  if (colonMatch) {
    return normalizeReminderHour(colonMatch[1], colonMatch[2], colonMatch[3], colonMatch[4]);
  }

  const chineseHalfMatch = rawText.match(
    /(清晨|早上|上午|中午|下午|晚上)?\s*(零|〇|一|二|兩|三|四|五|六|七|八|九|十|十一|十二|十三|十四|十五|十六|十七|十八|十九|二十|二十一|二十二|二十三|二十四)點半/,
  );
  if (chineseHalfMatch) {
    return normalizeReminderHour(chineseHalfMatch[1], parseChineseHourWord(chineseHalfMatch[2]), 30);
  }

  const halfMatch = normalizedText.match(/(清晨|早上|上午|中午|下午|晚上)?\s*(\d{1,2})點半/);
  if (halfMatch) {
    return normalizeReminderHour(halfMatch[1], halfMatch[2], 30);
  }

  const amPmHourMatch = normalizedText.match(/(清晨|早上|上午|中午|下午|晚上)?\s*(\d{1,2})\s*(am|pm)/i);
  if (amPmHourMatch) {
    return normalizeReminderHour(amPmHourMatch[1], amPmHourMatch[2], 0, amPmHourMatch[3]);
  }

  const chineseHourMatch = rawText.match(
    /(清晨|早上|上午|中午|下午|晚上)?\s*(零|〇|一|二|兩|三|四|五|六|七|八|九|十|十一|十二|十三|十四|十五|十六|十七|十八|十九|二十|二十一|二十二|二十三|二十四)點/,
  );
  if (chineseHourMatch) {
    return normalizeReminderHour(chineseHourMatch[1], parseChineseHourWord(chineseHourMatch[2]), 0);
  }

  const hourMatch = normalizedText.match(/(清晨|早上|上午|中午|下午|晚上)?\s*(\d{1,2})點/);
  if (hourMatch) {
    return normalizeReminderHour(hourMatch[1], hourMatch[2], 0);
  }

  return null;
}

function compareDateParts(left, right) {
  if (left.year !== right.year) {
    return left.year - right.year;
  }

  if (left.month !== right.month) {
    return left.month - right.month;
  }

  return left.day - right.day;
}

function tryParseReminderDateParts(rawText, now = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const base = getZonedDateTimeParts(now, timeZone);
  const baseDateParts = {
    year: base.year,
    month: base.month,
    day: base.day,
  };

  if (rawText.includes("今天")) {
    return baseDateParts;
  }

  if (rawText.includes("明天")) {
    return shiftDateParts(baseDateParts, 1);
  }

  if (rawText.includes("後天")) {
    return shiftDateParts(baseDateParts, 2);
  }

  const afterMatch = rawText.match(/(\d{1,3})\s*天後/);
  if (afterMatch) {
    return shiftDateParts(baseDateParts, Number(afterMatch[1]));
  }

  const fullDateMatch = rawText.match(/(\d{4})[\/-年](\d{1,2})[\/-月](\d{1,2})日?/);
  if (fullDateMatch) {
    return {
      year: Number(fullDateMatch[1]),
      month: Number(fullDateMatch[2]),
      day: Number(fullDateMatch[3]),
    };
  }

  const shortDateMatch = rawText.match(/(\d{1,2})[\/-月](\d{1,2})日?/);
  if (shortDateMatch) {
    const candidate = {
      year: baseDateParts.year,
      month: Number(shortDateMatch[1]),
      day: Number(shortDateMatch[2]),
    };

    if (compareDateParts(candidate, baseDateParts) < 0) {
      candidate.year += 1;
    }

    return candidate;
  }

  return null;
}

function tryParseReminderSchedule(rawText, now = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const parsedDateParts = tryParseReminderDateParts(rawText, now, timeZone);
  const parsedTime = tryParseReminderTime(rawText);

  if (!parsedDateParts && !parsedTime) {
    return null;
  }

  const nowParts = getZonedDateTimeParts(now, timeZone);
  let scheduledAt = zonedDateTimeToUtc(
    {
      year: parsedDateParts?.year ?? nowParts.year,
      month: parsedDateParts?.month ?? nowParts.month,
      day: parsedDateParts?.day ?? nowParts.day,
      hour: parsedTime?.hour ?? 9,
      minute: parsedTime?.minute ?? 0,
      second: 0,
    },
    timeZone,
  );

  if (!parsedDateParts && scheduledAt.getTime() < now.getTime() - 60_000) {
    const nextDayParts = shiftDateParts(
      {
        year: nowParts.year,
        month: nowParts.month,
        day: nowParts.day,
      },
      1,
    );
    scheduledAt = zonedDateTimeToUtc(
      {
        ...nextDayParts,
        hour: parsedTime?.hour ?? 9,
        minute: parsedTime?.minute ?? 0,
        second: 0,
      },
      timeZone,
    );
  }

  return scheduledAt.toISOString();
}

function extractReminderTitle(rawText) {
  const patterns = [
    /(今天|明天|後天)/g,
    /(\d{1,3})\s*天後/g,
    /(\d{4})[\/-年](\d{1,2})[\/-月](\d{1,2})日?/g,
    /(\d{1,2})[\/-月](\d{1,2})日?/g,
    /(清晨|早上|上午|中午|下午|晚上)?\s*\d{1,2}[:：]\d{2}\s*(am|pm)?/gi,
    /(清晨|早上|上午|中午|下午|晚上)?\s*\d{1,2}\s*(am|pm)/gi,
    /(清晨|早上|上午|中午|下午|晚上)?\s*(零|〇|一|二|兩|三|四|五|六|七|八|九|十|十一|十二|十三|十四|十五|十六|十七|十八|十九|二十|二十一|二十二|二十三|二十四)點半/g,
    /(清晨|早上|上午|中午|下午|晚上)?\s*(零|〇|一|二|兩|三|四|五|六|七|八|九|十|十一|十二|十三|十四|十五|十六|十七|十八|十九|二十|二十一|二十二|二十三|二十四)點/g,
    /(清晨|早上|上午|中午|下午|晚上)?\s*\d{1,2}點半/g,
    /(清晨|早上|上午|中午|下午|晚上)?\s*\d{1,2}點/g,
  ];

  let title = replaceChineseTimeNumerals(String(rawText || ""));
  for (const pattern of patterns) {
    title = title.replace(pattern, " ");
  }

  title = title.replace(/[，,：:]/g, " ").replace(/\s+/g, " ").trim();
  return title || String(rawText || "").trim() || "未命名提醒";
}

function formatLocalDateTime(value, timeZone = DEFAULT_TIMEZONE) {
  if (!value) {
    return "時間未設定";
  }

  return new Intl.DateTimeFormat("zh-TW", {
    timeZone,
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatSourceType(type) {
  if (type === "group") {
    return "群組";
  }

  if (type === "room") {
    return "多人聊天室";
  }

  if (type === "user") {
    return "個人對話";
  }

  return "未知來源";
}

function shortenId(value) {
  if (!value) {
    return "未記錄";
  }

  if (value.length <= 18) {
    return value;
  }

  return `${value.slice(0, 8)}...${value.slice(-6)}`;
}

function getZonedDateTimeParts(value, timeZone = DEFAULT_TIMEZONE) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  const parts = formatter.formatToParts(new Date(value));
  const getNumber = (type) => Number(parts.find((part) => part.type === type)?.value || 0);

  return {
    year: getNumber("year"),
    month: getNumber("month"),
    day: getNumber("day"),
    hour: getNumber("hour"),
    minute: getNumber("minute"),
    second: getNumber("second"),
  };
}

function shiftDateParts({ year, month, day }, offsetDays) {
  const value = new Date(Date.UTC(year, month - 1, day));
  value.setUTCDate(value.getUTCDate() + offsetDays);
  return {
    year: value.getUTCFullYear(),
    month: value.getUTCMonth() + 1,
    day: value.getUTCDate(),
  };
}

function zonedDateTimeToUtc(parts, timeZone = DEFAULT_TIMEZONE) {
  let guess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour || 0, parts.minute || 0, parts.second || 0);

  for (let index = 0; index < 3; index += 1) {
    const actualParts = getZonedDateTimeParts(new Date(guess), timeZone);
    const desiredAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour || 0, parts.minute || 0, parts.second || 0);
    const actualAsUtc = Date.UTC(
      actualParts.year,
      actualParts.month - 1,
      actualParts.day,
      actualParts.hour || 0,
      actualParts.minute || 0,
      actualParts.second || 0,
    );
    const diff = desiredAsUtc - actualAsUtc;
    if (diff === 0) {
      break;
    }
    guess += diff;
  }

  return new Date(guess);
}

function getDaysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function getReminderBaseLocalParts(reminder, timeZone = DEFAULT_TIMEZONE) {
  if (!reminder.scheduledFor) {
    return null;
  }

  const scheduledAt = new Date(reminder.scheduledFor);
  if (Number.isNaN(scheduledAt.getTime())) {
    return null;
  }

  return getZonedDateTimeParts(scheduledAt, timeZone);
}

function getReminderRecurrenceLabel(reminder, timeZone = DEFAULT_TIMEZONE) {
  if (reminder.recurrence?.type !== "monthly") {
    return REMINDER_RECURRENCE_LABELS.none;
  }

  const baseParts = getReminderBaseLocalParts(reminder, timeZone);
  const monthPrefix =
    reminder.recurrence?.monthParity === "odd"
      ? REMINDER_RECURRENCE_MONTH_PARITY_LABELS.odd
      : reminder.recurrence?.monthParity === "even"
        ? REMINDER_RECURRENCE_MONTH_PARITY_LABELS.even
        : "每月";
  return baseParts ? `${monthPrefix} ${baseParts.day} 號` : REMINDER_RECURRENCE_LABELS.monthly;
}

function doesMonthMatchParity(month, monthParity = "all") {
  if (monthParity === "odd") {
    return month % 2 === 1;
  }

  if (monthParity === "even") {
    return month % 2 === 0;
  }

  return true;
}

function buildReminderOccurrence(reminder, timeZone, occurrenceParts) {
  const scheduledAt = zonedDateTimeToUtc(occurrenceParts, timeZone);
  const previousDate = shiftDateParts(occurrenceParts, -1);
  const occurrenceKey = `${occurrenceParts.year}-${String(occurrenceParts.month).padStart(2, "0")}-${String(occurrenceParts.day).padStart(2, "0")}`;

  return {
    key: occurrenceKey,
    scheduledAt,
    scheduledFor: scheduledAt.toISOString(),
    stages: [
      {
        key: "dayBefore20",
        label: REMINDER_DISPATCH_STAGE_LABELS.dayBefore20,
        sentAtKey: "dayBefore20SentAt",
        triggerAt: zonedDateTimeToUtc(
          {
            ...previousDate,
            hour: 20,
            minute: 0,
            second: 0,
          },
          timeZone,
        ),
      },
      {
        key: "dayOf7",
        label: REMINDER_DISPATCH_STAGE_LABELS.dayOf7,
        sentAtKey: "dayOf7SentAt",
        triggerAt: zonedDateTimeToUtc(
          {
            year: occurrenceParts.year,
            month: occurrenceParts.month,
            day: occurrenceParts.day,
            hour: 7,
            minute: 0,
            second: 0,
          },
          timeZone,
        ),
      },
    ].filter((stage) => stage.triggerAt.getTime() < scheduledAt.getTime()),
  };
}

function getReminderOccurrences(reminder, timeZone = DEFAULT_TIMEZONE, startAt = null, endAt = null, limit = 24) {
  if (!reminder.scheduledFor) {
    return [];
  }

  const scheduledAt = new Date(reminder.scheduledFor);
  if (Number.isNaN(scheduledAt.getTime())) {
    return [];
  }

  const baseParts = getReminderBaseLocalParts(reminder, timeZone);
  if (!baseParts) {
    return [];
  }

  const occurrences = [];
  if (reminder.recurrence?.type === "monthly") {
    const monthParity = reminder.recurrence?.monthParity || "all";
    const rangeStart = startAt instanceof Date ? startAt : scheduledAt;
    const rangeEnd = endAt instanceof Date ? endAt : new Date(rangeStart.getTime() + 370 * 24 * 60 * 60 * 1000);
    const monthCursor = {
      year: rangeStart.getUTCFullYear(),
      month: rangeStart.getUTCMonth() + 1,
    };
    const monthEnd = {
      year: rangeEnd.getUTCFullYear(),
      month: rangeEnd.getUTCMonth() + 1,
    };

    while (
      occurrences.length < limit &&
      (monthCursor.year < monthEnd.year || (monthCursor.year === monthEnd.year && monthCursor.month <= monthEnd.month))
    ) {
      if (!doesMonthMatchParity(monthCursor.month, monthParity)) {
        monthCursor.month += 1;
        if (monthCursor.month > 12) {
          monthCursor.year += 1;
          monthCursor.month = 1;
        }
        continue;
      }

      const day = Math.min(baseParts.day, getDaysInMonth(monthCursor.year, monthCursor.month));
      const occurrence = buildReminderOccurrence(reminder, timeZone, {
        year: monthCursor.year,
        month: monthCursor.month,
        day,
        hour: baseParts.hour,
        minute: baseParts.minute,
        second: baseParts.second,
      });

      if (
        occurrence.scheduledAt.getTime() >= scheduledAt.getTime() &&
        (!startAt || occurrence.scheduledAt.getTime() >= startAt.getTime()) &&
        (!endAt || occurrence.scheduledAt.getTime() <= endAt.getTime())
      ) {
        occurrences.push(occurrence);
      }

      monthCursor.month += 1;
      if (monthCursor.month > 12) {
        monthCursor.year += 1;
        monthCursor.month = 1;
      }
    }

    return occurrences;
  }

  const singleOccurrence = buildReminderOccurrence(reminder, timeZone, baseParts);
  if (startAt && singleOccurrence.scheduledAt.getTime() < startAt.getTime()) {
    return [];
  }

  if (endAt && singleOccurrence.scheduledAt.getTime() > endAt.getTime()) {
    return [];
  }

  return [singleOccurrence];
}

function getReminderDispatchRecord(reminder, occurrence) {
  if (reminder.recurrence?.type === "monthly") {
    return reminder.dispatchState?.occurrences?.[occurrence.key] || {};
  }

  return reminder.dispatchState || {};
}

function markReminderOccurrenceStageSent(reminder, occurrence, sentAtIso, stage) {
  if (reminder.recurrence?.type === "monthly") {
    reminder.dispatchState = {
      ...(reminder.dispatchState || {}),
      occurrences: {
        ...(reminder.dispatchState?.occurrences || {}),
        [occurrence.key]: {
          ...(reminder.dispatchState?.occurrences?.[occurrence.key] || {}),
          [stage.sentAtKey]: sentAtIso,
        },
      },
    };
    return;
  }

  reminder.dispatchState = {
    ...(reminder.dispatchState || {}),
    [stage.sentAtKey]: sentAtIso,
  };
}

function getReminderActivationAt(reminder) {
  return new Date(reminder.dispatchState?.activatedAt || reminder.createdAt || reminder.updatedAt || reminder.scheduledFor);
}

function getReminderNextOccurrence(reminder, timeZone = DEFAULT_TIMEZONE, referenceDate = new Date()) {
  const lookAheadEnd = new Date(referenceDate.getTime() + 370 * 24 * 60 * 60 * 1000);
  const occurrences = getReminderOccurrences(reminder, timeZone, new Date(referenceDate.getTime() - 24 * 60 * 60 * 1000), lookAheadEnd, 24);
  const referenceParts = getZonedDateTimeParts(referenceDate, timeZone);
  const sameDayOccurrence = occurrences.find((occurrence) => {
    const occurrenceParts = getZonedDateTimeParts(occurrence.scheduledAt, timeZone);
    return (
      occurrenceParts.year === referenceParts.year &&
      occurrenceParts.month === referenceParts.month &&
      occurrenceParts.day === referenceParts.day
    );
  });

  return sameDayOccurrence || occurrences.find((occurrence) => occurrence.scheduledAt.getTime() >= referenceDate.getTime()) || occurrences[0] || null;
}

function getReminderDisplayScheduledFor(reminder, timeZone = DEFAULT_TIMEZONE, referenceDate = new Date()) {
  return getReminderNextOccurrence(reminder, timeZone, referenceDate)?.scheduledFor || reminder.scheduledFor || null;
}

function getDueDispatchStage(reminder, state, now = new Date()) {
  if (reminder.status !== "pending" || !reminder.scheduledFor) {
    return null;
  }

  const timeZone = state.settings?.timezone || DEFAULT_TIMEZONE;
  const activationAt = getReminderActivationAt(reminder);
  const occurrenceWindowStart = new Date(now.getTime() - 45 * 24 * 60 * 60 * 1000);
  const occurrenceWindowEnd = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const dueCandidates = getReminderOccurrences(reminder, timeZone, occurrenceWindowStart, occurrenceWindowEnd, 24)
    .flatMap((occurrence) =>
      occurrence.stages.map((stage) => ({
        occurrence,
        stage,
        dispatchRecord: getReminderDispatchRecord(reminder, occurrence),
      })),
    )
    .filter((item) => {
      const alreadySent = item.dispatchRecord?.[item.stage.sentAtKey];
      if (alreadySent) {
        return false;
      }

      if (activationAt.getTime() > item.stage.triggerAt.getTime()) {
        return false;
      }

      return item.stage.triggerAt.getTime() <= now.getTime();
    })
    .sort((left, right) => left.stage.triggerAt.getTime() - right.stage.triggerAt.getTime());

  return dueCandidates.at(-1) || null;
}

function parseLineCommand(text) {
  const normalizedText = String(text || "").trim();
  if (!normalizedText.includes(LINE_WAKE_WORD)) {
    return null;
  }

  const body = normalizedText.replaceAll(LINE_WAKE_WORD, " ").replace(/[，,：:]/g, " ").replace(/\s+/g, " ").trim();
  if (!body) {
    return { type: "help", originalText: normalizedText, body };
  }

  if (body.startsWith("提醒我")) {
    const reminderText = body.slice("提醒我".length).trim();
    return reminderText
      ? { type: "reminder_create", originalText: normalizedText, body, rawText: reminderText }
      : { type: "help", originalText: normalizedText, body };
  }

  const upcomingMatch = body.match(/^接下來\s*(\d{1,3})\s*天有什麼(?:提醒|事)[？?]?$/);
  if (upcomingMatch) {
    return {
      type: "upcoming_query",
      originalText: normalizedText,
      body,
      days: Math.max(1, Math.min(Number(upcomingMatch[1]), 90)),
    };
  }

  if (/^(列出|幫我列出)所有提醒[！!]?$/.test(body)) {
    return { type: "list_all", originalText: normalizedText, body };
  }

  return { type: "unknown", originalText: normalizedText, body };
}

function buildHelpReplyText() {
  return [
    "只要訊息裡有「小財」，我就會處理。",
    "可以這樣跟我說：",
    "1. 小財，提醒我明天下午 3 點收租",
    "2. 接下來 7 天有什麼提醒，小財",
    "3. 小財，列出所有提醒",
  ].join("\n");
}
function createReminderFromCommand(command, source, state) {
  const identity = getSourceIdentity(source);
  const scheduledFor = tryParseReminderSchedule(command.rawText, new Date(), state.settings?.timezone || DEFAULT_TIMEZONE);
  const target = identity || pickDefaultTarget(state);

  return normalizeReminder({
    title: extractReminderTitle(command.rawText),
    notes: "",
    category: inferCategory(command.rawText),
    scheduledFor,
    status: scheduledFor ? "pending" : "draft",
    source: "line",
    targetId: target?.id || null,
    targetType: target?.type || null,
    rawText: command.rawText,
    parseStatus: scheduledFor ? "parsed" : "pending_parse",
  });
}

function buildReminderReplyText(reminder, state) {
  const target = resolveReminderTarget(state, reminder);
  const targetText = target ? `通知對象：${formatSourceType(target.type)}` : "通知對象：尚未指定";
  const recurrenceText =
    reminder.recurrence?.type === "monthly" ? `提醒方式：${getReminderRecurrenceLabel(reminder, state.settings.timezone)}` : "提醒方式：單次";

  if (reminder.scheduledFor) {
    return [
      `已記下提醒：${reminder.title}`,
      `提醒時間：${formatLocalDateTime(reminder.scheduledFor, state.settings.timezone)}`,
      recurrenceText,
      targetText,
      "系統會在前一天晚上 8 點先提醒一次，當天早上 7 點再提醒一次。",
    ].join("\n");
  }

  return [
    `已先存成草稿：${reminder.rawText || reminder.title}`,
    "我還沒完全看懂提醒時間，妳可以到管理網頁手動補上。",
    targetText,
  ].join("\n");
}

function getUpcomingReminderOccurrences(state, startAt, endAt, limitPerReminder = 18) {
  const timeZone = state.settings?.timezone || DEFAULT_TIMEZONE;
  return state.reminders
    .filter((item) => item.scheduledFor && ["pending", "draft"].includes(item.status))
    .flatMap((item) =>
      getReminderOccurrences(item, timeZone, startAt, endAt, limitPerReminder).map((occurrence) => ({
        reminder: item,
        occurrence,
      })),
    )
    .sort((left, right) => left.occurrence.scheduledFor.localeCompare(right.occurrence.scheduledFor));
}

function buildUpcomingRemindersReplyText(days, state) {
  const now = new Date();
  const end = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const occurrences = getUpcomingReminderOccurrences(state, now, end);

  if (!occurrences.length) {
    return `接下來 ${days} 天沒有待提醒事項。`;
  }

  const visible = occurrences.slice(0, 8).map(({ reminder, occurrence }, index) => {
    const category = REMINDER_CATEGORY_LABELS[reminder.category] || REMINDER_CATEGORY_LABELS.other;
    const recurrence = reminder.recurrence?.type === "monthly" ? `｜${getReminderRecurrenceLabel(reminder, state.settings.timezone)}` : "";
    return `${index + 1}. ${formatLocalDateTime(occurrence.scheduledFor, state.settings.timezone)} ${category}｜${reminder.title}${recurrence}`;
  });

  const moreCount = occurrences.length - visible.length;
  return [
    `接下來 ${days} 天共有 ${occurrences.length} 筆提醒：`,
    ...visible,
    moreCount > 0 ? `另外還有 ${moreCount} 筆，請到管理網頁查看完整清單。` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

function buildAllRemindersReplyText(state) {
  const reminders = sortReminders(state.reminders, state.settings?.timezone || DEFAULT_TIMEZONE).filter((item) => item.status !== "cancelled");
  if (!reminders.length) {
    return "目前還沒有提醒。";
  }

  const visible = reminders.slice(0, 8).map((item, index) => {
    const displayScheduledFor = getReminderDisplayScheduledFor(item, state.settings.timezone);
    const when = displayScheduledFor ? formatLocalDateTime(displayScheduledFor, state.settings.timezone) : "待補時間";
    const status = REMINDER_STATUS_LABELS[item.status] || item.status;
    const recurrence = item.recurrence?.type === "monthly" ? `｜${getReminderRecurrenceLabel(item, state.settings.timezone)}` : "";
    return `${index + 1}. ${when}｜${item.title}｜${status}${recurrence}`;
  });

  const moreCount = reminders.length - visible.length;
  return [
    `目前共有 ${reminders.length} 筆提醒：`,
    ...visible,
    moreCount > 0 ? `另外還有 ${moreCount} 筆，請到管理網頁查看完整清單。` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

function verifyLineSignature(rawBody, signature) {
  if (!hasLineConfig() || !signature) {
    return false;
  }

  const expectedSignature = crypto
    .createHmac("sha256", process.env.LINE_CHANNEL_SECRET)
    .update(rawBody)
    .digest("base64");

  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature));
  } catch {
    return false;
  }
}

function normalizeLineMessages(messages) {
  return messages.slice(0, 5).map((message) => {
    if (message.type === "text") {
      return {
        type: "text",
        text: String(message.text || "").slice(0, 5000),
      };
    }

    return message;
  });
}

async function callLineApi(pathname, payload) {
  if (!hasLineConfig()) {
    throw new Error("缺少 LINE Bot 設定。請先補上 LINE_CHANNEL_SECRET 與 LINE_CHANNEL_ACCESS_TOKEN。");
  }

  const response = await fetch(`${LINE_API_BASE_URL}${pathname}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const raw = await response.text();
  let parsed = {};

  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = { raw };
    }
  }

  if (!response.ok) {
    const message = parsed.message || parsed.details?.[0]?.message || `LINE API 呼叫失敗 (${response.status})`;
    logRuntimeEvent("line_api_error", {
      pathname,
      status: response.status,
      message,
      details: parsed.details || null,
    });
    throw new Error(message);
  }

  return parsed;
}

async function sendLineReply(replyToken, messages) {
  return callLineApi("/message/reply", {
    replyToken,
    messages: normalizeLineMessages(messages),
  });
}

async function sendLinePush(to, messages) {
  return callLineApi("/message/push", {
    to,
    messages: normalizeLineMessages(messages),
  });
}
function buildReminderDispatchText(reminder, state, occurrence, stage) {
  const category = REMINDER_CATEGORY_LABELS[reminder.category] || REMINDER_CATEGORY_LABELS.other;
  const stageTitle = stage?.key === "dayBefore20" ? "明日提醒" : stage?.key === "dayOf7" ? "今日提醒" : "提醒通知";
  return [
    stageTitle,
    stage?.label ? `推送節點：${stage.label}` : null,
    `事項：${reminder.title}`,
    `類型：${category}`,
    occurrence?.scheduledFor ? `正式時間：${formatLocalDateTime(occurrence.scheduledFor, state.settings.timezone)}` : null,
    reminder.recurrence?.type === "monthly" ? `提醒方式：${getReminderRecurrenceLabel(reminder, state.settings.timezone)}` : null,
    reminder.notes ? `備註：${reminder.notes}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

async function dispatchDueReminders(state) {
  const now = new Date();
  const dueDispatches = sortReminders(state.reminders, state.settings?.timezone || DEFAULT_TIMEZONE, now)
    .map((item) => ({
      reminder: item,
      dueDispatch: getDueDispatchStage(item, state, now),
    }))
    .filter((item) => item.dueDispatch);

  let sentCount = 0;
  let failedCount = 0;

  for (const dispatchItem of dueDispatches) {
    const { reminder, dueDispatch } = dispatchItem;
    const { occurrence, stage } = dueDispatch;
    const target = resolveReminderTarget(state, reminder);

    if (!target) {
      failedCount += 1;
      appendDispatchLog(state, {
        reminderId: reminder.id,
        reminderTitle: reminder.title,
        status: "failed",
        detail: `${stage.label}：${formatLocalDateTime(occurrence.scheduledFor, state.settings.timezone)} 缺少通知對象，尚未派送。`,
      });
      continue;
    }

    try {
      await sendLinePush(target.id, [{ type: "text", text: buildReminderDispatchText(reminder, state, occurrence, stage) }]);
      markReminderOccurrenceStageSent(reminder, occurrence, now.toISOString(), stage);
      reminder.sentAt = now.toISOString();
      reminder.updatedAt = now.toISOString();
      sentCount += 1;
      appendDispatchLog(state, {
        reminderId: reminder.id,
        reminderTitle: reminder.title,
        targetId: target.id,
        targetType: target.type,
        status: "sent",
        detail: `${stage.label}：${formatLocalDateTime(occurrence.scheduledFor, state.settings.timezone)} 已成功推播提醒。`,
      });
    } catch (error) {
      failedCount += 1;
      appendDispatchLog(state, {
        reminderId: reminder.id,
        reminderTitle: reminder.title,
        targetId: target.id,
        targetType: target.type,
        status: "failed",
        detail: `${stage.label}：${formatLocalDateTime(occurrence.scheduledFor, state.settings.timezone)} ${error.message}`,
      });
    }
  }

  return {
    ok: true,
    dueCount: dueDispatches.length,
    sentCount,
    failedCount,
  };
}

async function handleLineJoinEvent(event, state) {
  upsertLineConversation(state, event.source);

  if (!event.replyToken) {
    return;
  }

  try {
    await sendLineReply(event.replyToken, [
      {
        type: "text",
        text: [
          "我已經加入這個對話。",
          "只要訊息裡有「小財」，我就會處理。",
          "可以直接跟我說：",
          "1. 小財，提醒我明天下午 3 點收租",
          "2. 接下來 7 天有什麼提醒，小財",
          "3. 小財，列出所有提醒",
        ].join("\n"),
      },
    ]);
  } catch (error) {
    logRuntimeEvent("line_join_reply_failed", {
      sourceType: event.source?.type || "unknown",
      sourceId: getSourceIdentity(event.source)?.id || null,
      message: error.message,
    });
  }
}

async function handleLineTextEvent(event, state) {
  const incomingText = event.message?.text || "";
  const conversation = upsertLineConversation(state, event.source, incomingText);
  const parsedCommand = parseLineCommand(incomingText);

  if (!parsedCommand) {
    return;
  }

  let replyText = buildHelpReplyText();
  let resultSummary = "已回傳說明";

  if (parsedCommand.type === "upcoming_query") {
    replyText = buildUpcomingRemindersReplyText(parsedCommand.days, state);
    resultSummary = `已查詢接下來 ${parsedCommand.days} 天提醒`;
  } else if (parsedCommand.type === "list_all") {
    replyText = buildAllRemindersReplyText(state);
    resultSummary = "已列出所有提醒";
  } else if (parsedCommand.type === "reminder_create") {
    const reminder = createReminderFromCommand(parsedCommand, event.source, state);
    upsertReminder(state, reminder);
    replyText = buildReminderReplyText(reminder, state);
    resultSummary = reminder.scheduledFor ? `已建立提醒 ${reminder.scheduledFor}` : "已建立提醒草稿";
  } else if (parsedCommand.type === "unknown") {
    replyText = [
      "我有收到妳的訊息，只要有「小財」我就會進來幫忙。",
      "目前支援這三種格式：",
      "1. 小財，提醒我____",
      "2. 接下來___天有什麼提醒，小財",
      "3. 小財，列出所有提醒",
    ].join("\n");
    resultSummary = "已回覆未支援指令";
  }

  appendCommandLog(state, {
    createdAt: new Date().toISOString(),
    sourceType: conversation?.type || event.source?.type || "unknown",
    conversationId: conversation?.id || getSourceIdentity(event.source)?.id || null,
    text: incomingText,
    intent: parsedCommand.type,
    resultSummary,
  });

  if (!event.replyToken) {
    return;
  }

  try {
    await sendLineReply(event.replyToken, [{ type: "text", text: replyText }]);
  } catch (error) {
    appendCommandLog(state, {
      createdAt: new Date().toISOString(),
      sourceType: conversation?.type || event.source?.type || "unknown",
      conversationId: conversation?.id || getSourceIdentity(event.source)?.id || null,
      text: incomingText,
      intent: "reply_failed",
      resultSummary: error.message,
    });
    logRuntimeEvent("line_reply_failed", {
      sourceType: conversation?.type || event.source?.type || "unknown",
      conversationId: conversation?.id || getSourceIdentity(event.source)?.id || null,
      intent: parsedCommand.type,
      message: error.message,
    });
  }
}

async function handleLineWebhookEvents(events) {
  const state = await readAppState();

  logRuntimeEvent("line_webhook_events_received", {
    count: events.length,
    eventTypes: events.map((event) => event.type),
  });

  for (const event of events) {
    if (event.type === "join") {
      await handleLineJoinEvent(event, state);
      continue;
    }

    if (event.type === "message" && event.message?.type === "text") {
      await handleLineTextEvent(event, state);
      continue;
    }

    if (event.source) {
      upsertLineConversation(state, event.source);
    }
  }

  await writeAppState(state);
}
function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];

    request.on("data", (chunk) => {
      chunks.push(chunk);
    });

    request.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });

    request.on("error", reject);
  });
}

async function readJsonBody(request) {
  const rawBody = await readRequestBody(request);
  if (!rawBody) {
    return {};
  }

  try {
    return JSON.parse(rawBody);
  } catch {
    const error = new Error("JSON 內容格式錯誤。");
    error.statusCode = 400;
    throw error;
  }
}

function sendJson(response, statusCode, payload, extraHeaders = {}) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  response.end(JSON.stringify(payload));
}

function sendNoContent(response, extraHeaders = {}) {
  response.writeHead(204, extraHeaders);
  response.end();
}

async function sendFile(response, filePath) {
  const content = await fs.readFile(filePath);
  response.writeHead(200, {
    "Content-Type": MIME_TYPES[path.extname(filePath)] || "application/octet-stream",
    "Cache-Control": path.extname(filePath) ? "public, max-age=60" : "no-store",
  });
  response.end(content);
}

function buildDashboardPayload(state) {
  const timeZone = state.settings?.timezone || DEFAULT_TIMEZONE;
  const now = new Date();
  const reminders = sortReminders(state.reminders, timeZone, now);
  const lineConversations = [...state.lineConversations].sort((left, right) =>
    (right.lastSeenAt || "").localeCompare(left.lastSeenAt || ""),
  );
  const localNow = getZonedDateTimeParts(now, timeZone);
  const dayStart = zonedDateTimeToUtc(
    {
      year: localNow.year,
      month: localNow.month,
      day: localNow.day,
      hour: 0,
      minute: 0,
      second: 0,
    },
    timeZone,
  );
  const dayEnd = zonedDateTimeToUtc(
    {
      year: localNow.year,
      month: localNow.month,
      day: localNow.day,
      hour: 23,
      minute: 59,
      second: 59,
    },
    timeZone,
  );
  const todayOccurrences = getUpcomingReminderOccurrences(state, dayStart, dayEnd);

  const stats = {
    totalReminders: reminders.length,
    pendingCount: reminders.filter((item) => item.status === "pending").length,
    draftCount: reminders.filter((item) => item.status === "draft").length,
    doneCount: reminders.filter((item) => item.status === "done").length,
    overdueCount: reminders.filter(
      (item) =>
        item.status === "pending" &&
        item.recurrence?.type !== "monthly" &&
        item.scheduledFor &&
        new Date(item.scheduledFor).getTime() < now.getTime(),
    ).length,
    todayCount: todayOccurrences.length,
    conversationCount: lineConversations.length,
    groupCount: lineConversations.filter((item) => item.type === "group").length,
  };

  return {
    lineConfigured: hasLineConfig(),
    webhookUrl: getLineWebhookUrl() || null,
    settings: state.settings,
    defaultTarget: pickDefaultTarget(state),
    stats,
    reminders: reminders.slice(0, 200).map((item) => buildReminderResponse(item, state)),
    lineConversations: lineConversations.slice(0, 20),
    commandLogs: [...state.commandLogs]
      .sort((left, right) => (right.createdAt || "").localeCompare(left.createdAt || ""))
      .slice(0, 20),
    dispatchLogs: [...state.dispatchLogs]
      .sort((left, right) => (right.createdAt || "").localeCompare(left.createdAt || ""))
      .slice(0, 20),
    dictionaries: {
      categories: REMINDER_CATEGORY_LABELS,
      statuses: REMINDER_STATUS_LABELS,
      recurrences: REMINDER_RECURRENCE_LABELS,
      recurrenceMonthParity: REMINDER_RECURRENCE_MONTH_PARITY_LABELS,
    },
  };
}

function assertDispatchSecret(request) {
  if (!DISPATCH_SECRET) {
    return true;
  }

  const headerSecret = String(request.headers["x-dispatch-secret"] || "").trim();
  const authHeader = String(request.headers.authorization || "").trim();
  const bearerSecret = authHeader.startsWith("Bearer ") ? authHeader.slice("Bearer ".length).trim() : "";
  return (headerSecret && headerSecret === DISPATCH_SECRET) || (bearerSecret && bearerSecret === DISPATCH_SECRET);
}

function parseReminderMutation(input, existingReminder = null) {
  const body = input && typeof input === "object" ? input : {};
  const title = String(body.title || existingReminder?.title || "").trim();
  const notes = String(body.notes || existingReminder?.notes || "").trim();
  const scheduledFor = normalizeIsoDateTime(body.scheduledFor ?? existingReminder?.scheduledFor ?? null);
  const targetValue = body.target && typeof body.target === "object" ? body.target : null;
  const targetId = targetValue?.id ?? body.targetId ?? existingReminder?.targetId ?? null;
  const targetType = targetValue?.type ?? body.targetType ?? existingReminder?.targetType ?? null;
  const category = normalizeReminderCategory(body.category, inferCategory(title || existingReminder?.rawText || ""));
  const source = body.source || existingReminder?.source || "web";
  const rawText = body.rawText || existingReminder?.rawText || "";
  const recurrence = normalizeReminderRecurrence(body.recurrence ?? existingReminder?.recurrence ?? null);
  const requestedStatus = body.status ?? existingReminder?.status ?? (scheduledFor ? "pending" : "draft");
  const status = normalizeReminderStatus(requestedStatus, scheduledFor ? "pending" : "draft");
  const recurrenceChanged =
    Boolean(existingReminder) &&
    (recurrence.type !== (existingReminder?.recurrence?.type || "none") ||
      recurrence.monthParity !== (existingReminder?.recurrence?.monthParity || "all"));
  const scheduleChanged = Boolean(existingReminder) && (scheduledFor !== existingReminder?.scheduledFor || recurrenceChanged);
  const shouldResetDispatchState =
    scheduleChanged ||
    ["draft", "cancelled"].includes(status) ||
    (status === "pending" && existingReminder && existingReminder.status !== "pending");
  const nextDispatchState = shouldResetDispatchState
    ? {
        activatedAt: new Date().toISOString(),
      }
    : body.dispatchState || existingReminder?.dispatchState || {};

  if (!title) {
    const error = new Error("提醒標題不能是空的。");
    error.statusCode = 400;
    throw error;
  }

  return normalizeReminder({
    id: existingReminder?.id,
    title,
    notes,
    scheduledFor,
    category,
    status,
    source,
    targetId,
    targetType,
    rawText,
    recurrence,
    parseStatus: scheduledFor ? "parsed" : "pending_parse",
    createdAt: existingReminder?.createdAt,
    completedAt: status === "done" ? body.completedAt || existingReminder?.completedAt || new Date().toISOString() : null,
    sentAt: status === "sent" ? body.sentAt || existingReminder?.sentAt || new Date().toISOString() : shouldResetDispatchState ? null : existingReminder?.sentAt,
    dispatchState: nextDispatchState,
    updatedAt: new Date().toISOString(),
  });
}

function buildReminderResponse(reminder, state) {
  const target = resolveReminderTarget(state, reminder);
  const displayScheduledFor = getReminderDisplayScheduledFor(reminder, state.settings?.timezone || DEFAULT_TIMEZONE);
  return {
    ...reminder,
    displayScheduledFor,
    recurrenceLabel: getReminderRecurrenceLabel(reminder, state.settings?.timezone || DEFAULT_TIMEZONE),
    categoryLabel: REMINDER_CATEGORY_LABELS[reminder.category] || REMINDER_CATEGORY_LABELS.other,
    statusLabel: REMINDER_STATUS_LABELS[reminder.status] || reminder.status,
    targetLabel: target ? `${formatSourceType(target.type)} ${shortenId(target.id)}` : "未指定",
  };
}
async function serveRoute(request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host || `localhost:${PORT}`}`);
  const pathname = requestUrl.pathname;
  const pathParts = pathname.split("/").filter(Boolean);
  const authenticated = isAuthenticatedRequest(request);

  if (request.method === "GET" && pathname === "/api/health") {
    const state = await readAppState();
    sendJson(response, 200, {
      ok: true,
      service: "line-reminder-console",
      port: PORT,
      lineConfigured: hasLineConfig(),
      reminderCount: state.reminders.length,
      webhookUrl: getLineWebhookUrl() || null,
      storage: appStateStore.describe(),
    });
    return;
  }

  if (request.method === "GET" && pathname === "/api/auth/session") {
    sendJson(response, 200, {
      authenticated,
      configured: hasFrontendPassword(),
      appPath: "/app",
    });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/login") {
    const body = await readJsonBody(request);
    const password = String(body.password || "").trim();

    if (!hasFrontendPassword()) {
      sendJson(response, 503, {
        error: "frontend_password_missing",
        message: "目前尚未設定後台密碼，請先補上 FRONTEND_PASSWORD_SECRET。",
      });
      return;
    }

    if (password !== FRONTEND_PASSWORD_SECRET) {
      sendJson(response, 401, {
        error: "invalid_password",
        message: "密碼不正確，請再試一次。",
      });
      return;
    }

    sendJson(
      response,
      200,
      {
        ok: true,
        redirectTo: "/app",
      },
      {
        "Set-Cookie": buildAuthCookieHeader(request),
      },
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/logout") {
    sendNoContent(response, {
      "Set-Cookie": buildExpiredAuthCookieHeader(request),
      "Cache-Control": "no-store",
    });
    return;
  }

  if (isProtectedApiPath(pathname) && !assertAdminAccess(request, response, pathname)) {
    return;
  }

  if (request.method === "GET" && pathname === "/api/dashboard") {
    const state = await readAppState();
    sendJson(response, 200, buildDashboardPayload(state));
    return;
  }

  if (request.method === "GET" && pathname === "/api/line/overview") {
    const state = await readAppState();
    const dashboard = buildDashboardPayload(state);
    sendJson(response, 200, {
      configured: dashboard.lineConfigured,
      webhookUrl: dashboard.webhookUrl,
      defaultTarget: dashboard.defaultTarget,
      stats: {
        conversationCount: dashboard.stats.conversationCount,
        groupCount: dashboard.stats.groupCount,
        commandCount: dashboard.commandLogs.length,
      },
      conversations: dashboard.lineConversations,
      commandLogs: dashboard.commandLogs,
    });
    return;
  }

  if (request.method === "GET" && pathname === "/api/reminders") {
    const state = await readAppState();
    const reminders = sortReminders(state.reminders).map((item) => buildReminderResponse(item, state));
    sendJson(response, 200, {
      reminders,
    });
    return;
  }

  if (request.method === "POST" && pathname === "/api/reminders") {
    const state = await readAppState();
    const body = await readJsonBody(request);
    const reminder = parseReminderMutation(body);
    upsertReminder(state, reminder);
    await writeAppState(state);
    sendJson(response, 201, {
      ok: true,
      reminder: buildReminderResponse(reminder, state),
    });
    return;
  }

  if (pathParts[0] === "api" && pathParts[1] === "reminders" && pathParts[2] && !pathParts[3]) {
    const reminderId = pathParts[2];
    const state = await readAppState();
    const existingReminder = state.reminders.find((item) => item.id === reminderId);

    if (!existingReminder) {
      sendJson(response, 404, {
        error: "reminder_not_found",
        message: "找不到這筆提醒。",
      });
      return;
    }

    if (request.method === "PATCH") {
      const body = await readJsonBody(request);
      const reminder = parseReminderMutation(body, existingReminder);
      upsertReminder(state, reminder);
      await writeAppState(state);
      sendJson(response, 200, {
        ok: true,
        reminder: buildReminderResponse(reminder, state),
      });
      return;
    }

    if (request.method === "DELETE") {
      deleteReminder(state, reminderId);
      await writeAppState(state);
      sendNoContent(response);
      return;
    }
  }

  if (request.method === "PATCH" && pathname === "/api/settings") {
    const state = await readAppState();
    const body = await readJsonBody(request);
    const target = body.defaultTarget && typeof body.defaultTarget === "object" ? body.defaultTarget : {};

    state.settings = {
      ...state.settings,
      timezone: String(body.timezone || state.settings.timezone || DEFAULT_TIMEZONE),
      defaultTargetId: target.id || body.defaultTargetId || null,
      defaultTargetType: ["group", "room", "user"].includes(target.type || body.defaultTargetType)
        ? target.type || body.defaultTargetType
        : null,
    };

    await writeAppState(state);
    sendJson(response, 200, {
      ok: true,
      settings: state.settings,
      defaultTarget: pickDefaultTarget(state),
    });
    return;
  }

  if (request.method === "POST" && pathname === "/api/dispatch/run") {
    if (!authenticated && !assertDispatchSecret(request)) {
      sendJson(response, 401, {
        error: "dispatch_secret_invalid",
        message: "缺少或錯誤的 dispatch secret。",
      });
      return;
    }

    const state = await readAppState();
    const result = await dispatchDueReminders(state);
    await writeAppState(state);
    sendJson(response, 200, result);
    return;
  }

  if (request.method === "POST" && pathname === "/api/line/push-test") {
    const state = await readAppState();
    const target = pickDefaultTarget(state);

    if (!target) {
      sendJson(response, 400, {
        error: "line_target_missing",
        message: "目前還沒有可用的 LINE 對話來源。請先把 bot 加進群組並傳一則訊息。",
      });
      return;
    }

    await sendLinePush(target.id, [
      {
        type: "text",
        text: "測試提醒：LINE 推播路徑已經通了，下一步就能接正式排程。",
      },
    ]);

    sendJson(response, 200, {
      ok: true,
      target,
      message: "測試提醒已送出。",
    });
    return;
  }

  if (request.method === "POST" && pathname === "/webhooks/line") {
    const rawBody = await readRequestBody(request);
    const signature = request.headers["x-line-signature"];

    logRuntimeEvent("line_webhook_received", {
      signaturePresent: Boolean(signature),
      contentLength: rawBody.length,
      userAgent: request.headers["user-agent"] || null,
    });

    if (!verifyLineSignature(rawBody, signature)) {
      logRuntimeEvent("line_webhook_signature_invalid", {
        signaturePresent: Boolean(signature),
        contentLength: rawBody.length,
      });
      sendJson(response, 401, {
        error: "invalid_line_signature",
        message: "LINE webhook signature 驗證失敗。",
      });
      return;
    }

    const payload = rawBody ? JSON.parse(rawBody) : {};
    const events = Array.isArray(payload.events) ? payload.events : [];
    await handleLineWebhookEvents(events);
    sendJson(response, 200, {
      ok: true,
      receivedEvents: events.length,
    });
    return;
  }

  if (request.method === "GET" && pathname === "/") {
    if (authenticated) {
      redirect(response, "/app");
      return;
    }

    await sendFile(response, path.join(PUBLIC_DIR, "login.html"));
    return;
  }

  if (request.method === "GET" && (pathname === "/app" || pathname === "/index.html")) {
    if (!assertAdminAccess(request, response, pathname)) {
      return;
    }

    await sendFile(response, path.join(PUBLIC_DIR, "index.html"));
    return;
  }

  if (request.method === "GET" && [".css", ".js", ".png", ".svg", ".ico", ".json"].includes(path.extname(pathname))) {
    const safePath = path.normalize(path.join(PUBLIC_DIR, pathname));
    if (!safePath.startsWith(PUBLIC_DIR)) {
      sendJson(response, 403, { error: "forbidden", message: "禁止存取。" });
      return;
    }

    await sendFile(response, safePath);
    return;
  }

  if (pathname.startsWith("/api/") || pathname.startsWith("/webhooks/")) {
    sendJson(response, 404, {
      error: "not_found",
      message: "找不到這個 API 路徑。",
    });
    return;
  }

  if (authenticated) {
    redirect(response, "/app");
    return;
  }

  redirect(response, "/");
}

const server = createServer((request, response) => {
  serveRoute(request, response).catch((error) => {
    logRuntimeEvent("server_error", {
      message: error.message,
      stack: error.stack || null,
    });
    sendJson(response, error.statusCode || 500, {
      error: "server_error",
      message: error.message,
    });
  });
});

server.listen(PORT, "0.0.0.0", () => {
  logRuntimeEvent("server_started", {
    port: PORT,
    lineWebhookUrl: getLineWebhookUrl() || null,
    storage: appStateStore.describe(),
  });
});
