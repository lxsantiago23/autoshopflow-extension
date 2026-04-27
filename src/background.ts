/**
 * AutoShop Flow Extension — Background Service Worker (MV3)
 *
 * Responsibilities:
 *   1. Receive captured Shop Boss XHR payloads from content.ts
 *   2. Buffer records by resource type (deduplicated by id)
 *   3. Batch-POST to {autoshopflowUrl}/api/shopboss/ingest every INGEST_INTERVAL_MS
 *   4. Accept tenant session token from options page / external messaging
 */

interface StoredSettings {
  autoshopflowUrl: string;
  tenantToken: string;
  companyId: string;
  enabled: boolean;
}

// ── Rate limiter (V-E5) ───────────────────────────────────────────────────────
// 60 ops/hour sliding window — persisted in chrome.storage.local across restarts.

const RATE_LIMIT_OPS = 60;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;

async function checkRateLimit(): Promise<{ allowed: boolean; remaining: number }> {
  const stored = await chrome.storage.local.get({ asfWriteTimestamps: [] });
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent: number[] = (stored.asfWriteTimestamps as number[]).filter((t: number) => t > cutoff);
  if (recent.length >= RATE_LIMIT_OPS) {
    return { allowed: false, remaining: 0 };
  }
  recent.push(now);
  await chrome.storage.local.set({ asfWriteTimestamps: recent });
  return { allowed: true, remaining: RATE_LIMIT_OPS - recent.length };
}

interface IngestMessage {
  type: "ingest";
  resource: ShopbossResourceKey;
  records: unknown[];
}

interface GetStatusMessage {
  type: "get-status";
}

interface SetSettingsMessage {
  type: "set-settings";
  settings: Partial<StoredSettings>;
}

interface WriteResultMessage {
  type: "write-result";
  result: AsfWriteResult;
}

type ExtensionMessage = IngestMessage | GetStatusMessage | SetSettingsMessage | WriteResultMessage;

const INGEST_INTERVAL_MS = 15_000;       // alarm period — Chrome may enforce 1 min minimum
const MAX_RECORDS_PER_RESOURCE = 150;    // cap per resource to keep POST well under 1 MB
const EXTENSION_VERSION = chrome.runtime.getManifest().version;

const DEFAULTS: StoredSettings = {
  autoshopflowUrl: "https://autoshopflow.app",
  tenantToken: "",
  companyId: "",
  enabled: true,
};

// In-memory buffer — reset on flush. Keyed by record id to deduplicate
// DataTables double-draw and page revisits.
const buffer: Record<ShopbossResourceKey, Map<string, unknown>> = {
  appointments:   new Map(),
  customers:      new Map(),
  employees:      new Map(),
  repairOrders:   new Map(),
  vehicles:       new Map(),
  techActivities: new Map(),
};

let lastIngestAt: string | null = null;
let lastIngestOk = false;
let lastIngestError: string | null = null;

async function getSettings(): Promise<StoredSettings> {
  const stored = await chrome.storage.sync.get(DEFAULTS);
  return { ...DEFAULTS, ...stored } as StoredSettings;
}

async function setSettings(patch: Partial<StoredSettings>): Promise<void> {
  await chrome.storage.sync.set(patch);
}

/** Extract a stable dedup key from an unknown record. Falls back to JSON index. */
function recordKey(rec: unknown, fallback: number): string {
  if (rec && typeof rec === "object") {
    const r = rec as Record<string, unknown>;
    const id = r["id"] ?? r["ID"] ?? r["ro_id"] ?? r["customer_id"] ?? r["appointment_id"];
    if (id !== undefined) return String(id);
  }
  return `_idx_${fallback}`;
}

function bufferRecords(resource: ShopbossResourceKey, records: unknown[]): number {
  const map = buffer[resource];
  records.forEach((rec, i) => {
    map.set(recordKey(rec, map.size + i), rec);
  });
  return map.size;
}

function hasBufferedRecords(): boolean {
  return Object.values(buffer).some((map) => map.size > 0);
}

function snapshotAndClearBuffer(): Record<ShopbossResourceKey, unknown[]> {
  const keys: ShopbossResourceKey[] = ["appointments", "customers", "employees", "repairOrders", "vehicles", "techActivities"];
  const snapshot = {} as Record<ShopbossResourceKey, unknown[]>;
  for (const key of keys) {
    // Take the most recent MAX_RECORDS_PER_RESOURCE entries (Maps preserve insertion order)
    const all = [...buffer[key].values()];
    snapshot[key] = all.slice(-MAX_RECORDS_PER_RESOURCE);
    buffer[key].clear();
  }
  return snapshot;
}

