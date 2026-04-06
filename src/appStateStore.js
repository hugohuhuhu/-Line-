import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_STATE_COLLECTION = "runtime_state";
const DEFAULT_STATE_DOCUMENT_ID = "line_reminder_console";
const ACCESS_TOKEN_SKEW_MS = 60_000;

let cachedAccessToken = null;
let cachedAccessTokenExpiresAt = 0;

export function createAppStateStore({ dataDir, createEmptyAppState, normalizeAppState, logRuntimeEvent }) {
  const filePath = path.join(dataDir, "reminder-bot-state.json");
  const mode = resolveStorageMode(process.env.APP_STORAGE);

  if (mode === "firestore") {
    return createFirestoreStore({
      createEmptyAppState,
      normalizeAppState,
      logRuntimeEvent,
    });
  }

  return createFilesystemStore({
    filePath,
    createEmptyAppState,
    normalizeAppState,
  });
}

function resolveStorageMode(value) {
  const normalized = String(value || "filesystem").trim().toLowerCase();
  if (normalized === "filesystem" || normalized === "firestore") {
    return normalized;
  }

  throw new Error("APP_STORAGE 只支援 filesystem 或 firestore。");
}

function createFilesystemStore({ filePath, createEmptyAppState, normalizeAppState }) {
  return {
    mode: "filesystem",
    describe() {
      return {
        mode: "filesystem",
        target: filePath,
      };
    },
    async readState() {
      if (!existsSync(filePath)) {
        return createEmptyAppState();
      }

      const raw = await fs.readFile(filePath, "utf8");
      return normalizeAppState(JSON.parse(raw));
    },
    async writeState(state) {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, JSON.stringify(normalizeAppState(state), null, 2), "utf8");
    },
  };
}

function createFirestoreStore({ createEmptyAppState, normalizeAppState, logRuntimeEvent }) {
  const config = buildFirestoreConfig();

  return {
    mode: "firestore",
    describe() {
      return {
        mode: "firestore",
        projectId: config.projectId,
        databaseId: config.databaseId,
        documentPath: config.documentPath,
        emulatorHost: config.emulatorHost || null,
      };
    },
    async readState() {
      const response = await firestoreRequest(config.documentUrl, {
        firestoreConfig: config,
        logRuntimeEvent,
      });

      if (response.status === 404) {
        return createEmptyAppState();
      }

      if (!response.ok) {
        throw await createFirestoreError("讀取 Firestore state 失敗。", response);
      }

      const payload = await response.json();
      return normalizeAppState(fromFirestoreDocument(payload));
    },
    async writeState(state) {
      const body = {
        fields: toFirestoreFields(normalizeAppState(state)),
      };

      const response = await firestoreRequest(config.documentUrl, {
        method: "PATCH",
        body,
        firestoreConfig: config,
        logRuntimeEvent,
      });

      if (!response.ok) {
        throw await createFirestoreError("寫入 Firestore state 失敗。", response);
      }
    },
  };
}

