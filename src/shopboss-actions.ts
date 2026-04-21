/**
 * Shop Boss DOM action implementations — runs in the ISOLATED world content
 * script (has full document access, no MAIN-world patch needed for writes).
 *
 * SELECTOR STRATEGY: Shop Boss is PHP + DataTables. Selectors below are
 * best-effort based on common patterns. Each action logs a console.warn if a
 * selector is not found so the owner can open DevTools and tune them during
 * a live session without code changes.
 *
 * TOS posture: actions replicate what the authenticated user would do manually.
 * All writes are approval-gated server-side before this code is ever called.
 */

export interface ActionResult {
  ok: boolean;
  message: string;
  requiresManualStep?: boolean;
}

// ── Session guard ─────────────────────────────────────────────────────────────

export function isShopBossLoggedIn(): boolean {
  // Logged-out state: URL contains "login", or a password input is visible.
  const url = window.location.href;
  if (/login|signin|sign-in/i.test(url)) return false;
  if (document.querySelector('input[type="password"]')) return false;
  // Positive signal: Shop Boss authenticated pages show a user nav or shop name.
  const hasUserNav =
    Boolean(document.querySelector("#user-nav, .user-nav, #shopname, .shop-name, #navbar")) ||
    Boolean(document.querySelector('[class*="navbar"], [id*="navbar"], [class*="header"]'));
  return hasUserNav;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function fillInput(selector: string, value: string): boolean {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!el) return false;
  const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype, "value",
  )?.set ?? Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
  if (nativeInputValueSetter) {
    nativeInputValueSetter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return true;
}

function clickElement(selector: string): boolean {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return false;
  el.click();
  return true;
}

