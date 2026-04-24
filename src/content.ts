/**
 * AutoShop Flow Extension — Content Script (runs on shopbosspro.com)
 *
 * Approach: patch window.fetch + XMLHttpRequest in the MAIN world so we
 * observe the page's own Shop Boss XHR responses without scraping the DOM.
 * Captured records are posted to the background worker which batches + sends
 * them to AutoShop Flow's /api/shopboss/ingest.
 *
 * TOS note: we do not inject requests or impersonate the user. We only
 * observe responses the user's browser is already making inside their
 * authenticated session.
 */

interface EndpointRule {
  readonly resource: ShopbossResourceKey;
  readonly pattern: RegExp;
}

// ShopBoss v2 uses PHP+DataTables AJAX, not REST endpoints.
// Patterns discovered by inspecting Network tab on live ShopBoss pages.
const ENDPOINT_RULES: readonly EndpointRule[] = [
  // Appointment Calendar — calendardata.php returns {data:[...]} DataTables payload
  { resource: "appointments", pattern: /calendardata\.php/ },
  // Customers list — customer-data-json.php returns {data:[...]} DataTables payload
  { resource: "customers",    pattern: /customer-data-json\.php/ },
  // Repair Orders — WIP search (open+closed), History search, Find RO
  // wipsearchclosed.php?shopid=X&sf=<query>&gp=yes fires on every WIP keystroke
  { resource: "repairOrders", pattern: /wipsearchclosed\.php|wipsearch\.php|rosearch\.php|findro\.php|history-data(?:-json)?\.php/ },
  // Employees — schedule employee picker (endpoint TBD)
  { resource: "employees",    pattern: /employee-data(?:-json)?\.php|getemployees\.php/ },
  // Vehicles — vehicle lookup on RO detail (endpoint TBD)
  { resource: "vehicles",     pattern: /vehicle-data(?:-json)?\.php|getvehicles\.php|vehiclesearch\.php/ },
];

// Set ?asfDebug=1 in any Shop Boss URL once to enable verbose XHR logging in
// the page console so we can identify undiscovered endpoints. Persists for the
// session via window.name (survives same-tab navigations, gone on tab close).
const ASF_DEBUG = (() => {
  try {
    if (window.location.search.includes("asfDebug=1")) {
      window.name = (window.name || "") + " __ASF_DEBUG__";
    }
    return (window.name || "").includes("__ASF_DEBUG__");
  } catch {
    return false;
  }
})();

function matchEndpoint(url: string): ShopbossResourceKey | null {
  for (const rule of ENDPOINT_RULES) {
    if (rule.pattern.test(url)) return rule.resource;
  }
  if (ASF_DEBUG && /\.php(\?|$)/.test(url)) {
    console.log("[AutoShop Flow][debug] unmatched XHR:", url);
  }
  return null;
}

function extractRecords(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const candidate = payload as Record<string, unknown>;
  const preferredKeys = ["data", "items", "results", "appointments", "customers", "employees", "vehicles", "repair_orders", "repairOrders"];
  for (const key of preferredKeys) {
    if (Array.isArray(candidate[key])) return candidate[key] as unknown[];
  }
  for (const value of Object.values(candidate)) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

function postToBackground(resource: ShopbossResourceKey, records: unknown[]): void {
  if (records.length === 0) return;
  try {
    // chrome.runtime is only available in the isolated world; in MAIN world
    // we use window.postMessage → isolated-world relay.
    window.postMessage({ __asf: true, resource, records }, window.location.origin);
  } catch (err) {
    // swallow — extension must never break Shop Boss UX
    console.debug("[AutoShop Flow] postMessage failed", err);
  }
}

// ── window.fetch patch ──────────────────────────────────────────────────────
const originalFetch = window.fetch.bind(window);
window.fetch = async function patchedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const res = await originalFetch(input, init);
  try {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const resource = matchEndpoint(url);
    if (resource && res.ok) {
      const clone = res.clone();
      void clone.json().then((payload) => {
        const records = extractRecords(payload);
        postToBackground(resource, records);
      }).catch(() => {
        // Non-JSON response — ignore
      });
    }
  } catch {
    // never break the original fetch
  }
  return res;
};

// ── XMLHttpRequest patch ────────────────────────────────────────────────────
const OriginalXHR = window.XMLHttpRequest;
class PatchedXHR extends OriginalXHR {
  private __asfUrl = "";
  private __asfResource: ShopbossResourceKey | null = null;

  override open(method: string, url: string | URL, ...rest: unknown[]): void {
    this.__asfUrl = typeof url === "string" ? url : url.toString();
    this.__asfResource = matchEndpoint(this.__asfUrl);
    // @ts-expect-error — passthrough
    super.open(method, url, ...rest);
  }

  override send(body?: Document | XMLHttpRequestBodyInit | null): void {
    if (this.__asfResource) {
      this.addEventListener("load", () => {
        try {
          if (this.status >= 200 && this.status < 300 && typeof this.responseText === "string") {
            const payload = JSON.parse(this.responseText);
            const records = extractRecords(payload);
            if (this.__asfResource) postToBackground(this.__asfResource, records);
          }
        } catch {
          // not JSON — ignore
        }
      });
    }
    super.send(body ?? null);
  }
}
window.XMLHttpRequest = PatchedXHR as unknown as typeof XMLHttpRequest;
