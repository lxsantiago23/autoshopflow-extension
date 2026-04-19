/**
 * AutoShop Flow Extension — Popup
 * Tiny status dashboard. Read-only — actual configuration is on the Options page.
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
  bufferCounts: Record<"appointments" | "customers" | "employees" | "repairOrders" | "vehicles", number>;
}

const statusBadge = document.getElementById("statusBadge") as HTMLSpanElement;
const versionEl = document.getElementById("version") as HTMLSpanElement;
const lastIngestEl = document.getElementById("lastIngest") as HTMLSpanElement;
const bufferedEl = document.getElementById("buffered") as HTMLSpanElement;
const urlEl = document.getElementById("url") as HTMLSpanElement;
const openOptions = document.getElementById("openOptions") as HTMLAnchorElement;

function setBadge(kind: "ok" | "warn" | "err", text: string): void {
  statusBadge.className = `badge ${kind}`;
  statusBadge.textContent = text;
}

function formatIngest(ts: string | null): string {
  if (!ts) return "never";
  const d = new Date(ts);
  const mins = Math.round((Date.now() - d.getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  return d.toLocaleString();
}

async function render(): Promise<void> {
  const res: StatusResponse = await chrome.runtime.sendMessage({ type: "get-status" });
  versionEl.textContent = `v${res.version}`;
  lastIngestEl.textContent = formatIngest(res.lastIngestAt);
  const buffered = Object.values(res.bufferCounts).reduce((a, b) => a + b, 0);
  bufferedEl.textContent = String(buffered);
  urlEl.textContent = res.autoshopflowUrl.replace(/^https?:\/\//, "").slice(0, 32);

  if (!res.tenantConfigured) {
    setBadge("warn", "Not configured");
  } else if (res.lastIngestError) {
    setBadge("err", "Error");
  } else if (res.lastIngestOk) {
    setBadge("ok", "Connected");
  } else {
    setBadge("warn", "Waiting");
  }
}

openOptions.addEventListener("click", (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

void render();

export {};
