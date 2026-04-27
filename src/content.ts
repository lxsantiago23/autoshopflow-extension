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
  /** "json" (default): parse response as DataTables JSON. "html": parse response
   *  body as HTML and pull appointment-shaped chunks via DOM/regex. */
  readonly format?: "json" | "html";
}

// ShopBoss v2 uses PHP+DataTables AJAX, not REST endpoints.
// Patterns discovered by inspecting Network tab on live ShopBoss pages.
const ENDPOINT_RULES: readonly EndpointRule[] = [
  // Appointment Calendar — calendardata.php returns a top-level JSON array
  // even though its Content-Type header says text/html. extractRecords()
  // handles top-level arrays.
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
  // Tech Activities — popover shown on first WIP login. Real endpoint not yet
  // confirmed; permissive pattern catches any techactivity/techstory/wip-activity
  // PHP endpoint. Format=html because the response is the HTML row markup the
  // popover renders. Tightens once we capture the first real URL via ?asfDebug=1.
  { resource: "techActivities", pattern: /techactivit(?:y|ies)|techstor(?:y|ies)|wip[\-_]?activit/i, format: "html" },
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

interface EndpointMatch {
  resource: ShopbossResourceKey;
  format: "json" | "html";
}

function matchEndpoint(url: string): EndpointMatch | null {
  for (const rule of ENDPOINT_RULES) {
    if (rule.pattern.test(url)) {
      return { resource: rule.resource, format: rule.format ?? "json" };
    }
  }
  if (ASF_DEBUG && /\.php(\?|$)/.test(url)) {
    console.log("[AutoShop Flow][debug] unmatched XHR:", url);
  }
  return null;
}

/** Parse the calendardata.php HTML response into appointment-shaped records.
 *  ShopBoss renders one block per appointment containing time-range text, a
 *  customer name (often comma-separated LAST,FIRST), a CELL: phone label, and
 *  vehicle info on a separate line. We harvest those four fields per block. */
function parseAppointmentsFromHtml(html: string): unknown[] {
  if (ASF_DEBUG) {
    const head = html.slice(0, 600).replace(/\s+/g, " ").trim();
    console.log(`[AutoShop Flow][debug] calendardata.php response head (${html.length} bytes total):`, head);
  }
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(html, "text/html");
  } catch {
    return [];
  }

  const records: Array<Record<string, string>> = [];
  // Heuristic: any element whose text contains a "CELL:" or "(NNN) NNN-NNNN"
  // phone is almost certainly an appointment block. Walk those, collect the
  // surrounding block context.
  const PHONE_RE = /\((\d{3})\)\s*(\d{3})-(\d{4})/;
  const TIME_RE = /(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/;

  // Try anchors first (FullCalendar/scheduler libs commonly use <a class="fc-event">),
  // then fall back to any element containing CELL:.
  const candidates = new Set<Element>();
  doc.querySelectorAll("a, td, div").forEach((el) => {
    const text = el.textContent ?? "";
    if (PHONE_RE.test(text) || /CELL\s*:/i.test(text)) candidates.add(el);
  });

  for (const el of candidates) {
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    const phone = text.match(PHONE_RE);
    const time = text.match(TIME_RE);
    if (!phone) continue;

    // Customer name: usually LAST,FIRST in caps before the CELL marker.
    const beforePhone = text.split(/CELL\s*:/i)[0] ?? "";
    const nameMatch = beforePhone.match(/([A-Z][A-Z'\- ]+,\s*[A-Z][A-Z'\- ]+)/);

    // Vehicle: a "YYYY MAKE MODEL ..." pattern after the phone number.
    const afterPhone = text.split(phone[0])[1] ?? "";
    const vehicleMatch = afterPhone.match(/((?:19|20)\d{2}\s+[A-Z][A-Z0-9]+(?:\s+[A-Z0-9-]+)+)/);

    records.push({
      id: `${nameMatch?.[1] ?? phone[0]}|${time?.[0] ?? ""}`.replace(/\s+/g, "_"),
      customer_name: nameMatch?.[1]?.trim() ?? "",
      phone: phone[0],
      vehicle_name: vehicleMatch?.[1]?.trim() ?? "",
      time: time?.[0] ?? "",
      // Try to detect the day column header by walking up to nearest <td>/<th>
      // ancestor and reading any sibling header — best-effort.
      schedule_date: findDateHeader(el),
    });
  }

  // Dedup by id
  const seen = new Set<string>();
  const unique = records.filter((r) => {
    if (seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });

  if (ASF_DEBUG) {
    console.log(`[AutoShop Flow][debug] parsed ${unique.length} appointments from HTML (${records.length} raw)`);
  }
  return unique;
}

/** Parse the ShopBoss tech-activity feed (popover shown on first WIP login).
 *  Each entry looks like: "04/27/2026 11:26:12 AM - Tech story updated on RO 7280".
 *  We tokenize line-by-line to avoid being coupled to any specific DOM shape —
 *  the same regex works whether the response is full HTML or a JSON-wrapped
 *  string blob. */
function parseTechActivitiesFromHtml(html: string): unknown[] {
  if (ASF_DEBUG) {
    console.log(`[AutoShop Flow][debug] tech-activity response head (${html.length} bytes):`, html.slice(0, 400).replace(/\s+/g, " ").trim());
  }
  // Strip tags so the line-regex sees plain text. Keep newlines from <br> and
  // block-level closers so multi-row responses still split cleanly.
  const text = html
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(tr|li|p|div)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");

  // Pattern: MM/DD/YYYY HH:MM:SS [AM|PM] - <summary> on RO <number>
  const ENTRY_RE = /(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(\d{1,2}:\d{2}:\d{2})\s*(AM|PM)?\s*[-–]\s*(.+?)\s+on\s+RO\s*#?(\d+)/gi;

  const records: Array<Record<string, string>> = [];
  for (const m of text.matchAll(ENTRY_RE)) {
    const datePart = m[1];
    const timePart = m[2];
    const meridiem = m[3] ?? "";
    const summary = (m[4] ?? "").trim();
    const ro = m[5] ?? "";

    // Normalize to ISO-ish for client-side sort/group.
    const [mm, dd, yyRaw] = datePart.split("/");
    const yyyy = yyRaw.length === 2 ? "20" + yyRaw : yyRaw;
    let [hh, min, ss] = timePart.split(":");
    if (meridiem.toUpperCase() === "PM" && hh !== "12") hh = String(Number(hh) + 12);
    if (meridiem.toUpperCase() === "AM" && hh === "12") hh = "00";
    const isoLocal = `${yyyy}-${mm.padStart(2,"0")}-${dd.padStart(2,"0")}T${hh.padStart(2,"0")}:${min}:${ss}`;

    const id = `${isoLocal}|${ro}|${summary}`.replace(/\s+/g, "_");
    records.push({
      id,
      timestamp: isoLocal,
      ro_number: ro,
      summary,
      raw_text: m[0].trim(),
    });
  }

  if (ASF_DEBUG) {
    console.log(`[AutoShop Flow][debug] parsed ${records.length} tech activities`);
  }
  return records;
}

function findDateHeader(el: Element): string {
  // Walk up the tree looking for a sibling header containing a date pattern.
  let cur: Element | null = el;
  for (let depth = 0; cur && depth < 6; depth++) {
    const headerSibling = cur.previousElementSibling
      ?? cur.parentElement?.querySelector("th, .day-header");
    const txt = headerSibling?.textContent ?? "";
    const m = txt.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (m) return `${m[3].length === 2 ? "20" + m[3] : m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
    cur = cur.parentElement;
  }
  return "";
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
    const match = matchEndpoint(url);
    if (match && res.ok) {
      const clone = res.clone();
      if (match.format === "html") {
        void clone.text().then((html) => {
          const records = match.resource === "techActivities"
            ? parseTechActivitiesFromHtml(html)
            : parseAppointmentsFromHtml(html);
          postToBackground(match.resource, records);
        }).catch(() => {
          /* ignore */
        });
      } else {
        void clone.json().then((payload) => {
          const records = extractRecords(payload);
          postToBackground(match.resource, records);
        }).catch(() => {
          /* non-JSON response — ignore */
        });
      }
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
  private __asfMatch: EndpointMatch | null = null;

  override open(method: string, url: string | URL, ...rest: unknown[]): void {
    this.__asfUrl = typeof url === "string" ? url : url.toString();
    this.__asfMatch = matchEndpoint(this.__asfUrl);
    // @ts-expect-error — passthrough
    super.open(method, url, ...rest);
  }

  override send(body?: Document | XMLHttpRequestBodyInit | null): void {
    if (this.__asfMatch) {
      this.addEventListener("load", () => {
        if (!(this.status >= 200 && this.status < 300) || typeof this.responseText !== "string") return;
        if (!this.__asfMatch) return;
        if (this.__asfMatch.format === "html") {
          const records = this.__asfMatch.resource === "techActivities"
            ? parseTechActivitiesFromHtml(this.responseText)
            : parseAppointmentsFromHtml(this.responseText);
          postToBackground(this.__asfMatch.resource, records);
        } else {
          try {
            const payload = JSON.parse(this.responseText);
            const records = extractRecords(payload);
            postToBackground(this.__asfMatch.resource, records);
          } catch {
            // not JSON — ignore
          }
        }
      });
    }
    super.send(body ?? null);
  }
}
window.XMLHttpRequest = PatchedXHR as unknown as typeof XMLHttpRequest;
