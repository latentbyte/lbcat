import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BROWSER_CONTROL_CONNECTED_BROWSER_KEY,
  BROWSER_CONTROL_IDENTITY_OVERRIDE_KEY,
  browserAppNameFromBrowserName,
  browserIdentityFromUserAgent,
  browserNameFromConnectionId,
  detectBrowserControlIdentity,
  getBrowserControlIdentityOverride,
  resolveBrowserControlIdentity,
  setBrowserControlIdentityOverride,
  setConnectedBrowserName,
} from "./identity";

function stubStorage(initial: Record<string, unknown> = {}) {
  const values = { ...initial };
  vi.stubGlobal("chrome", {
    runtime: {},
    storage: {
      local: {
        get: vi.fn((key: string, cb: (result: Record<string, unknown>) => void) => cb({ [key]: values[key] })),
        set: vi.fn((items: Record<string, unknown>, cb: () => void) => {
          Object.assign(values, items);
          cb();
        }),
        remove: vi.fn((key: string, cb: () => void) => {
          delete values[key];
          cb();
        }),
      },
    },
  });
  return values;
}

describe("browser control identity", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("derives common browser names from user agent", () => {
    expect(browserIdentityFromUserAgent("Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36")).toEqual({
      browserName: "chrome",
      appName: "Google Chrome",
    });
    expect(browserIdentityFromUserAgent("Mozilla/5.0 Firefox/123.0")).toEqual({
      browserName: "firefox",
      appName: "Firefox",
    });
  });

  it("derives app names from browser names", () => {
    expect(browserAppNameFromBrowserName("zen")).toBe("Zen");
    expect(browserAppNameFromBrowserName("ardia")).toBe("Ardia");
    expect(browserAppNameFromBrowserName("arc")).toBe("Arc");
    expect(browserAppNameFromBrowserName("comet")).toBe("Comet");
    expect(browserAppNameFromBrowserName("custom-browser")).toBe("custom-browser");
  });

  it("resolves stored browser override before user agent", async () => {
    stubStorage({ [BROWSER_CONTROL_IDENTITY_OVERRIDE_KEY]: { browserName: "zen", appName: "Ignored" } });

    await expect(resolveBrowserControlIdentity("Mozilla/5.0 Firefox/123.0")).resolves.toEqual({
      browserName: "zen",
      appName: "Zen",
    });
  });

  it("cleans empty and legacy app override values when saving", async () => {
    const values = stubStorage();

    await setBrowserControlIdentityOverride({ browserName: " zen " });

    expect(values[BROWSER_CONTROL_IDENTITY_OVERRIDE_KEY]).toEqual({ browserName: "zen" });
    await expect(getBrowserControlIdentityOverride()).resolves.toEqual({ browserName: "zen" });
  });

  it("从守护进程分配的连接 ID 取浏览器名", () => {
    expect(browserNameFromConnectionId("zen-01")).toBe("zen");
    expect(browserNameFromConnectionId("chrome")).toBe("chrome");
    expect(browserNameFromConnectionId("")).toBe("");
  });

  it("Zen 的 UA 与 Firefox 相同时，以 shim 报告的浏览器为准", async () => {
    const values = stubStorage();

    await setConnectedBrowserName("zen");

    expect(values[BROWSER_CONTROL_CONNECTED_BROWSER_KEY]).toBe("zen");
    await expect(detectBrowserControlIdentity("Mozilla/5.0 Firefox/123.0")).resolves.toEqual({
      browserName: "zen",
      appName: "Zen",
    });
    await expect(resolveBrowserControlIdentity("Mozilla/5.0 Firefox/123.0")).resolves.toEqual({
      browserName: "zen",
      appName: "Zen",
    });
  });

  it("Arc 的 UA 与 Chrome 相同时，以 shim 报告的浏览器为准", async () => {
    stubStorage();

    await setConnectedBrowserName("arc");

    await expect(detectBrowserControlIdentity("Mozilla/5.0 Chrome/159.0.0.0 Safari/537.36")).resolves.toEqual({
      browserName: "arc",
      appName: "Arc",
    });
  });

  it("手动覆盖优先于 shim 报告的浏览器", async () => {
    stubStorage({
      [BROWSER_CONTROL_CONNECTED_BROWSER_KEY]: "zen",
      [BROWSER_CONTROL_IDENTITY_OVERRIDE_KEY]: { browserName: "floorp" },
    });

    await expect(resolveBrowserControlIdentity("Mozilla/5.0 Firefox/123.0")).resolves.toEqual({
      browserName: "floorp",
      appName: "Floorp",
    });
  });

  it("未连接过 shim 时退回 UA 检测", async () => {
    stubStorage();

    await expect(resolveBrowserControlIdentity("Mozilla/5.0 Firefox/123.0")).resolves.toEqual({
      browserName: "firefox",
      appName: "Firefox",
    });
  });
});
