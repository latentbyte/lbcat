import { describe, expect, it } from "vitest";
import {
  USAGE_ENDPOINT,
  USAGE_LAST_ACTIVE_KEY,
  USAGE_OPT_IN_KEY,
  createUsageTracker,
  parseUsageState,
  type UsageDeps,
} from "./index";

const product = { slug: "lbcat", surface: "extension", events: ["userscript-installed"] } as const;

// a lock shared by every tracker built from it, like Web Locks across the pages of one extension
function sharedLock() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.catch(() => undefined);
    return run;
  };
}

// a store whose reads snapshot at call time and answer slowly, like chrome.storage.local
function slowStore(data: Record<string, unknown>) {
  return {
    async get(keys: string[]) {
      const snap = Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]]));
      await new Promise((r) => setTimeout(r, 5));
      return snap;
    },
    async set(items: Record<string, unknown>) {
      await new Promise((r) => setTimeout(r, 5));
      Object.assign(data, items);
    },
  };
}

function setup(over: Partial<UsageDeps> = {}) {
  const data: Record<string, unknown> = {};
  const calls: { url: string; init: RequestInit }[] = [];
  const deps: UsageDeps = {
    withLock: (fn) => fn(),
    store: {
      async get(keys) {
        return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]]));
      },
      async set(items) {
        Object.assign(data, items);
      },
    },
    async fetch(url, init) {
      calls.push({ url, init });
      return { ok: true };
    },
    now: () => new Date("2026-12-17T08:00:00Z"),
    version: () => "4.35.125",
    debug: false,
    isFirefox: () => false,
    firefoxGranted: async () => false,
    firefoxRequest: async () => true,
    firefoxRemove: async () => {},
    ...over,
  };
  return { tracker: createUsageTracker(product, deps), deps, data, calls };
}

const bodyOf = (call: { init: RequestInit }) => JSON.parse(String(call.init.body));