/** Human-readable error description for display in the options/popup UI. */
function describeError(code: string): string {
  if (code === "tenant_token_missing") return "No tenant token — paste token from AutoShop Flow → Settings → Integrations.";
  if (code === "autoshopflow_url_missing") return "No AutoShop Flow URL configured.";
  if (code === "http_401") return "Token rejected (401) — copy a fresh token from AutoShop Flow and save.";
  if (code === "http_413") return "Payload too large (413) — server limit exceeded. Contact support if this persists.";
  if (code === "http_429") return "Rate limited (429) — too many ingest calls. Will retry automatically.";
  if (code.startsWith("http_")) return `Server error ${code.replace("http_", "HTTP ")} — check that AutoShop Flow is running.`;
  if (code === "network_error" || code.includes("fetch")) return "Cannot reach AutoShop Flow — check the URL and that the app is running.";
  return `Error: ${code}`;
}

async function flushBuffer(): Promise<void> {
  if (!hasBufferedRecords()) return;

  const settings = await getSettings();
  if (!settings.enabled) return;
  if (!settings.tenantToken.trim()) {
    lastIngestError = "tenant_token_missing";
    return;
  }
  if (!settings.autoshopflowUrl.trim()) {
    lastIngestError = "autoshopflow_url_missing";
    return;
  }

  const records = snapshotAndClearBuffer();
  const endpoint = new URL("/api/shopboss/ingest", settings.autoshopflowUrl).toString();

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${settings.tenantToken}`,
      },
      body: JSON.stringify({
        companyId: settings.companyId,
        extensionVersion: EXTENSION_VERSION,
        records,
        enabledResources: ["appointments", "customers", "employees", "repairOrders", "vehicles", "techActivities"],
      }),
    });

    if (!res.ok) {
      lastIngestOk = false;
      lastIngestError = `http_${res.status}`;
      console.warn("[AutoShop Flow] ingest failed", res.status, await res.text().catch(() => ""));
      return;
    }

    lastIngestAt = new Date().toISOString();
    lastIngestOk = true;
    lastIngestError = null;
  } catch (err) {
    lastIngestOk = false;
    lastIngestError = err instanceof Error ? err.message : "network_error";
    console.warn("[AutoShop Flow] ingest network error", err);
  }
}

// ── V-C3: media proxy pre-fetch ──────────────────────────────────────────────

/** Downloads a Twilio media URL via the AutoShop Flow media proxy and returns
 *  a base64 data URL. Called before dispatching attach_image_to_ro to the
 *  content script so the isolated world doesn't need cross-origin fetch access. */
async function fetchImageAsDataUrl(
  imageUrl: string,
  autoshopflowUrl: string,
  token: string,
): Promise<string | null> {
  try {
    const proxyUrl = new URL("/api/shopboss/media-proxy", autoshopflowUrl);
    proxyUrl.searchParams.set("url", imageUrl);
    const res = await fetch(proxyUrl.toString(), {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") ?? "image/jpeg";
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return `data:${contentType};base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}

// ── Write command polling (V-E1..V-E3) ───────────────────────────────────────

const WRITE_POLL_INTERVAL_MINUTES = 0.5; // 30s — Chrome enforces 1 min minimum in production

async function getActiveShopBossTab(): Promise<chrome.tabs.Tab | null> {
  const tabs = await chrome.tabs.query({ url: ["*://*.shopbosspro.com/*", "*://shopbosspro.com/*"] });
  return tabs.find((t) => t.active) ?? tabs[0] ?? null;
}

