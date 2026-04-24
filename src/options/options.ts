/**
 * AutoShop Flow Extension — Options Page
 * Saves user settings to chrome.storage.sync and exercises the ingest endpoint.
 */

interface StatusResponse {
  version: string;
  enabled: boolean;
  tenantConfigured: boolean;
  autoshopflowUrl: string;
  companyId: string;
  lastIngestAt: string | null;
  lastIngestOk: boolean;
  lastIngestError: string | null;
  lastIngestErrorDescription: string | null;
}

const urlEl = document.getElementById("url") as HTMLInputElement;
const tokenEl = document.getElementById("token") as HTMLInputElement;
const companyEl = document.getElementById("companyId") as HTMLInputElement;
const enabledEl = document.getElementById("enabled") as HTMLInputElement;
const saveBtn = document.getElementById("save") as HTMLButtonElement;
const testBtn = document.getElementById("test") as HTMLButtonElement;
const statusBadge = document.getElementById("statusBadge") as HTMLSpanElement;
const statusDetail = document.getElementById("statusDetail") as HTMLDivElement;
const saveStatusEl = document.getElementById("saveStatus") as HTMLSpanElement;

const STORAGE_LAST_SAVED_KEY = "lastSavedAt";
let saveStatusFadeTimer: number | undefined;

function formatSavedAt(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString();
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? `Saved at ${time}` : `Saved ${d.toLocaleString()}`;
}

function showSaveStatus(text: string, kind: "ok" | "err" = "ok", persist = false): void {
  if (saveStatusFadeTimer !== undefined) {
    clearTimeout(saveStatusFadeTimer);
    saveStatusFadeTimer = undefined;
  }
  saveStatusEl.textContent = text;
  saveStatusEl.classList.remove("ok", "err");
  saveStatusEl.classList.add(kind, "visible");
  if (!persist) {
    saveStatusFadeTimer = window.setTimeout(() => {
      saveStatusEl.classList.remove("visible");
    }, 4000);
  }
}

async function loadLastSavedDisplay(): Promise<void> {
  const { [STORAGE_LAST_SAVED_KEY]: lastSavedAt } = await chrome.storage.sync.get(STORAGE_LAST_SAVED_KEY);
  if (typeof lastSavedAt === "string" && lastSavedAt) {
    showSaveStatus(formatSavedAt(lastSavedAt), "ok", /* persist */ true);
  }
}

function setBadge(kind: "ok" | "warn" | "err", text: string): void {
  statusBadge.className = `badge ${kind}`;
  statusBadge.textContent = text;
}

async function loadSettings(): Promise<void> {
  const s = await chrome.storage.sync.get({
    autoshopflowUrl: "https://autoshopflow.app",
    tenantToken: "",
    companyId: "",
    enabled: true,
  });
  urlEl.value = s.autoshopflowUrl;
  tokenEl.value = s.tenantToken;
  companyEl.value = s.companyId;
  enabledEl.checked = s.enabled;
  await refreshStatus();
}

async function refreshStatus(): Promise<void> {
  const res: StatusResponse = await chrome.runtime.sendMessage({ type: "get-status" });
  if (!res.tenantConfigured) {
    setBadge("warn", "Not configured");
    statusDetail.textContent = "Paste your tenant token and save to start ingesting.";
    return;
  }
  if (res.lastIngestAt && res.lastIngestOk) {
    setBadge("ok", "Connected");
    statusDetail.textContent = `Last ingest: ${new Date(res.lastIngestAt).toLocaleString()} — v${res.version}`;
    return;
  }
  if (res.lastIngestError) {
    setBadge("err", "Error");
    statusDetail.textContent = res.lastIngestErrorDescription ?? `Error: ${res.lastIngestError}`;
    return;
  }
  setBadge("warn", "Waiting");
  statusDetail.textContent = "Configured — navigate to Customers or WIP in Shop Boss to start ingest.";
}

saveBtn.addEventListener("click", async () => {
  saveBtn.disabled = true;
  showSaveStatus("Saving…", "ok");
  try {
    await chrome.runtime.sendMessage({
      type: "set-settings",
      settings: {
        autoshopflowUrl: urlEl.value.trim(),
        tenantToken: tokenEl.value.trim(),
        companyId: companyEl.value.trim(),
        enabled: enabledEl.checked,
      },
    });
    const savedAt = new Date().toISOString();
    await chrome.storage.sync.set({ [STORAGE_LAST_SAVED_KEY]: savedAt });
    showSaveStatus(formatSavedAt(savedAt), "ok", /* persist */ true);
    await refreshStatus();
  } catch (err) {
    showSaveStatus(err instanceof Error ? `Save failed: ${err.message}` : "Save failed", "err");
  } finally {
    saveBtn.disabled = false;
  }
});

testBtn.addEventListener("click", async () => {
  testBtn.disabled = true;
  setBadge("warn", "Testing");
  statusDetail.textContent = "Posting empty ingest to verify auth...";
  try {
    const url = new URL("/api/shopboss/ingest", urlEl.value.trim()).toString();
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenEl.value.trim()}` },
      body: JSON.stringify({ companyId: companyEl.value.trim(), records: {}, enabledResources: [] }),
    });
    if (res.ok) {
      setBadge("ok", "Connected");
      statusDetail.textContent = "Auth OK. Visit shopbosspro.com in this browser to start ingest.";
    } else {
      setBadge("err", `HTTP ${res.status}`);
      statusDetail.textContent = await res.text().catch(() => "Test failed.");
    }
  } catch (err) {
    setBadge("err", "Network error");
    statusDetail.textContent = err instanceof Error ? err.message : "Unknown error";
  } finally {
    testBtn.disabled = false;
  }
});

void loadSettings();
void loadLastSavedDisplay();

export {};
