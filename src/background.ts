/**
 * AutoShop Flow Extension — Background Service Worker (MV3)
 *
 * Responsibilities:
 *   1. Receive captured Shop Boss XHR payloads from content.ts
 *   2. Buffer records by resource type
 *   3. Batch-POST to {autoshopflowUrl}/api/shopboss/ingest every INGEST_INTERVAL_MS
 *   4. Accept tenant session token from options page / external messaging
 *   5. Heartbeat every HEARTBEAT_INTERVAL_MS to /api/shopboss/status
 */

type ShopbossResourceKey = "appointments" | "customers" | "employees" | "repairOrders" | "vehicles";

interface StoredSettings {
  autoshopflowUrl: string;
  tenantToken: string;
  companyId: string;
  enabled: boolean;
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

type ExtensionMessage = IngestMessage | GetStatusMessage | SetSettingsMessage;

const INGEST_INTERVAL_MS = 15_000;     // batch every 15s
const EXTENSION_VERSION = chrome.runtime.getManifest().version;

const DEFAULTS: StoredSettings = {
  autoshopflowUrl: "https://autoshopflow.app",
  tenantToken: "",
  companyId: "",
  enabled: true,
};

// In-memory buffer — resets on flush
const buffer: Record<ShopbossResourceKey, unknown[]> = {
  appointments: [],
  customers: [],
  employees: [],
  repairOrders: [],
  vehicles: [],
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

function hasBufferedRecords(): boolean {
  return Object.values(buffer).some((list) => list.length > 0);
}

function snapshotAndClearBuffer(): Record<ShopbossResourceKey, unknown[]> {
  const snapshot: Record<ShopbossResourceKey, unknown[]> = {
    appointments: [...buffer.appointments],
    customers: [...buffer.customers],
    employees: [...buffer.employees],
    repairOrders: [...buffer.repairOrders],
    vehicles: [...buffer.vehicles],
  };
  buffer.appointments = [];
  buffer.customers = [];
  buffer.employees = [];
  buffer.repairOrders = [];
  buffer.vehicles = [];
  return snapshot;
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
        enabledResources: ["appointments", "customers", "employees", "repairOrders", "vehicles"],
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

// Periodic flush
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "asf-flush") void flushBuffer();
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create("asf-flush", { periodInMinutes: INGEST_INTERVAL_MS / 60_000 });
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("asf-flush", { periodInMinutes: INGEST_INTERVAL_MS / 60_000 });
});

// Message handling — content script pushes ingest, popup/options queries status
chrome.runtime.onMessage.addListener((message: ExtensionMessage, _sender, sendResponse) => {
  if (message.type === "ingest") {
    buffer[message.resource].push(...message.records);
    sendResponse({ ok: true, buffered: buffer[message.resource].length });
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
        bufferCounts: {
          appointments: buffer.appointments.length,
          customers: buffer.customers.length,
          employees: buffer.employees.length,
          repairOrders: buffer.repairOrders.length,
          vehicles: buffer.vehicles.length,
        },
      });
    })();
    return true;
  }
  if (message.type === "set-settings") {
    void (async () => {
      await setSettings(message.settings);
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