async function pollPendingWrites(): Promise<void> {
  const settings = await getSettings();
  if (!settings.enabled || !settings.tenantToken.trim()) return;

  const endpoint = new URL("/api/shopboss/pending-writes", settings.autoshopflowUrl).toString();

  let commands: AsfWriteCommand[];
  try {
    const res = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${settings.tenantToken}` },
    });
    if (!res.ok) return;
    const json = await res.json() as { commands?: AsfWriteCommand[] };
    commands = json.commands ?? [];
  } catch {
    return; // network error — try next interval
  }

  if (commands.length === 0) return;

  const tab = await getActiveShopBossTab();
  if (!tab?.id) {
    console.warn("[AutoShop Flow] pending writes but no active Shop Boss tab");
    return;
  }

  const resultEndpoint = new URL("/api/shopboss/write-result", settings.autoshopflowUrl).toString();

  for (const command of commands) {
    // Expiry check
    if (Date.now() > command.expiresAt) {
      void reportWriteResult(resultEndpoint, settings.tenantToken, {
        commandId: command.commandId, ok: false, message: "command_expired",
      });
      continue;
    }

    // Rate limit check
    const rate = await checkRateLimit();
    if (!rate.allowed) {
      void reportWriteResult(resultEndpoint, settings.tenantToken, {
        commandId: command.commandId, ok: false, message: "rate_limit_exceeded",
      });
      continue;
    }

    // For image intake commands: pre-fetch the image via media proxy and
    // inject imageDataUrl into the payload so the content script can assign
    // it to the file input without needing cross-origin fetch access.
    let dispatchCommand: AsfWriteCommand = command;
    if (command.action === "attach_image_to_ro") {
      const imgUrl = String((command.payload as Record<string, unknown>)?.imageUrl ?? "").trim();
      if (imgUrl) {
        const dataUrl = await fetchImageAsDataUrl(imgUrl, settings.autoshopflowUrl, settings.tenantToken);
        if (dataUrl) {
          dispatchCommand = {
            ...command,
            payload: { ...(command.payload as Record<string, unknown>), imageDataUrl: dataUrl },
          };
        }
      }
    }

    // Dispatch to content script in the Shop Boss tab
    try {
      const result = await chrome.tabs.sendMessage(tab.id, {
        type: "asf-write",
        command: dispatchCommand,
      }) as AsfWriteResult | undefined;

      void reportWriteResult(resultEndpoint, settings.tenantToken, result ?? {
        commandId: command.commandId, ok: false, message: "content_script_no_response",
      });
    } catch (err) {
      void reportWriteResult(resultEndpoint, settings.tenantToken, {
        commandId: command.commandId,
        ok: false,
        message: err instanceof Error ? err.message : "dispatch_error",
      });
    }
  }
}

async function reportWriteResult(
  endpoint: string,
  token: string,
  result: AsfWriteResult,
): Promise<void> {
  try {
    await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(result),
    });
  } catch {
    // network error — result lost, server will re-queue on next poll if not expired
  }
}

// Periodic flush
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "asf-flush") void flushBuffer();
  if (alarm.name === "asf-write-poll") void pollPendingWrites();
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create("asf-flush", { periodInMinutes: INGEST_INTERVAL_MS / 60_000 });
  chrome.alarms.create("asf-write-poll", { periodInMinutes: WRITE_POLL_INTERVAL_MINUTES });
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("asf-flush", { periodInMinutes: INGEST_INTERVAL_MS / 60_000 });
  chrome.alarms.create("asf-write-poll", { periodInMinutes: WRITE_POLL_INTERVAL_MINUTES });
});

// Message handling — content script pushes ingest, popup/options queries status
chrome.runtime.onMessage.addListener((message: ExtensionMessage, _sender, sendResponse) => {
  if (message.type === "ingest") {
    const count = bufferRecords(message.resource, message.records);
    sendResponse({ ok: true, buffered: count });
    return true;
  }
  if (message.type === "get-status") {
    void (async () => {
      const settings = await getSettings();
      sendResponse({
        version: EXTENSION_VERSION,
        enabled: settings.enabled,
        tenantConfigured: Boolean(settings.tenantToken.trim()),
        autoshopflowUrl: settings.autoshopflowUrl,
        companyId: settings.companyId,
        lastIngestAt,
        lastIngestOk,
        lastIngestError,
        lastIngestErrorDescription: lastIngestError ? describeError(lastIngestError) : null,
        bufferCounts: {
          appointments:   buffer.appointments.size,
          customers:      buffer.customers.size,
          employees:      buffer.employees.size,
          repairOrders:   buffer.repairOrders.size,
          vehicles:       buffer.vehicles.size,
          techActivities: buffer.techActivities.size,
        },
      });
    })();
    return true;
  }
  if (message.type === "set-settings") {
    void (async () => {
      await setSettings(message.settings);
      // Clear any cached ingest error so the status badge reflects the fresh
      // settings instead of a stale failure from before the user fixed config.
      lastIngestError = null;
      lastIngestOk = false;
      sendResponse({ ok: true });
    })();
    return true;
  }
  return false;
});

// Allow AutoShop Flow web app to ping us ("is the extension installed?")
chrome.runtime.onMessageExternal.addListener((message, _sender, sendResponse) => {
  if (message?.type === "asf-ping") {
    sendResponse({ ok: true, version: EXTENSION_VERSION });
  }
  return true;
});

export {};
