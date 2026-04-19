/**
 * AutoShop Flow Extension — Content Relay (isolated world)
 *
 * Runs alongside content.ts (which runs in MAIN world so it can patch
 * window.fetch / XMLHttpRequest). MAIN world cannot reach chrome.runtime,
 * so it posts messages via window.postMessage; this relay forwards them
 * to the background worker.
 */

type ShopbossResourceKey = "appointments" | "customers" | "employees" | "repairOrders" | "vehicles";

interface AsfMessage {
  __asf: true;
  resource: ShopbossResourceKey;
  records: unknown[];
}

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const data = event.data as AsfMessage | undefined;
  if (!data || data.__asf !== true) return;
  if (!Array.isArray(data.records) || data.records.length === 0) return;

  try {
    chrome.runtime.sendMessage({ type: "ingest", resource: data.resource, records: data.records });
  } catch (err) {
    // Extension might be reloaded — ignore
    console.debug("[AutoShop Flow] relay sendMessage failed", err);
  }
});

export {};