describe("使用统计默认关闭", () => {
  it("关闭时两种事件都不发送", async () => {
    const { tracker, calls } = setup();
    expect(await tracker.trackAppActive()).toBe(false);
    expect(await tracker.track("userscript-installed")).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("缺失或过期的状态解析为关闭", () => {
    expect(parseUsageState(undefined)).toEqual({ optIn: false, lastActiveDay: null });
    expect(parseUsageState({ [USAGE_OPT_IN_KEY]: "yes", [USAGE_LAST_ACTIVE_KEY]: "yesterday" })).toEqual({
      optIn: false,
      lastActiveDay: null,
    });
  });

  it("关闭开关后立即停止发送", async () => {
    const { tracker, calls } = setup();
    await tracker.setOptIn(true);
    await tracker.setOptIn(false);
    expect(await tracker.track("userscript-installed")).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe("app-active", () => {
  it("开启后每天只发送一次，且只带 slug、surface、event、version", async () => {
    const { tracker, calls } = setup();
    await tracker.setOptIn(true);
    expect(await tracker.trackAppActive()).toBe(true);
    expect(await tracker.trackAppActive()).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(USAGE_ENDPOINT);
    expect(calls[0]!.init.method).toBe("POST");
    expect(bodyOf(calls[0]!)).toEqual({
      slug: "lbcat",
      surface: "extension",
      event: "app-active",
      version: "4.35.125",
    });
  });

  it("下一个 UTC 日再次发送", async () => {
    let now = new Date("2026-12-17T23:59:00Z");
    const { tracker, calls } = setup({ now: () => now });
    await tracker.setOptIn(true);
    expect(await tracker.trackAppActive()).toBe(true);
    now = new Date("2026-12-18T00:01:00Z");
    expect(await tracker.trackAppActive()).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("同一天并发打开只发送一次", async () => {
    const { tracker, calls } = setup();
    await tracker.setOptIn(true);
    await Promise.all([tracker.trackAppActive(), tracker.trackAppActive(), tracker.trackAppActive()]);
    expect(calls).toHaveLength(1);
  });

  it("两个上下文共用一个存储和锁时，同一天只发送一次", async () => {
    // the popup and an options tab are separate trackers over one chrome.storage.local
    const data: Record<string, unknown> = { [USAGE_OPT_IN_KEY]: true };
    const calls: unknown[] = [];
    const withLock = sharedLock();
    const make = () => {
      const base = setup().deps;
      return createUsageTracker(product, {
        ...base,
        withLock,
        store: slowStore(data),
        fetch: async (url, init) => {
          calls.push({ url, init });
        },
      });
    };
    const results = await Promise.all([make().trackAppActive(), make().trackAppActive(), make().trackAppActive()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("没有共享锁时两个上下文会重复发送，这正是锁要防止的", async () => {
    const data: Record<string, unknown> = { [USAGE_OPT_IN_KEY]: true };
    const calls: unknown[] = [];
    const make = () =>
      createUsageTracker(product, {
        ...setup().deps,
        store: slowStore(data),
        fetch: async (url, init) => {
          calls.push({ url, init });
        },
      });
    await Promise.all([make().trackAppActive(), make().trackAppActive()]);
    expect(calls).toHaveLength(2);
  });

  it("发送失败不重试，当天不再发送", async () => {
    let attempts = 0;
    const { tracker } = setup({
      async fetch() {
        attempts++;
        throw new Error("offline");
      },
    });
    await tracker.setOptIn(true);
    expect(await tracker.trackAppActive()).toBe(false);
    expect(await tracker.trackAppActive()).toBe(false);
    expect(attempts).toBe(1);
  });
});

describe("核心动作事件", () => {
  it("每次完成都发送，重复也算", async () => {
    const { tracker, calls } = setup();
    await tracker.setOptIn(true);
    expect(await tracker.track("userscript-installed")).toBe(true);
    expect(await tracker.track("userscript-installed")).toBe(true);
    expect(calls.map((c) => bodyOf(c).event)).toEqual(["userscript-installed", "userscript-installed"]);
  });

  it("不在白名单内的事件不发送", async () => {
    const { tracker, calls } = setup();
    await tracker.setOptIn(true);
    expect(await tracker.track("script-run" as "userscript-installed")).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("调试构建带 debug: true，正式构建不带", async () => {
    const dev = setup({ debug: true });
    await dev.tracker.setOptIn(true);
    await dev.tracker.track("userscript-installed");
    expect(bodyOf(dev.calls[0]!)).toMatchObject({ debug: true });
    const prod = setup();
    await prod.tracker.setOptIn(true);
    await prod.tracker.track("userscript-installed");
    expect(bodyOf(prod.calls[0]!)).not.toHaveProperty("debug");
  });

  it("版本号不合法时不发送", async () => {
    const { tracker, calls } = setup({ version: () => "bad version!" });
    await tracker.setOptIn(true);
    expect(await tracker.track("userscript-installed")).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe("Firefox 内置数据收集权限", () => {
  it("权限被拒绝时开关保持关闭", async () => {
    const { tracker, data, calls } = setup({ isFirefox: () => true, firefoxRequest: async () => false });
    expect(await tracker.setOptIn(true)).toBe(false);
    expect(data[USAGE_OPT_IN_KEY]).toBe(false);
    expect(await tracker.track("userscript-installed")).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("开关已开但权限已被撤销时不发送", async () => {
    let granted = true;
    const { tracker, calls } = setup({ isFirefox: () => true, firefoxGranted: async () => granted });
    await tracker.setOptIn(true);
    granted = false;
    expect(await tracker.track("userscript-installed")).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("权限授予后发送，关闭时移除权限", async () => {
    let removed = false;
    const { tracker, calls } = setup({
      isFirefox: () => true,
      firefoxGranted: async () => true,
      firefoxRemove: async () => {
        removed = true;
      },
    });
    expect(await tracker.setOptIn(true)).toBe(true);
    expect(await tracker.track("userscript-installed")).toBe(true);
    expect(calls).toHaveLength(1);
    await tracker.setOptIn(false);
    expect(removed).toBe(true);
  });

  it("慢的开启请求不会在之后的关闭之后复活开关", async () => {
    let release: (v: boolean) => void = () => {};
    const { tracker, data } = setup({
      isFirefox: () => true,
      firefoxRequest: () => new Promise<boolean>((r) => (release = r)),
    });
    const on = tracker.setOptIn(true);
    const off = tracker.setOptIn(false);
    await new Promise((r) => setTimeout(r, 0));
    release(true);
    await Promise.all([on, off]);
    expect(data[USAGE_OPT_IN_KEY]).toBe(false);
  });
});
