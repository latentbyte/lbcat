export const BROWSER_CONTROL_IDENTITY_OVERRIDE_KEY = "browserControl.identityOverride";
// shim 按父进程识别的浏览器名；Zen 等 Firefox 分支的 UA 与 Firefox 无法区分
export const BROWSER_CONTROL_CONNECTED_BROWSER_KEY = "browserControl.connectedBrowser";

export type BrowserControlIdentity = {
  browserName: string;
  appName: string;
};

export type BrowserControlIdentityOverride = Partial<Pick<BrowserControlIdentity, "browserName">>;

export function browserAppNameFromBrowserName(browserName: string): string {
  switch (browserName.toLowerCase()) {
    case "chrome":
      return "Google Chrome";
    case "chromium":
      return "Chromium";
    case "firefox":
      return "Firefox";
    case "brave":
      return "Brave Browser";
    case "edge":
      return "Microsoft Edge";
    case "opera":
      return "Opera";
    case "vivaldi":
      return "Vivaldi";
    case "zen":
      return "Zen";
    case "ardia":
      return "Ardia";
    case "arc":
      return "Arc";
    case "comet":
      return "Comet";
    case "waterfox":
      return "Waterfox";
    case "librewolf":
      return "LibreWolf";
    case "floorp":
      return "Floorp";
    case "unknown":
      return "Unknown Browser";
    default:
      return browserName;
  }
}

export function browserIdentityFromUserAgent(userAgent = navigator.userAgent): BrowserControlIdentity {
  if (userAgent.includes("Edg/")) return { browserName: "edge", appName: browserAppNameFromBrowserName("edge") };
  if (userAgent.includes("Firefox/"))
    return { browserName: "firefox", appName: browserAppNameFromBrowserName("firefox") };
  if (userAgent.includes("OPR/") || userAgent.includes("Opera/")) {
    return { browserName: "opera", appName: browserAppNameFromBrowserName("opera") };
  }
  if (userAgent.includes("Vivaldi/"))
    return { browserName: "vivaldi", appName: browserAppNameFromBrowserName("vivaldi") };
  if (userAgent.includes("Chromium/"))
    return { browserName: "chromium", appName: browserAppNameFromBrowserName("chromium") };
  if (userAgent.includes("Chrome/")) return { browserName: "chrome", appName: browserAppNameFromBrowserName("chrome") };
  return { browserName: "unknown", appName: browserAppNameFromBrowserName("unknown") };
}

function cleanIdentityOverride(value: unknown): BrowserControlIdentityOverride {
  if (!value || typeof value !== "object") return {};
  const raw = value as Record<string, unknown>;
  const browserName = typeof raw.browserName === "string" ? raw.browserName.trim() : "";
  return {
    ...(browserName ? { browserName } : {}),
  };
}

function storageLocal(): chrome.storage.StorageArea | null {
  return globalThis.chrome?.storage?.local ?? null;
}

function getStored(key: string): Promise<unknown> {
  const storage = storageLocal();
  if (!storage) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    storage.get(key, (result) => {
      const lastError = chrome.runtime?.lastError;
      if (lastError) {
        console.error("chrome.runtime.lastError in browser-control identity get:", lastError.message);
        resolve(undefined);
        return;
      }
      resolve(result?.[key]);
    });
  });
}

function setStored(key: string, value: unknown): Promise<void> {
  const storage = storageLocal();
  if (!storage) return Promise.resolve();
  return new Promise((resolve, reject) => {
    storage.set({ [key]: value }, () => {
      const lastError = chrome.runtime?.lastError;
      if (lastError) {
        reject(new Error(lastError.message));
        return;
      }
      resolve();
    });
  });
}

export async function getBrowserControlIdentityOverride(): Promise<BrowserControlIdentityOverride> {
  return cleanIdentityOverride(await getStored(BROWSER_CONTROL_IDENTITY_OVERRIDE_KEY));
}

export async function setBrowserControlIdentityOverride(override: BrowserControlIdentityOverride): Promise<void> {
  await setStored(BROWSER_CONTROL_IDENTITY_OVERRIDE_KEY, cleanIdentityOverride(override));
}

// 守护进程分配的连接 ID 形如 "zen-01"，与 bctl 的 BrowserNameFromID 一致
export function browserNameFromConnectionId(connId: string): string {
  return connId.split("-", 1)[0];
}

export async function setConnectedBrowserName(browserName: string): Promise<void> {
  await setStored(BROWSER_CONTROL_CONNECTED_BROWSER_KEY, browserName);
}

// 不含手动覆盖的检测结果：shim 报告过的浏览器优先，否则看 UA
export async function detectBrowserControlIdentity(userAgent = navigator.userAgent): Promise<BrowserControlIdentity> {
  const connected = await getStored(BROWSER_CONTROL_CONNECTED_BROWSER_KEY);
  if (typeof connected === "string" && connected && connected !== "unknown") {
    return { browserName: connected, appName: browserAppNameFromBrowserName(connected) };
  }
  return browserIdentityFromUserAgent(userAgent);
}

export async function clearBrowserControlIdentityOverride(): Promise<void> {
  const storage = storageLocal();
  if (!storage) return;
  return new Promise((resolve, reject) => {
    storage.remove(BROWSER_CONTROL_IDENTITY_OVERRIDE_KEY, () => {
      const lastError = chrome.runtime?.lastError;
      if (lastError) {
        reject(new Error(lastError.message));
        return;
      }
      resolve();
    });
  });
}

export async function resolveBrowserControlIdentity(userAgent = navigator.userAgent): Promise<BrowserControlIdentity> {
  const override = await getBrowserControlIdentityOverride();
  if (override.browserName) {
    return { browserName: override.browserName, appName: browserAppNameFromBrowserName(override.browserName) };
  }
  return detectBrowserControlIdentity(userAgent);
}