function buildFirestoreConfig() {
  const projectId = String(process.env.FIRESTORE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || "").trim();
  if (!projectId) {
    throw new Error("APP_STORAGE=firestore 時需要設定 FIRESTORE_PROJECT_ID 或 GOOGLE_CLOUD_PROJECT。");
  }

  const databaseId = String(process.env.FIRESTORE_DATABASE_ID || "(default)").trim() || "(default)";
  const collectionId = String(process.env.FIRESTORE_STATE_COLLECTION || DEFAULT_STATE_COLLECTION).trim() || DEFAULT_STATE_COLLECTION;
  const documentId = String(process.env.FIRESTORE_STATE_DOCUMENT_ID || DEFAULT_STATE_DOCUMENT_ID).trim() || DEFAULT_STATE_DOCUMENT_ID;
  const emulatorHost = String(process.env.FIRESTORE_EMULATOR_HOST || "").trim();
  const baseUrl = emulatorHost
    ? `${emulatorHost.startsWith("http") ? emulatorHost : `http://${emulatorHost}`}/v1`
    : "https://firestore.googleapis.com/v1";
  const documentPath = `projects/${projectId}/databases/${databaseId}/documents/${collectionId}/${documentId}`;
  const documentUrl = `${baseUrl}/${documentPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;

  return {
    projectId,
    databaseId,
    collectionId,
    documentId,
    documentPath,
    documentUrl,
    emulatorHost,
    staticAccessToken: String(process.env.FIRESTORE_ACCESS_TOKEN || "").trim(),
  };
}

async function firestoreRequest(url, { method = "GET", body, firestoreConfig, logRuntimeEvent }) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
  };

  const accessToken = await getFirestoreAccessToken(firestoreConfig);
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const response = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok && typeof logRuntimeEvent === "function") {
    logRuntimeEvent("firestore_request_failed", {
      method,
      statusCode: response.status,
      documentPath: firestoreConfig.documentPath,
    });
  }

  return response;
}

async function getFirestoreAccessToken(firestoreConfig) {
  if (firestoreConfig.emulatorHost) {
    return null;
  }

  if (firestoreConfig.staticAccessToken) {
    return firestoreConfig.staticAccessToken;
  }

  if (cachedAccessToken && Date.now() + ACCESS_TOKEN_SKEW_MS < cachedAccessTokenExpiresAt) {
    return cachedAccessToken;
  }

  const response = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", {
    headers: {
      "Metadata-Flavor": "Google",
    },
  });

  if (!response.ok) {
    throw await createFirestoreError("無法從 Cloud Run metadata 取得 Firestore access token。", response);
  }

  const payload = await response.json();
  cachedAccessToken = payload.access_token;
  cachedAccessTokenExpiresAt = Date.now() + Number(payload.expires_in || 0) * 1000;
  return cachedAccessToken;
}

async function createFirestoreError(message, response) {
  const details = await response.text().catch(() => "");
  const error = new Error(`${message} HTTP ${response.status}${details ? `: ${details}` : ""}`);
  error.statusCode = response.status >= 400 && response.status < 600 ? response.status : 500;
  return error;
}

function toFirestoreDocument(value) {
  return {
    fields: toFirestoreFields(value),
  };
}

function toFirestoreFields(value) {
  const source = value && typeof value === "object" ? value : {};
  return Object.fromEntries(Object.entries(source).map(([key, entryValue]) => [key, toFirestoreValue(entryValue)]));
}

function toFirestoreValue(value) {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }

  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.map((item) => toFirestoreValue(item)),
      },
    };
  }

  if (typeof value === "object") {
    return {
      mapValue: {
        fields: toFirestoreFields(value),
      },
    };
  }

  if (typeof value === "string") {
    return { stringValue: value };
  }

  if (typeof value === "boolean") {
    return { booleanValue: value };
  }

  if (typeof value === "number") {
    if (Number.isInteger(value)) {
      return { integerValue: String(value) };
    }

    return { doubleValue: value };
  }

  return { stringValue: String(value) };
}

function fromFirestoreDocument(document) {
  return fromFirestoreValue({
    mapValue: {
      fields: document?.fields || {},
    },
  });
}

function fromFirestoreFields(fields) {
  const source = fields && typeof fields === "object" ? fields : {};
  return Object.fromEntries(Object.entries(source).map(([key, value]) => [key, fromFirestoreValue(value)]));
}

function fromFirestoreValue(value) {
  if (!value || typeof value !== "object") {
    return null;
  }

  if ("nullValue" in value) {
    return null;
  }

  if ("stringValue" in value) {
    return value.stringValue;
  }

  if ("booleanValue" in value) {
    return Boolean(value.booleanValue);
  }

  if ("integerValue" in value) {
    return Number(value.integerValue);
  }

  if ("doubleValue" in value) {
    return Number(value.doubleValue);
  }

  if ("timestampValue" in value) {
    return value.timestampValue;
  }

  if ("mapValue" in value) {
    return fromFirestoreFields(value.mapValue?.fields || {});
  }

  if ("arrayValue" in value) {
    return Array.isArray(value.arrayValue?.values) ? value.arrayValue.values.map((item) => fromFirestoreValue(item)) : [];
  }

  return null;
}
