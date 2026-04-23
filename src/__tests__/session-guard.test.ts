/**
 * V-E4 — Session guard refusal contract
 *
 * Verifies isShopBossLoggedIn() returns false on logged-out tabs and true on
 * authenticated pages so the content-relay write gate behaves correctly.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { isShopBossLoggedIn } from "../shopboss-actions";

function setUrl(path: string) {
  window.history.replaceState({}, "", path);
}

function addElement(html: string): Element {
  const el = document.createElement("div");
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
  setUrl("/dashboard");
});

describe("isShopBossLoggedIn — logged-out detection", () => {
  it("returns false when URL contains 'login'", () => {
    setUrl("/login");
    expect(isShopBossLoggedIn()).toBe(false);
  });

  it("returns false when URL contains 'signin'", () => {
    setUrl("/signin?next=/dashboard");
    expect(isShopBossLoggedIn()).toBe(false);
  });

  it("returns false when URL contains 'sign-in'", () => {
    setUrl("/sign-in");
    expect(isShopBossLoggedIn()).toBe(false);
  });

  it("returns false when a password input is visible", () => {
    addElement('<input type="password" name="pass" />');
    expect(isShopBossLoggedIn()).toBe(false);
  });
});

describe("isShopBossLoggedIn — authenticated detection", () => {
  it("returns true when #user-nav is present", () => {
    addElement('<nav id="user-nav"><span>John</span></nav>');
    expect(isShopBossLoggedIn()).toBe(true);
  });

  it("returns true when #navbar is present", () => {
    addElement('<div id="navbar">ShopBoss</div>');
    expect(isShopBossLoggedIn()).toBe(true);
  });

  it("returns true when element with class containing 'navbar' is present", () => {
    addElement('<header class="top-navbar">ShopBoss</header>');
    expect(isShopBossLoggedIn()).toBe(true);
  });

  it("returns true when #shopname is present", () => {
    addElement('<span id="shopname">Garfield Auto</span>');
    expect(isShopBossLoggedIn()).toBe(true);
  });
});

describe("isShopBossLoggedIn — ambiguous page (no nav, no password)", () => {
  it("returns false when page has no auth signals", () => {
    addElement("<main><p>Loading…</p></main>");
    expect(isShopBossLoggedIn()).toBe(false);
  });
});