function waitForSelector(selector: string, timeoutMs = 3000): Promise<Element | null> {
  return new Promise((resolve) => {
    const existing = document.querySelector(selector);
    if (existing) return resolve(existing);
    const observer = new MutationObserver(() => {
      const found = document.querySelector(selector);
      if (found) {
        observer.disconnect();
        resolve(found);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => {
      observer.disconnect();
      resolve(null);
    }, timeoutMs);
  });
}

// ── V-E1: createRO ────────────────────────────────────────────────────────────
//
// Shop Boss "New Work Order" flow (PHP app):
//   1. Click the "New WO" / "Add Work Order" button (typically in top nav or WIP page)
//   2. Fill in customer name / phone, concern/complaint, proposed date, notes
//   3. Submit the form
//
// TUNE THESE SELECTORS during a live Shop Boss session with DevTools open:
//   • New WO button: inspect the "New WO" button in the WIP list header
//   • Customer field: inspect the customer name autocomplete input
//   • Complaint field: inspect the "Customer Concern" / "Complaint" textarea
//   • Submit button: inspect the form's submit/save button
//
export async function createRO(payload: Record<string, unknown>): Promise<ActionResult> {
  const { customerName, phone, concern, proposedDate, notes } = payload as {
    customerName?: string;
    phone?: string;
    concern?: string;
    proposedDate?: string;
    notes?: string;
  };

  // Step 1: open the new RO form
  const NEW_WO_SELECTORS = [
    'a[href*="addro"]',
    'a[href*="add-ro"]',
    'a[href*="newwo"]',
    'a[href*="addworkorder"]',
    'button[id*="new"], button[class*="new-wo"], button[class*="addro"]',
    '.btn-new-wo, #btn-new-ro, #add-ro',
    'a:is([title*="New WO"], [title*="Add Work Order"], [title*="New Work Order"])',
  ];

  let opened = false;
  for (const sel of NEW_WO_SELECTORS) {
    if (clickElement(sel)) { opened = true; break; }
  }

  if (!opened) {
    console.warn("[AutoShop Flow] createRO: New WO button not found — open DevTools and tune NEW_WO_SELECTORS");
    return {
      ok: false,
      message: "new_wo_button_not_found — tune selector in shopboss-actions.ts",
      requiresManualStep: true,
    };
  }

  // Step 2: wait for form to appear
  const form = await waitForSelector(
    '#addROForm, form[action*="addro"], form[action*="newwo"], form[id*="ro"], form[id*="wo"]',
    3000,
  );
  if (!form) {
    return { ok: false, message: "new_ro_form_not_found — tune form selector", requiresManualStep: true };
  }

  // Step 3: fill fields
  const CUSTOMER_SELECTORS = [
    'input[name*="customer"], input[id*="customer"], input[placeholder*="customer" i]',
    '#customer_name, #customername, input[name="cname"]',
  ];
  const COMPLAINT_SELECTORS = [
    'textarea[name*="complaint"], textarea[name*="concern"], textarea[id*="complaint"]',
    '#customer_complaint, #complaint, textarea[name="complaint"]',
  ];
  const PHONE_SELECTORS = [
    'input[name*="phone"], input[type="tel"], input[id*="phone"]',
  ];
  const DATE_SELECTORS = [
    'input[name*="appt"], input[name*="date"], input[type="date"], input[id*="date"]',
  ];
  const NOTES_SELECTORS = [
    'textarea[name*="notes"], textarea[name*="internal"], textarea[id*="notes"]',
  ];

  for (const sel of CUSTOMER_SELECTORS) { if (fillInput(sel, customerName ?? "")) break; }
  for (const sel of PHONE_SELECTORS)    { if (fillInput(sel, phone ?? "")) break; }
  for (const sel of COMPLAINT_SELECTORS){ if (fillInput(sel, concern ?? "")) break; }
  if (proposedDate) {
    for (const sel of DATE_SELECTORS)   { if (fillInput(sel, proposedDate)) break; }
  }
  if (notes) {
    for (const sel of NOTES_SELECTORS)  { if (fillInput(sel, notes)) break; }
  }

  // Step 4: submit
  const SUBMIT_SELECTORS = [
    'button[type="submit"], input[type="submit"]',
    '#save-ro, #submit-ro, .btn-save-ro',
    'button:is([name*="save"], [name*="submit"])',
  ];
  let submitted = false;
  for (const sel of SUBMIT_SELECTORS) { if (clickElement(sel)) { submitted = true; break; } }

  if (!submitted) {
    return { ok: false, message: "ro_form_submit_not_found — tune SUBMIT_SELECTORS", requiresManualStep: true };
  }

  return { ok: true, message: `RO created: ${customerName ?? "unknown"} — ${concern ?? "no concern"}` };
}

// ── V-E2: attachImageToRO ─────────────────────────────────────────────────────
//
// Flow: find the RO → open its detail page → find media/files tab → upload image
//
// TUNE: inspect the RO detail page "Files" or "Photos" tab in DevTools.
//
export async function attachImageToRO(payload: Record<string, unknown>): Promise<ActionResult> {
  const { orderNumber, imageUrl, imageDataUrl, filename } = payload as {
    orderNumber?: string;
    imageUrl?: string;
    imageDataUrl?: string; // base64 data URL pre-fetched by background via media proxy (V-C3)
    filename?: string;
  };

  if (!imageUrl && !imageDataUrl) return { ok: false, message: "imageUrl_missing" };

  // Step 1: try to find RO search input and navigate to the RO
  const SEARCH_SELECTORS = [
    '#wipsearch, input[id*="wipsearch"], input[name*="wipsearch"]',
    'input[placeholder*="RO" i], input[placeholder*="search" i]',
    '#rosearch, input[id*="search"]',
  ];
  let searched = false;
  for (const sel of SEARCH_SELECTORS) {
    if (fillInput(sel, orderNumber ?? "")) {
      searched = true;
      // Trigger search
      const el = document.querySelector<HTMLElement>(sel);
      el?.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter" }));
      break;
    }
  }

  if (!searched) {
    console.warn("[AutoShop Flow] attachImageToRO: RO search input not found — tune SEARCH_SELECTORS");
    return { ok: false, message: "ro_search_not_found — tune selector", requiresManualStep: true };
  }

  // Step 2: wait for RO row to appear and click it
  await new Promise((r) => setTimeout(r, 800));
  const RO_ROW_SELECTORS = [
    `td:contains("${orderNumber}"), tr[data-ro="${orderNumber}"]`,
    `.ro-row[data-order="${orderNumber}"]`,
    `a[href*="${orderNumber}"]`,
  ];
  let opened = false;
  for (const sel of RO_ROW_SELECTORS) {
    if (clickElement(sel)) { opened = true; break; }
  }
  if (!opened) {
    // Try clicking the first result row in the WIP table
    opened = clickElement("#wiptable tbody tr:first-child td:first-child, .dataTables_wrapper tbody tr:first-child");
  }

  if (!opened) {
    return { ok: false, message: `ro_row_not_found:${orderNumber} — tune RO_ROW_SELECTORS`, requiresManualStep: true };
  }

  // Step 3: wait for RO detail page, find Files/Photos tab
  const mediaTab = await waitForSelector(
    'a[href*="files"], a[href*="photos"], a[href*="media"], li:has(a[href*="files"]), [role="tab"]:is([aria-label*="file" i], [aria-label*="photo" i])',
    3000,
  );
  if (mediaTab) {
    (mediaTab as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 500));
  }

  // Step 4: assign image to file input via DataTransfer
  const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!fileInput) {
    return {
      ok: false,
      message: `file_input_not_found — navigate to RO ${orderNumber} Files tab and tune selector`,
      requiresManualStep: true,
    };
  }

  if (!imageDataUrl) {
    // Background did not inject imageDataUrl (proxy unavailable or creds missing).
    return {
      ok: false,
      message: `media_proxy_pending — file input found on RO ${orderNumber}; ensure TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN are set`,
      requiresManualStep: true,
    };
  }

  try {
    const [header, base64] = imageDataUrl.split(",");
    const mimeMatch = header?.match(/data:([^;]+);/);
    const mime = mimeMatch?.[1] ?? "image/jpeg";
    const ext = mime.split("/")[1] ?? "jpg";
    const binary = atob(base64 ?? "");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

    const file = new File([new Blob([bytes], { type: mime })], filename ?? `ro-image-${Date.now()}.${ext}`, { type: mime });
    const dt = new DataTransfer();
    dt.items.add(file);
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));

    // Attempt to trigger upload/save button
    const UPLOAD_SAVE_SELECTORS = ['button[type="submit"]', '#save-files, .btn-upload, button[name*="upload"]'];
    for (const sel of UPLOAD_SAVE_SELECTORS) { if (clickElement(sel)) break; }

    return { ok: true, message: `Image attached to RO ${orderNumber ?? "unknown"}: ${file.name}` };
  } catch (err) {
    return {
      ok: false,
      message: `image_attach_failed: ${err instanceof Error ? err.message : String(err)}`,
      requiresManualStep: true,
    };
  }
}

