/**
 * AutoShop Flow detection marker.
 * Runs only on autoshopflow.app + localhost:3000. Sets a data attribute on
 * <html> so the web app's onboarding flow can detect the extension without
 * needing a hardcoded extension ID or external-message handshake.
 */

const version = chrome.runtime.getManifest().version;
document.documentElement.setAttribute("data-asf-extension", version);
document.documentElement.setAttribute("data-asf-extension-installed", "true");

export {};
