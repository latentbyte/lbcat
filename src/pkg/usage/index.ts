import { ExtVersion } from "@App/app/const";
import {
  createUsageTracker,
  USAGE_OPT_IN_KEY,
  type UsageDeps,
  type UsageProduct,
  type UsageTracker,
} from "@Packages/native-usage";

// opt-in anonymous usage counts (analytics ADR 0001): slug lbcat, surface extension.
// app-active once per UTC day on first popup or options use, userscript-installed per new script
export const USAGE_PRODUCT = {
  slug: "lbcat",
  surface: "extension",
  events: ["userscript-installed"],
} as const satisfies UsageProduct<"userscript-installed">;

export type LbcatUsageEvent = (typeof USAGE_PRODUCT.events)[number];

const DATA_COLLECTION = { data_collection: ["technicalAndInteraction"] } as const;

// the slice of the permissions API used here. data_collection is firefox-only and the chrome
// types do not know it
interface DataCollectionPermissions {
  contains(p: typeof DATA_COLLECTION): Promise<boolean>;
  request(p: typeof DATA_COLLECTION): Promise<boolean>;
  remove(p: typeof DATA_COLLECTION): Promise<boolean>;
}

function dataCollectionPermissions(): DataCollectionPermissions | undefined {
  return chrome.permissions as unknown as DataCollectionPermissions | undefined;
}

// getBrowserInfo exists only in firefox; chrome has no built-in data consent to consult
function isFirefoxBrowser(): boolean {
  return typeof (chrome.runtime as { getBrowserInfo?: unknown }).getBrowserInfo === "function";
}

// dev and beta builds carry debug: true, which the route files under a .test host and never counts
export function isDebugBuild(): boolean {
  return process.env.NODE_ENV === "development" || ExtVersion.includes("-");
}

// Web Locks are shared by every page and worker of the extension origin; without them (an old
// browser) the claim still works within one context
const USAGE_LOCK = "lbcat-usage-active";

function withExtensionLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as { locks?: LockManager } | undefined)?.locks;
  return locks ? locks.request(USAGE_LOCK, fn) : fn();
}

export function defaultUsageDeps(): UsageDeps {
  return {
    store: chrome.storage.local,
    withLock: withExtensionLock,
    fetch: (url, init) => fetch(url, init),
    now: () => new Date(),
    version: () => ExtVersion,
    debug: isDebugBuild(),
    isFirefox: isFirefoxBrowser,
    async firefoxGranted() {
      try {
        return (await dataCollectionPermissions()?.contains(DATA_COLLECTION)) ?? false;
      } catch {
        return false;
      }
    },
    async firefoxRequest() {
      // callers invoke this from the switch click: firefox requires a user gesture here
      try {
        return (await dataCollectionPermissions()?.request(DATA_COLLECTION)) ?? false;
      } catch {
        return false;
      }
    },
    async firefoxRemove() {
      try {
        await dataCollectionPermissions()?.remove(DATA_COLLECTION);
      } catch {
        // already gone
      }
    },
  };
}

let tracker: UsageTracker<LbcatUsageEvent> | undefined;

// built on first use: the deps read chrome globals, which a module-level call would hit at import
export function usage(): UsageTracker<LbcatUsageEvent> {
  tracker ??= createUsageTracker(USAGE_PRODUCT, defaultUsageDeps());
  return tracker;
}

// background: when the firefox permission is removed (about:addons), clear the opt-in so the
// switch and every sender agree
export function watchUsagePermission(): void {
  const permissions = chrome.permissions as unknown as {
    onRemoved?: { addListener(cb: (removed: { data_collection?: string[] }) => void): void };
  };
  permissions?.onRemoved?.addListener((removed) => {
    if (removed.data_collection?.includes("technicalAndInteraction")) {
      void chrome.storage.local.set({ [USAGE_OPT_IN_KEY]: false });
    }
  });
}