// ── V-E3: bookSlot ────────────────────────────────────────────────────────────
//
// Flow: find the RO (by roId or orderNumber) → fill appointment date/time field → save
//
// TUNE: inspect the RO detail page appointment date field in DevTools.
//
export async function bookSlot(payload: Record<string, unknown>): Promise<ActionResult> {
  const { roId, orderNumber, proposedDate, proposedTime } = payload as {
    roId?: string;
    orderNumber?: string;
    proposedDate?: string;
    proposedTime?: string;
  };

  if (!proposedDate) return { ok: false, message: "proposedDate_missing" };

  // If we're already on the RO detail page (roId in URL), set date directly.
  const onRoPage = roId ? window.location.href.includes(roId) : false;

  if (!onRoPage && orderNumber) {
    // Navigate to RO first (same as attachImageToRO step 1-2)
    const SEARCH_SELECTORS = [
      '#wipsearch, input[id*="wipsearch"]',
      'input[placeholder*="RO" i]',
    ];
    for (const sel of SEARCH_SELECTORS) {
      if (fillInput(sel, orderNumber)) {
        const el = document.querySelector<HTMLElement>(sel);
        el?.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter" }));
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 800));
    clickElement("#wiptable tbody tr:first-child td:first-child, .dataTables_wrapper tbody tr:first-child");
    await new Promise((r) => setTimeout(r, 500));
  }

  const APPT_DATE_SELECTORS = [
    'input[name*="appt_date"], input[name*="appointment_date"], input[id*="appt"]',
    'input[type="date"], input[class*="datepicker"]',
    '#appointment-date, #appt-date',
  ];
  const APPT_TIME_SELECTORS = [
    'input[name*="appt_time"], input[name*="appointment_time"], select[name*="time"]',
    '#appointment-time, #appt-time',
  ];

  let dateSet = false;
  for (const sel of APPT_DATE_SELECTORS) {
    if (fillInput(sel, proposedDate)) { dateSet = true; break; }
  }

  if (!dateSet) {
    return { ok: false, message: "appt_date_field_not_found — tune APPT_DATE_SELECTORS", requiresManualStep: true };
  }

  if (proposedTime) {
    for (const sel of APPT_TIME_SELECTORS) {
      if (fillInput(sel, proposedTime)) break;
    }
  }

  // Save
  const SAVE_SELECTORS = [
    'button[type="submit"], input[type="submit"]',
    '#save-ro, .btn-save, button[name*="save"]',
  ];
  for (const sel of SAVE_SELECTORS) { if (clickElement(sel)) break; }

  return { ok: true, message: `Appointment set: RO ${orderNumber ?? roId ?? "unknown"} → ${proposedDate} ${proposedTime ?? ""}` };
}
