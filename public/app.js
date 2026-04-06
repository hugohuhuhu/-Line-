const state = {
  dashboard: null,
  activeFilter: "all",
  editingReminderId: null,
  calendarMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
};

const refreshButton = document.querySelector("#refreshButton");
const dispatchButton = document.querySelector("#dispatchButton");
const linePushTestButton = document.querySelector("#linePushTestButton");
const logoutButton = document.querySelector("#logoutButton");
const lineStatusBadge = document.querySelector("#lineStatusBadge");
const lineStatusMessage = document.querySelector("#lineStatusMessage");
const lineWebhookUrl = document.querySelector("#lineWebhookUrl");
const defaultTargetText = document.querySelector("#defaultTargetText");
const statsGrid = document.querySelector("#statsGrid");
const remindersList = document.querySelector("#remindersList");
const lineConversationList = document.querySelector("#lineConversationList");
const lineCommandList = document.querySelector("#lineCommandList");
const dispatchLogList = document.querySelector("#dispatchLogList");
const filterButtons = document.querySelector("#filterButtons");
const filterSummary = document.querySelector("#filterSummary");
const prevMonthButton = document.querySelector("#prevMonthButton");
const currentMonthButton = document.querySelector("#currentMonthButton");
const nextMonthButton = document.querySelector("#nextMonthButton");
const calendarMonthLabel = document.querySelector("#calendarMonthLabel");
const calendarGrid = document.querySelector("#calendarGrid");
const reminderForm = document.querySelector("#reminderForm");
const formTitle = document.querySelector("#formTitle");
const submitButton = document.querySelector("#submitButton");
const cancelEditButton = document.querySelector("#cancelEditButton");
const recurrenceTypePicker = document.querySelector("#recurrenceTypePicker");
const recurrenceTypeInput = document.querySelector("#recurrenceTypeInput");
const titleInput = document.querySelector("#titleInput");
const singleScheduleGroup = document.querySelector("#singleScheduleGroup");
const scheduledDateInput = document.querySelector("#scheduledDateInput");
const scheduledTimeSlotInput = document.querySelector("#scheduledTimeSlotInput");
const monthlyScheduleGroup = document.querySelector("#monthlyScheduleGroup");
const monthlyDayInput = document.querySelector("#monthlyDayInput");
const monthlyMonthParityInput = document.querySelector("#monthlyMonthParityInput");
const monthlyTimeSlotInput = document.querySelector("#monthlyTimeSlotInput");
const categoryInput = document.querySelector("#categoryInput");
const recurrenceHint = document.querySelector("#recurrenceHint");
const targetInput = document.querySelector("#targetInput");
const notesInput = document.querySelector("#notesInput");
const TIME_SLOT_OPTIONS = Array.from({ length: 48 }, (_, index) => {
  const hour = String(Math.floor(index / 2)).padStart(2, "0");
  const minute = index % 2 === 0 ? "00" : "30";
  return `${hour}:${minute}`;
});
const DAY_OF_MONTH_OPTIONS = Array.from({ length: 31 }, (_, index) => String(index + 1));
const MONTH_PARITY_LABELS = {
  all: "每個月",
  odd: "奇數月",
  even: "偶數月",
};

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatDateTime(value) {
  if (!value) {
    return "待補時間";
  }

  return new Intl.DateTimeFormat("zh-TW", {
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatTime(value) {
  if (!value) {
    return "";
  }

  return new Intl.DateTimeFormat("zh-TW", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatRecurrenceLabel(reminder) {
  if (reminder?.recurrenceLabel) {
    return reminder.recurrenceLabel;
  }

  if (reminder?.recurrence?.type !== "monthly") {
    return "單次";
  }

  const parity = reminder?.recurrence?.monthParity || "all";
  return parity === "odd" ? "奇數月重複" : parity === "even" ? "偶數月重複" : "每月重複";
}

function formatMonthLabel(value) {
  return new Intl.DateTimeFormat("zh-TW", {
    year: "numeric",
    month: "long",
  }).format(value);
}

function getDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function addMonths(value, count) {
  return new Date(value.getFullYear(), value.getMonth() + count, 1);
}

function getDaysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function isSameMonth(left, right) {
  return left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth();
}

function getCategoryClass(category) {
  return ["rent", "electric", "water", "other"].includes(category) ? `category-${category}` : "category-other";
}

function doesMonthMatchParity(monthNumber, monthParity = "all") {
  if (monthParity === "odd") {
    return monthNumber % 2 === 1;
  }

  if (monthParity === "even") {
    return monthNumber % 2 === 0;
  }

  return true;
}

function buildCalendarOccurrences(reminder, rangeStart, rangeEnd) {
  if (!reminder?.scheduledFor || reminder.status === "cancelled") {
    return [];
  }

  const baseDate = new Date(reminder.scheduledFor);
  if (Number.isNaN(baseDate.getTime())) {
    return [];
  }

  if (reminder.recurrence?.type !== "monthly") {
    if (baseDate < rangeStart || baseDate > rangeEnd) {
      return [];
    }

    return [
      {
        reminderId: reminder.id,
        title: reminder.title,
        category: reminder.category,
        scheduledFor: reminder.scheduledFor,
      },
    ];
  }

  const occurrences = [];
  const monthParity = reminder.recurrence?.monthParity || "all";
  const monthCursor = new Date(rangeStart.getFullYear(), rangeStart.getMonth(), 1, baseDate.getHours(), baseDate.getMinutes(), 0, 0);
  const rangeMonthEnd = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), 1);

  while (monthCursor <= rangeMonthEnd) {
    const calendarMonthNumber = monthCursor.getMonth() + 1;
    if (!doesMonthMatchParity(calendarMonthNumber, monthParity)) {
      monthCursor.setMonth(monthCursor.getMonth() + 1);
      continue;
    }

    const day = Math.min(baseDate.getDate(), getDaysInMonth(monthCursor.getFullYear(), monthCursor.getMonth()));
    const occurrenceDate = new Date(monthCursor.getFullYear(), monthCursor.getMonth(), day, baseDate.getHours(), baseDate.getMinutes(), 0, 0);

    if (occurrenceDate >= baseDate && occurrenceDate >= rangeStart && occurrenceDate <= rangeEnd) {
      occurrences.push({
        reminderId: reminder.id,
        title: reminder.title,
        category: reminder.category,
        scheduledFor: occurrenceDate.toISOString(),
      });
    }

    monthCursor.setMonth(monthCursor.getMonth() + 1);
  }

  return occurrences;
}

function toDateInputValue(value) {
  if (!value) {
    return "";
  }

  const date = new Date(value);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function toTimeSlotValue(value) {
  if (!value) {
    return "";
  }

  const date = new Date(value);
  const roundedMinutes = Math.round(date.getMinutes() / 30) * 30;
  if (roundedMinutes === 60) {
    date.setHours(date.getHours() + 1, 0, 0, 0);
  } else {
    date.setMinutes(roundedMinutes, 0, 0);
  }

  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function toDayOfMonthValue(value) {
  if (!value) {
    return "";
  }

  return String(new Date(value).getDate());
}

function buildScheduledForIso(dateValue, timeSlotValue) {
  if (!dateValue || !timeSlotValue) {
    return null;
  }

  return new Date(`${dateValue}T${timeSlotValue}`).toISOString();
}

function buildNextMonthlyScheduledForIso(dayValue, timeSlotValue, monthParity = "all", referenceDate = new Date()) {
  if (!dayValue || !timeSlotValue) {
    return null;
  }

  const dayOfMonth = Number(dayValue);
  if (!Number.isFinite(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
    return null;
  }

  const [hourText, minuteText] = String(timeSlotValue).split(":");
  const hour = Number(hourText);
  const minute = Number(minuteText);

  for (let offset = 0; offset < 36; offset += 1) {
    const year = referenceDate.getFullYear();
    const monthIndex = referenceDate.getMonth() + offset;
    const candidateMonth = new Date(year, monthIndex, 1);
    const calendarMonthNumber = candidateMonth.getMonth() + 1;

    if (!doesMonthMatchParity(calendarMonthNumber, monthParity)) {
      continue;
    }

    const day = Math.min(dayOfMonth, getDaysInMonth(candidateMonth.getFullYear(), candidateMonth.getMonth()));
    const candidate = new Date(candidateMonth.getFullYear(), candidateMonth.getMonth(), day, hour, minute, 0, 0);

    if (candidate.getTime() >= referenceDate.getTime()) {
      return candidate.toISOString();
    }
  }

  return null;
}

function nowDateString() {
  return new Date().toISOString();
}

function getTargetKey(targetType, targetId) {
  if (!targetType || !targetId) {
    return "";
  }

  return `${targetType}:${targetId}`;
}

function parseTargetKey(value) {
  if (!value || !value.includes(":")) {
    return null;
  }

  const [type, id] = value.split(":", 2);
  return { type, id };
}

function formatTargetLabel(item) {
  if (!item) {
    return "未指定";
  }

  const typeLabel = item.type === "group" ? "群組" : item.type === "room" ? "多人聊天室" : item.type === "user" ? "個人對話" : "未知來源";
  const shortId = item.id.length > 18 ? `${item.id.slice(0, 8)}...${item.id.slice(-6)}` : item.id;
  return `${typeLabel} ${shortId}`;
}

function setLineStatus(kind, message) {
  lineStatusBadge.className = `status-badge ${kind}`.trim();
  lineStatusBadge.textContent = kind === "success" ? "已待命" : kind === "warning" ? "待設定" : "檢查中";
  lineStatusMessage.textContent = message;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });

  if (response.status === 204) {
    return null;
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && payload.error === "auth_required") {
      window.location.href = "/";
      throw new Error("登入已失效，請重新輸入密碼。");
    }

    throw new Error(payload.message || `請求失敗 (${response.status})`);
  }

  return payload;
}

async function loadDashboard() {
  state.dashboard = await requestJson("/api/dashboard");
  renderAll();
}

function renderStats() {
  const stats = state.dashboard?.stats || {};
  statsGrid.innerHTML = `
    <article class="stat-card">
      <p class="stat-label">全部提醒</p>
      <p class="stat-value">${stats.totalReminders ?? 0}</p>
      <p class="stat-note">含草稿與已完成紀錄</p>
    </article>
    <article class="stat-card">
      <p class="stat-label">待提醒</p>
      <p class="stat-value">${stats.pendingCount ?? 0}</p>
      <p class="stat-note">時間到時會推播到 LINE</p>
    </article>
    <article class="stat-card">
      <p class="stat-label">今天</p>
      <p class="stat-value">${stats.todayCount ?? 0}</p>
      <p class="stat-note">今天需要處理的事情</p>
    </article>
    <article class="stat-card">
      <p class="stat-label">已記住群組</p>
      <p class="stat-value">${stats.groupCount ?? 0}</p>
      <p class="stat-note">可當作提醒通知目標</p>
    </article>
  `;
}

function renderLineStatus() {
  if (!state.dashboard) {
    setLineStatus("", "正在確認 LINE 設定與 webhook 狀態。");
    return;
  }

  const { lineConfigured, webhookUrl, lineConversations = [], defaultTarget } = state.dashboard;

  if (!lineConfigured) {
    setLineStatus("warning", "尚未補齊 LINE Bot 環境變數，先完成 Channel secret 與 access token 設定。");
  } else if (!webhookUrl) {
    setLineStatus("warning", "LINE Bot 已設定，但尚未填入公開 webhook 網址。");
  } else if (!lineConversations.length) {
    setLineStatus("warning", "LINE webhook 已可用，下一步只要把 bot 拉進群組並傳一則訊息。");
  } else {
    setLineStatus("success", `目前已記住 ${lineConversations.length} 個 LINE 對話來源。`);
  }

  lineWebhookUrl.textContent = webhookUrl ? `Webhook URL：${webhookUrl}` : "Webhook URL：尚未設定";
  defaultTargetText.textContent = `預設通知對象：${formatTargetLabel(defaultTarget)}`;
  linePushTestButton.disabled = !(lineConfigured && lineConversations.length > 0);
}

function getFilteredReminders() {
  const reminders = state.dashboard?.reminders || [];
  const now = new Date();

  return reminders.filter((item) => {
    const displayScheduledFor = item.displayScheduledFor || item.scheduledFor;
    switch (state.activeFilter) {
      case "pending":
        return item.status === "pending";
      case "today":
        return displayScheduledFor && new Date(displayScheduledFor).toDateString() === now.toDateString();
      case "overdue":
        return item.status === "pending" && item.recurrence?.type !== "monthly" && item.scheduledFor && new Date(item.scheduledFor) < now;
      case "draft":
        return item.status === "draft";
      case "done":
        return item.status === "done";
      default:
        return true;
    }
  });
}

function renderFilters() {
  [...filterButtons.querySelectorAll(".filter-chip")].forEach((button) => {
    button.classList.toggle("is-active", button.dataset.filter === state.activeFilter);
  });

  filterSummary.textContent = `目前顯示 ${getFilteredReminders().length} 筆提醒。`;
}

function renderCalendar() {
  const reminders = (state.dashboard?.reminders || []).filter((item) => item.status !== "cancelled" && item.scheduledFor);
  const monthStart = new Date(state.calendarMonth.getFullYear(), state.calendarMonth.getMonth(), 1);
  const monthEnd = new Date(state.calendarMonth.getFullYear(), state.calendarMonth.getMonth() + 1, 0, 23, 59, 59, 999);
  const firstGridDay = new Date(monthStart);
  firstGridDay.setDate(monthStart.getDate() - monthStart.getDay());
  firstGridDay.setHours(0, 0, 0, 0);
  const lastGridDay = new Date(firstGridDay);
  lastGridDay.setDate(firstGridDay.getDate() + 41);
  lastGridDay.setHours(23, 59, 59, 999);
  const today = new Date();
  const reminderMap = new Map();

  for (const reminder of reminders) {
    const occurrences = buildCalendarOccurrences(reminder, firstGridDay, lastGridDay);
    for (const occurrence of occurrences) {
      const key = getDateKey(occurrence.scheduledFor);
      const list = reminderMap.get(key) || [];
      list.push(occurrence);
      reminderMap.set(key, list);
    }
  }

  calendarMonthLabel.textContent = formatMonthLabel(monthStart);

  const cells = [];
  for (let index = 0; index < 42; index += 1) {
    const date = new Date(firstGridDay);
    date.setDate(firstGridDay.getDate() + index);
    const key = getDateKey(date);
    const items = (reminderMap.get(key) || []).sort((left, right) => (left.scheduledFor || "").localeCompare(right.scheduledFor || ""));
    const visibleItems = items.slice(0, 3);
    const isCurrentMonth = isSameMonth(date, monthStart);
    const isToday = date.toDateString() === today.toDateString();

    cells.push(`
      <article class="calendar-day ${isCurrentMonth ? "" : "is-outside"} ${isToday ? "is-today" : ""}">
        <div class="calendar-day-head">
          <span class="calendar-day-number">${date.getDate()}</span>
          ${items.length > 3 ? `<span class="calendar-overflow">+${items.length - 3}</span>` : ""}
        </div>
        <div class="calendar-items">
          ${
            visibleItems.length
              ? visibleItems
                  .map(
                    (item) => `
                      <button type="button" class="calendar-item ${getCategoryClass(item.category)}" data-action="edit" data-id="${item.reminderId}">
                        <span class="calendar-item-time">${escapeHtml(formatTime(item.scheduledFor))}</span>
                        <span class="calendar-item-title">${escapeHtml(item.title)}</span>
                      </button>
                    `,
                  )
                  .join("")
              : `<span class="calendar-empty"></span>`
          }
        </div>
      </article>
    `);
  }

  calendarGrid.innerHTML = cells.join("");
}

function renderReminders() {
  const reminders = getFilteredReminders();
  if (!reminders.length) {
    remindersList.innerHTML = `<p class="empty-state">目前沒有符合條件的提醒。</p>`;
    return;
  }

  remindersList.innerHTML = reminders
    .map(
      (item) => `
        <article class="reminder-card ${getCategoryClass(item.category)}" data-reminder-id="${item.id}">
          <div class="reminder-topline">
            <div class="chip-row">
              <span class="mini-chip ${getCategoryClass(item.category)}">${escapeHtml(item.categoryLabel || item.category)}</span>
              <span class="mini-chip">${escapeHtml(item.statusLabel || item.status)}</span>
              <span class="mini-chip accent">${escapeHtml(formatRecurrenceLabel(item))}</span>
              <span class="mini-chip">${escapeHtml(item.source === "line" ? "LINE 指令" : item.source === "web" ? "網頁建立" : "系統")}</span>
            </div>
            <p class="reminder-time">${escapeHtml(formatDateTime(item.displayScheduledFor || item.scheduledFor))}</p>
          </div>
          <h3>${escapeHtml(item.title)}</h3>
          <p class="reminder-meta">通知對象：${escapeHtml(item.targetLabel || "未指定")}</p>
          <p class="reminder-meta">提醒方式：${escapeHtml(formatRecurrenceLabel(item))}</p>
          <p class="reminder-notes">${escapeHtml(item.notes || item.rawText || "目前沒有額外備註。")}</p>
          <div class="card-actions">
            <button class="btn btn-secondary" data-action="edit" data-id="${item.id}">編輯</button>
            <button class="btn btn-ghost" data-action="done" data-id="${item.id}">標記完成</button>
            <button class="btn btn-ghost" data-action="reopen" data-id="${item.id}">恢復待提醒</button>
            <button class="btn btn-danger" data-action="delete" data-id="${item.id}">刪除</button>
          </div>
        </article>
      `,
    )
    .join("");
}
function renderLineConversations() {
  const conversations = state.dashboard?.lineConversations || [];
  if (!conversations.length) {
    lineConversationList.innerHTML = `<p class="empty-state">尚未收到任何 LINE 對話。</p>`;
    return;
  }

  lineConversationList.innerHTML = conversations
    .map(
      (item) => `
        <article class="stack-card compact-card">
          <div class="stack-meta">
            <span class="mini-chip category-water">${escapeHtml(formatTargetLabel(item))}</span>
            <span class="meta-text">${escapeHtml(formatDateTime(item.lastSeenAt))}</span>
          </div>
          <p class="stack-note">最近訊息：${escapeHtml(item.lastMessageText || "尚未記錄")}</p>
        </article>
      `,
    )
    .join("");
}

function renderCommandLogs() {
  const commandLogs = state.dashboard?.commandLogs || [];
  if (!commandLogs.length) {
    lineCommandList.innerHTML = `<p class="empty-state">尚未收到可識別的 LINE 指令。</p>`;
    return;
  }

  lineCommandList.innerHTML = commandLogs
    .map(
      (item) => `
        <article class="stack-card compact-card">
          <div class="stack-meta">
            <span class="mini-chip">${escapeHtml(item.intent)}</span>
            <span class="meta-text">${escapeHtml(formatDateTime(item.createdAt))}</span>
          </div>
          <h3>${escapeHtml(item.text || "無內容")}</h3>
          <p class="stack-note">${escapeHtml(item.resultSummary || "")}</p>
        </article>
      `,
    )
    .join("");
}

function renderDispatchLogs() {
  const dispatchLogs = state.dashboard?.dispatchLogs || [];
  if (!dispatchLogs.length) {
    dispatchLogList.innerHTML = `<p class="empty-state">還沒有派送紀錄。</p>`;
    return;
  }

  dispatchLogList.innerHTML = dispatchLogs
    .map(
      (item) => `
        <article class="stack-card compact-card">
          <div class="stack-meta">
            <span class="mini-chip ${item.status === "failed" ? "danger" : "success"}">${escapeHtml(item.status === "failed" ? "失敗" : "已送出")}</span>
            <span class="meta-text">${escapeHtml(formatDateTime(item.createdAt))}</span>
          </div>
          <h3>${escapeHtml(item.reminderTitle || "未命名提醒")}</h3>
          <p class="stack-note">${escapeHtml(item.detail || "")}</p>
        </article>
      `,
    )
    .join("");
}

function populateTargetOptions() {
  const conversations = state.dashboard?.lineConversations || [];
  const defaultTarget = state.dashboard?.defaultTarget || null;
  const currentEditingReminder = (state.dashboard?.reminders || []).find((item) => item.id === state.editingReminderId) || null;
  const selectedKey = currentEditingReminder ? getTargetKey(currentEditingReminder.targetType, currentEditingReminder.targetId) : "";

  const options = [
    `<option value="">使用預設通知對象（${escapeHtml(formatTargetLabel(defaultTarget))}）</option>`,
    ...conversations.map(
      (item) => `<option value="${escapeHtml(getTargetKey(item.type, item.id))}">${escapeHtml(formatTargetLabel(item))}</option>`,
    ),
  ];

  targetInput.innerHTML = options.join("");
  targetInput.value = selectedKey;
}

function populateTimeSlotOptions() {
  const options = [`<option value="">請選擇時段</option>`, ...TIME_SLOT_OPTIONS.map((slot) => `<option value="${slot}">${slot}</option>`)];
  scheduledTimeSlotInput.innerHTML = options.join("");
  monthlyTimeSlotInput.innerHTML = options.join("");
}

function populateMonthlyDayOptions() {
  monthlyDayInput.innerHTML = [
    `<option value="">請選擇日期</option>`,
    ...DAY_OF_MONTH_OPTIONS.map((day) => `<option value="${day}">${day} 號</option>`),
  ].join("");
}

function updateRecurrenceHint() {
  const isMonthly = recurrenceTypeInput.value === "monthly";
  singleScheduleGroup.hidden = isMonthly;
  monthlyScheduleGroup.hidden = !isMonthly;

  [...recurrenceTypePicker.querySelectorAll(".schedule-card")].forEach((button) => {
    const isActive = button.dataset.recurrenceOption === recurrenceTypeInput.value;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-pressed", String(isActive));
  });

  if (!isMonthly) {
    recurrenceHint.textContent = "單次提醒會記住完整日期與時段，適合一次性的收租、抄表或臨時交辦。";
    return;
  }

  const dayText = monthlyDayInput.value ? `${monthlyDayInput.value} 號` : "指定日期";
  const parityText = MONTH_PARITY_LABELS[monthlyMonthParityInput.value || "all"] || MONTH_PARITY_LABELS.all;
  const timeText = monthlyTimeSlotInput.value || "指定時段";
  recurrenceHint.textContent = `目前會在${parityText}的 ${dayText} ${timeText} 自動重複提醒，不需要手動指定月份。`;
}

function resetForm() {
  state.editingReminderId = null;
  reminderForm.reset();
  formTitle.textContent = "新增提醒";
  submitButton.textContent = "儲存提醒";
  cancelEditButton.hidden = true;
  scheduledDateInput.value = "";
  scheduledTimeSlotInput.value = "";
  monthlyDayInput.value = String(new Date().getDate());
  monthlyMonthParityInput.value = "all";
  monthlyTimeSlotInput.value = "";
  categoryInput.value = "other";
  recurrenceTypeInput.value = "none";
  populateTargetOptions();
  updateRecurrenceHint();
}

function loadReminderIntoForm(reminderId) {
  const reminder = (state.dashboard?.reminders || []).find((item) => item.id === reminderId);
  if (!reminder) {
    return;
  }

  state.editingReminderId = reminder.id;
  formTitle.textContent = "編輯提醒";
  submitButton.textContent = "更新提醒";
  cancelEditButton.hidden = false;
  titleInput.value = reminder.title || "";
  categoryInput.value = reminder.category || "other";
  recurrenceTypeInput.value = reminder.recurrence?.type || "none";
  scheduledDateInput.value = reminder.recurrence?.type === "monthly" ? "" : toDateInputValue(reminder.scheduledFor);
  scheduledTimeSlotInput.value = reminder.recurrence?.type === "monthly" ? "" : toTimeSlotValue(reminder.scheduledFor);
  monthlyDayInput.value = toDayOfMonthValue(reminder.scheduledFor) || String(new Date().getDate());
  monthlyMonthParityInput.value = reminder.recurrence?.monthParity || "all";
  monthlyTimeSlotInput.value = toTimeSlotValue(reminder.scheduledFor);
  notesInput.value = reminder.notes || "";
  populateTargetOptions();
  targetInput.value = getTargetKey(reminder.targetType, reminder.targetId);
  updateRecurrenceHint();
  titleInput.focus();
}

function buildReminderPayload() {
  const target = parseTargetKey(targetInput.value);
  let scheduledFor = buildScheduledForIso(scheduledDateInput.value, scheduledTimeSlotInput.value);
  let recurrence = {
    type: recurrenceTypeInput.value || "none",
  };

  if (recurrenceTypeInput.value === "monthly") {
    scheduledFor = buildNextMonthlyScheduledForIso(
      monthlyDayInput.value,
      monthlyTimeSlotInput.value,
      monthlyMonthParityInput.value,
      new Date(),
    );

    if (!scheduledFor) {
      throw new Error("每月重複提醒需要先選擇日期、月份規則與時段。");
    }

    recurrence = {
      type: "monthly",
      monthParity: monthlyMonthParityInput.value || "all",
    };
  } else if (!scheduledFor) {
    throw new Error("單次提醒需要先選擇日期與時段。");
  }

  return {
    title: titleInput.value.trim(),
    scheduledFor,
    category: categoryInput.value,
    recurrence,
    notes: notesInput.value.trim(),
    target,
  };
}

function renderAll() {
  renderStats();
  renderLineStatus();
  renderFilters();
  renderCalendar();
  renderReminders();
  renderLineConversations();
  renderCommandLogs();
  renderDispatchLogs();
  populateTargetOptions();
}

async function saveReminder(event) {
  event.preventDefault();
  const payload = buildReminderPayload();

  if (state.editingReminderId) {
    await requestJson(`/api/reminders/${state.editingReminderId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  } else {
    await requestJson("/api/reminders", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  await loadDashboard();
  resetForm();
}

async function updateReminderStatus(reminderId, status) {
  const reminder = (state.dashboard?.reminders || []).find((item) => item.id === reminderId);
  if (!reminder) {
    return;
  }

  await requestJson(`/api/reminders/${reminderId}`, {
    method: "PATCH",
    body: JSON.stringify({
      ...reminder,
      status,
      completedAt: status === "done" ? nowDateString() : null,
    }),
  });
  await loadDashboard();
}

async function deleteReminder(reminderId) {
  await requestJson(`/api/reminders/${reminderId}`, {
    method: "DELETE",
  });
  await loadDashboard();
  if (state.editingReminderId === reminderId) {
    resetForm();
  }
}

async function runDispatch() {
  const result = await requestJson("/api/dispatch/run", {
    method: "POST",
  });
  await loadDashboard();
  alert(`本次掃到 ${result.dueCount} 筆到期提醒，成功 ${result.sentCount} 筆，失敗 ${result.failedCount} 筆。`);
}

async function sendLinePushTest() {
  await requestJson("/api/line/push-test", {
    method: "POST",
  });
  alert("測試推播已送出。請到 LINE 群組查看。");
}

async function logout() {
  await requestJson("/api/auth/logout", {
    method: "POST",
  });
  window.location.href = "/";
}

filterButtons.addEventListener("click", (event) => {
  const button = event.target.closest(".filter-chip");
  if (!button) {
    return;
  }

  state.activeFilter = button.dataset.filter || "all";
  renderFilters();
  renderReminders();
});

remindersList.addEventListener("click", async (event) => {
  const actionButton = event.target.closest("button[data-action]");
  if (!actionButton) {
    return;
  }

  const reminderId = actionButton.dataset.id;
  const action = actionButton.dataset.action;

  if (action === "edit") {
    loadReminderIntoForm(reminderId);
    return;
  }

  if (action === "done") {
    await updateReminderStatus(reminderId, "done");
    return;
  }

  if (action === "reopen") {
    await updateReminderStatus(reminderId, "pending");
    return;
  }

  if (action === "delete") {
    if (confirm("確定要刪除這筆提醒嗎？")) {
      await deleteReminder(reminderId);
    }
  }
});

refreshButton.addEventListener("click", () => loadDashboard().catch(handleError));
dispatchButton.addEventListener("click", () => runDispatch().catch(handleError));
linePushTestButton.addEventListener("click", () => sendLinePushTest().catch(handleError));
logoutButton.addEventListener("click", () => logout().catch(handleError));
reminderForm.addEventListener("submit", (event) => saveReminder(event).catch(handleError));
cancelEditButton.addEventListener("click", resetForm);
recurrenceTypePicker.addEventListener("click", (event) => {
  const button = event.target.closest("[data-recurrence-option]");
  if (!button) {
    return;
  }

  recurrenceTypeInput.value = button.dataset.recurrenceOption || "none";
  updateRecurrenceHint();
});
scheduledDateInput.addEventListener("change", updateRecurrenceHint);
scheduledTimeSlotInput.addEventListener("change", updateRecurrenceHint);
monthlyDayInput.addEventListener("change", updateRecurrenceHint);
monthlyMonthParityInput.addEventListener("change", updateRecurrenceHint);
monthlyTimeSlotInput.addEventListener("change", updateRecurrenceHint);

function handleError(error) {
  console.error(error);
  alert(error.message || "發生未知錯誤，請稍後再試一次。");
}

calendarGrid.addEventListener("click", (event) => {
  const actionButton = event.target.closest("button[data-action='edit']");
  if (!actionButton) {
    return;
  }

  loadReminderIntoForm(actionButton.dataset.id);
});

prevMonthButton.addEventListener("click", () => {
  state.calendarMonth = addMonths(state.calendarMonth, -1);
  renderCalendar();
});

currentMonthButton.addEventListener("click", () => {
  state.calendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  renderCalendar();
});

nextMonthButton.addEventListener("click", () => {
  state.calendarMonth = addMonths(state.calendarMonth, 1);
  renderCalendar();
});

populateTimeSlotOptions();
populateMonthlyDayOptions();
updateRecurrenceHint();
loadDashboard().then(resetForm).catch(handleError);

