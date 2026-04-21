/**
 * AutoShop Flow Extension — Content Relay (isolated world)
 *
 * Two responsibilities:
 * 1. READ path — relay XHR captures from MAIN world → background worker.
 * 2. WRITE path — receive write commands from background → execute DOM actions.
 *
 * Runs in ISOLATED world: has chrome.runtime + full document access.
 */

import { isShopBossLoggedIn, createRO, attachImageToRO, bookSlot } from "./shopboss-actions.ts";

// ── READ path: relay ingest messages from MAIN world ─────────────────────────

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const data = event.data as AsfMessage | undefined;
  if (!data || data.__asf !== true) return;
  if (!Array.isArray(data.records) || data.records.length === 0) return;

  try {
    chrome.runtime.sendMessage({ type: "ingest", resource: data.resource, records: data.records });
  } catch (err) {
    console.debug("[AutoShop Flow] relay sendMessage failed", err);
  }
});

// ── WRITE path: receive commands from background, execute DOM actions ─────────

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "asf-write") return false;

  const command = message.command as AsfWriteCommand;
  if (!command?.commandId || !command?.action) {
    sendResponse({ commandId: command?.commandId ?? "unknown", ok: false, message: "invalid_command" });
    return true;
  }

  void (async () => {
    if (!isShopBossLoggedIn()) {
      sendResponse({
        commandId: command.commandId,
        ok: false,
        message: "shopboss_session_not_active — user must be logged into Shop Boss",
      });
      return;
    }

    let result;
    switch (command.action) {
      case "create_ro":
        result = await createRO(command.payload);
        break;
      case "attach_image_to_ro":
        result = await attachImageToRO(command.payload);
        break;
      case "book_slot":
        result = await bookSlot(command.payload);
        break;
      default:
        result = { ok: false, message: `unknown_action:${command.action}` };
    }

    sendResponse({
      commandId: command.commandId,
      ok: result.ok,
      message: result.message,
      requiresManualStep: result.requiresManualStep ?? false,
    } satisfies AsfWriteResult);
  })();

  return true; // keep channel open for async response
});
