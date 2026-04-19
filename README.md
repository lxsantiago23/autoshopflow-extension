# AutoShop Flow — Shop Boss Bridge

Chrome extension (Manifest V3) that bridges a shop owner's authenticated Shop Boss session into [AutoShop Flow](https://autoshopflow.app). TOS-aligned by design — no credentials are stored, no third-party API calls are made on the shop's behalf.

## Why this exists

Shop Boss (a Vehlo company) doesn't currently offer a public partner API. AutoShop Flow needs read access to repair orders, appointments, and customer data to draft AI-assisted outbound messages. Rather than ask owners to hand over API tokens, the extension runs in the owner's own browser and relays the XHR responses that Shop Boss's own UI is already making.

When Vehlo approves AutoShop Flow's Integration Partner Program application, the data-plane work shifts to the official API via `SHOPBOSS_BACKEND=vehlo-partner-api`. The extension stays active, pivoting to in-browser value-adds (side panels, shortcuts, inline tech hints). See [`docs/EXTENSION_POST_VEHLO_ROADMAP.md`](../AutoFlowAI-v0.01/docs/EXTENSION_POST_VEHLO_ROADMAP.md) in the main repo.

## Architecture

```
shopbosspro.com
  └─ content.ts (MAIN world)       ← patches window.fetch + XMLHttpRequest
       └─ window.postMessage →
  └─ content-relay.ts (ISOLATED)   ← forwards to chrome.runtime
       └─ chrome.runtime.sendMessage →
  └─ background.ts (service worker)
       └─ batches every 15s → POST {autoshopflowUrl}/api/shopboss/ingest
```

Auth: owner pastes their AutoShop Flow tenant session token into the Options page. Post-MVP this becomes an OAuth popup.

## Build

```
npm install
npm run build
```

Outputs to `dist/`. Load unpacked in Chrome:

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** → select `dist/`

## Setup

1. Open AutoShop Flow → Settings → Integrations
2. Click **Extension setup token** → copy the token
3. Click the extension icon → **Open settings**
4. Paste the AutoShop Flow URL (`https://autoshopflow.app` or `http://localhost:3000`)
5. Paste the tenant token
6. Click **Save**, then **Test Connection**
7. Visit `app.shopbosspro.com` in the same browser
8. Work as normal — AutoShop Flow ingests in the background

## Manifest permissions

Minimum set:

- `storage` — options + tenant token
- `scripting` — content script injection
- `host_permissions: *://*.shopbosspro.com/*` — XHR interception scope

No `tabs`, no `webRequest`, no `all_urls`.

## License

UNLICENSED — 824 PR Media Holding LLC
