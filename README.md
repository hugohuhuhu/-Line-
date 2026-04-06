# 租務提醒總台 v1

這一版已改成純 `LINE Reminder Bot + 管理網頁`，不再依賴 Google Calendar，並已補上 `Cloud Run + Firestore + Cloud Scheduler` 的部署入口。

目前功能：

- LINE webhook 收指令
- 支援 `機器人，提醒我____`
- 支援 `機器人，接下來___天有什麼提醒?`
- 支援 `機器人，列出所有提醒`
- 提醒類別分為 `收租 / 查電表 / 查水表 / 其他`
- 藍色系管理網頁內建月曆總覽，可一眼看出每天有哪些事情
- 瀏覽器管理台可新增、修改、刪除、完成提醒
- 可手動執行到期提醒派送
- 可對預設群組送出 LINE 測試推播
- 每筆提醒會在前一天晚上 8 點先推一次，當天早上 7 點再推一次
- state 可切換為本機 `filesystem` 或雲端 `firestore`

## 環境變數

請在專案根目錄建立 `.env`：

```env
PORT=3000
APP_STORAGE=filesystem
FRONTEND_PASSWORD_SECRET=
LINE_CHANNEL_SECRET=your-line-channel-secret
LINE_CHANNEL_ACCESS_TOKEN=your-line-channel-access-token
LINE_WEBHOOK_BASE_URL=https://your-public-webhook-host
DISPATCH_SECRET=
FIRESTORE_PROJECT_ID=
FIRESTORE_DATABASE_ID=(default)
FIRESTORE_STATE_COLLECTION=runtime_state
FIRESTORE_STATE_DOCUMENT_ID=line_reminder_console
```

說明：

- `APP_STORAGE`：`filesystem` 或 `firestore`
- `FRONTEND_PASSWORD_SECRET`：後台登入密碼；首頁 `/` 會先驗證，成功後才會進入 `/app`
- `LINE_CHANNEL_SECRET`：LINE Developers Console 的 Channel secret
- `LINE_CHANNEL_ACCESS_TOKEN`：Messaging API 的 Channel access token
- `LINE_WEBHOOK_BASE_URL`：公開可被 LINE 打到的 HTTPS 網址，不含 `/webhooks/line`
- `DISPATCH_SECRET`：給 Cloud Scheduler 或受保護派送入口用的 secret
- `FIRESTORE_PROJECT_ID`：GCP project id
- `FIRESTORE_DATABASE_ID`：Firestore database id，通常是 `(default)`
- `FIRESTORE_STATE_COLLECTION`：state document 所在 collection，預設 `runtime_state`
- `FIRESTORE_STATE_DOCUMENT_ID`：state document id，預設 `line_reminder_console`

## 啟動

```bash
npm run dev
```

開啟瀏覽器：

```text
http://localhost:3000
```

登入後會進入：

```text
http://localhost:3000/app
```

## Storage 模式

### 本機開發

```env
APP_STORAGE=filesystem
```

提醒資料會寫到：

- `data/reminder-bot-state.json`

### Cloud Run

```env
APP_STORAGE=firestore
FIRESTORE_PROJECT_ID=你的-gcp-project-id
FIRESTORE_DATABASE_ID=(default)
FIRESTORE_STATE_COLLECTION=runtime_state
FIRESTORE_STATE_DOCUMENT_ID=line_reminder_console
```

這一版沒有新增外部 runtime SDK，而是直接透過 Node 內建 `fetch` 存取 Firestore REST API，所以可以避開目前同步資料夾對大量 `node_modules` 寫入不友善的問題。

## 本機測試流程

1. 確認 LINE webhook URL 指到 `https://公開網址/webhooks/line`
2. 把 bot 拉進 LINE 群組
3. 在群組傳送：`機器人，提醒我明天下午 3 點收租`
4. 在群組傳送：`機器人，接下來 7 天有什麼提醒?`
5. 回管理網頁確認提醒卡片、對話來源與指令紀錄
6. 用「執行到期派送」按鈕手動測試到期提醒推播

## 目前支援的 LINE 指令

- `機器人，提醒我____`
- `機器人，接下來___天有什麼提醒?`
- `機器人，列出所有提醒`

## Cloud Run 入口

專案根目錄現在已包含：

- `Dockerfile`
- `.dockerignore`
- `GET /api/health`

這表示它已經符合基本 Cloud Run 容器契約。

部署前建議先準備：

1. 一個 Firestore database
2. `LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`、`DISPATCH_SECRET` 對應的 Secret Manager secrets
3. Cloud Run service 的一般環境變數：
   - `APP_STORAGE=firestore`
   - `FIRESTORE_PROJECT_ID=...`
   - `FIRESTORE_DATABASE_ID=(default)`
   - `FIRESTORE_STATE_COLLECTION=runtime_state`
   - `FIRESTORE_STATE_DOCUMENT_ID=line_reminder_console`

部署完成後，再把 LINE webhook URL 改成：

```text
https://你的-cloud-run-url/webhooks/line
```

## Cloud Scheduler

Cloud Scheduler 之後可直接打：

```text
POST /api/dispatch/run
```

保護方式支援二選一：

1. Header `x-dispatch-secret: 你的-secret`
2. Header `Authorization: Bearer 你的-secret`

也就是說，未來只要排程每 5 分鐘打一次這個 endpoint，就能自動推播到期提醒，不需要靠本機常駐。

## 後續建議

下一步很適合接：

- Cloud Run 正式部署 preview
- Secret Manager 綁定
- Cloud Scheduler 呼叫 `/api/dispatch/run`
- 重複提醒規則
- 租客 / 房號 / 金額欄位
