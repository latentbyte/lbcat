// opt-in usage counts for the growth forwarder (analytics ADR 0001), shared by Latent Byte
// extensions: app-active at most once per UTC day plus one core-action event per completed
// action. the payload is only slug, surface, event and version (debug builds add debug: true,
// which the route stores under a .test host and never counts); no ids, no personal data. off by
// default, nothing is queued while off, failures are dropped and never retried.
// no browser globals here: every browser touchpoint comes in through UsageDeps

export const USAGE_ENDPOINT = "https://growth.lbyte.app/public/native-event-v1";
export const USAGE_OPT_IN_KEY = "usageOptIn";
export const USAGE_LAST_ACTIVE_KEY = "usageLastActiveDay";
export const APP_ACTIVE_EVENT = "app-active";

const SEND_TIMEOUT_MS = 3_000;
const VERSION_RE = /^[0-9A-Za-z.+-]{1,32}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface UsageStore {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export interface UsageDeps {
  store: UsageStore;
  // runs fn while holding a lock every context of this extension shares (Web Locks in a browser):
  // the popup, options tabs and service worker all read and write the same stamp
  withLock: <T>(fn: () => Promise<T>) => Promise<T>;
  fetch: (url: string, init: RequestInit) => Promise<unknown>;
  now: () => Date;
  version: () => string;
  debug: boolean;
  isFirefox: () => boolean;
  firefoxGranted: () => Promise<boolean>;
  firefoxRequest: () => Promise<boolean>;
  firefoxRemove: () => Promise<void>;
}

export interface UsageProduct<E extends string> {
  slug: string;
  surface: string;
  // the core-action events this product sends, besides app-active
  events: readonly E[];
}

export interface UsageState {
  optIn: boolean;
  lastActiveDay: string | null;
}

export function parseUsageState(value: unknown): UsageState {
  const v = (value ?? {}) as Record<string, unknown>;
  const day = v[USAGE_LAST_ACTIVE_KEY];
  return {
    optIn: v[USAGE_OPT_IN_KEY] === true,
    lastActiveDay: typeof day === "string" && DAY_RE.test(day) ? day : null,
  };
}

export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export interface UsageTracker<E extends string> {
  // sending needs the switch on and, in firefox, the built-in permission granted
  isEnabled(): Promise<boolean>;
  // the switch. turning on in firefox asks for the built-in permission first and stores the
  // opt-in only when granted; off removes the permission again. resolves to the resulting state
  setOptIn(enabled: boolean): Promise<boolean>;
  // the daily event, on first user-visible use. resolves true when one was sent
  trackAppActive(): Promise<boolean>;
  // one event per completed core action. resolves true when one was sent
  track(event: E): Promise<boolean>;
}

export function createUsageTracker<E extends string>(product: UsageProduct<E>, deps: UsageDeps): UsageTracker<E> {
  const readState = async (): Promise<UsageState> =>
    parseUsageState(await deps.store.get([USAGE_OPT_IN_KEY, USAGE_LAST_ACTIVE_KEY]));

  const isEnabled = async (): Promise<boolean> => {
    try {
      if (!(await readState()).optIn) return false;
      return !deps.isFirefox() || (await deps.firefoxGranted());
    } catch {
      return false;
    }
  };

  const send = async (event: string): Promise<boolean> => {
    const version = deps.version();
    if (!VERSION_RE.test(version)) return false;
    try {
      await deps.fetch(USAGE_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          slug: product.slug,
          surface: product.surface,
          event,
          version,
          ...(deps.debug ? { debug: true } : {}),
        }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      return true;
    } catch {
      // fire and forget: analytics failure never affects the extension
      return false;
    }
  };

  // toggles run one at a time in click order: a slow permission request for "on" must not land
  // after a later "off" and resurrect the opt-in
  let optInQueue: Promise<unknown> = Promise.resolve();
  const setOptInOnce = async (enabled: boolean): Promise<boolean> => {
    try {
      if (enabled) {
        if (deps.isFirefox() && !(await deps.firefoxRequest())) {
          await deps.store.set({ [USAGE_OPT_IN_KEY]: false });
          return false;
        }
        await deps.store.set({ [USAGE_OPT_IN_KEY]: true });
        return true;
      }
      if (deps.isFirefox()) await deps.firefoxRemove();
      await deps.store.set({ [USAGE_OPT_IN_KEY]: false });
      return false;
    } catch {
      return false;
    }
  };

  // the daily claim reads and writes the stamp under the shared lock, so popups, options tabs and
  // the service worker send app-active once between them; the queue keeps one context's calls in
  // order. the day is recorded before sending, a failed send waits for tomorrow
  let activeQueue: Promise<unknown> = Promise.resolve();
  const claimToday = (): Promise<boolean> =>
    deps.withLock(async () => {
      if (!(await isEnabled())) return false;
      const today = utcDay(deps.now());
      if ((await readState()).lastActiveDay === today) return false;
      await deps.store.set({ [USAGE_LAST_ACTIVE_KEY]: today });
      return true;
    });
  const trackAppActiveOnce = async (): Promise<boolean> => {
    try {
      return (await claimToday()) && (await send(APP_ACTIVE_EVENT));
    } catch {
      return false;
    }
  };

  return {
    isEnabled,
    setOptIn(enabled) {
      const run = optInQueue.then(() => setOptInOnce(enabled));
      optInQueue = run.catch(() => undefined);
      return run;
    },
    trackAppActive() {
      const run = activeQueue.then(trackAppActiveOnce);
      activeQueue = run.catch(() => undefined);
      return run;
    },
    async track(event) {
      try {
        if (!product.events.includes(event) || !(await isEnabled())) return false;
        return await send(event);
      } catch {
        return false;
      }
    },
  };
}
