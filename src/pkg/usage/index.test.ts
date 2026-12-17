import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USAGE_ENDPOINT, USAGE_OPT_IN_KEY } from "@Packages/native-usage";

const DATA_COLLECTION = { data_collection: ["technicalAndInteraction"] };

// the firefox side of chrome.*: runtime.getBrowserInfo marks firefox, permissions carries the
// built-in data collection consent the user grants in the install prompt or about:addons
function stubFirefox(opts: { grant: boolean }) {
  const store: Record<string, unknown> = {};
  let granted = false;
  let onRemoved: ((removed: { data_collection?: string[] }) => void) | undefined;
  const permissions = {
    contains: vi.fn(async () => granted),
    request: vi.fn(async () => {
      granted = opts.grant;
      return opts.grant;
    }),
    remove: vi.fn(async () => {
      granted = false;
      return true;
    }),
    onRemoved: { addListener: (cb: typeof onRemoved) => (onRemoved = cb) },
  };
  vi.stubGlobal("chrome", {
    runtime: { getBrowserInfo: async () => ({ name: "Firefox" }) },
    permissions,
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])),
        set: async (items: Record<string, unknown>) => Object.assign(store, items),
      },
    },
  });
  const fetchMock = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  return {
    store,
    permissions,
    fetchMock,
    // about:addons removing the permission
    revoke() {
      granted = false;
      onRemoved?.(DATA_COLLECTION);
    },
    // some other permission going away reaches the same listener
    revokeOther() {
      onRemoved?.({ permissions: ["tabs"] } as { data_collection?: string[] });
    },
  };
}

// fresh modules per test: the tracker is built once and keeps the chrome stub it first saw
async function load() {
  return import("@App/pkg/usage/index.ts");
}

describe("Firefox 绑定的内置数据收集权限", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it("请求被拒绝时开关保持关闭，什么都不发送", async () => {
    const env = stubFirefox({ grant: false });
    const { usage } = await load();
    expect(await usage().setOptIn(true)).toBe(false);
    expect(env.permissions.request).toHaveBeenCalledWith(DATA_COLLECTION);
    expect(env.store[USAGE_OPT_IN_KEY]).toBe(false);
    expect(await usage().trackAppActive()).toBe(false);
    expect(await usage().track("userscript-installed")).toBe(false);
    expect(env.fetchMock).not.toHaveBeenCalled();
  });

  it("授予后发送正确的载荷，且不带 debug 之外的任何字段", async () => {
    const env = stubFirefox({ grant: true });
    const { usage } = await load();
    expect(await usage().setOptIn(true)).toBe(true);
    expect(await usage().track("userscript-installed")).toBe(true);
    const [url, init] = env.fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(USAGE_ENDPOINT);
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual(expect.arrayContaining(["event", "slug", "surface", "version"]));
    expect(body).toMatchObject({ slug: "lbcat", surface: "extension", event: "userscript-installed" });
    expect(Object.keys(body).every((k) => ["slug", "surface", "event", "version", "debug"].includes(k))).toBe(true);
  });

  it("在 about:addons 撤销权限后清除开关并停止发送", async () => {
    const env = stubFirefox({ grant: true });
    const { usage, watchUsagePermission } = await load();
    watchUsagePermission();
    await usage().setOptIn(true);
    expect(await usage().track("userscript-installed")).toBe(true);

    env.revoke();
    await vi.waitFor(() => expect(env.store[USAGE_OPT_IN_KEY]).toBe(false));
    expect(await usage().track("userscript-installed")).toBe(false);
    expect(env.fetchMock).toHaveBeenCalledTimes(1);
  });

  it("撤销其他权限时保持开启", async () => {
    const env = stubFirefox({ grant: true });
    const { usage, watchUsagePermission } = await load();
    watchUsagePermission();
    await usage().setOptIn(true);
    env.revokeOther();
    await new Promise((r) => setTimeout(r, 10));
    expect(env.store[USAGE_OPT_IN_KEY]).toBe(true);
    expect(await usage().track("userscript-installed")).toBe(true);
  });

  it("关闭开关时移除权限", async () => {
    const env = stubFirefox({ grant: true });
    const { usage } = await load();
    await usage().setOptIn(true);
    expect(await usage().setOptIn(false)).toBe(false);
    expect(env.permissions.remove).toHaveBeenCalledWith(DATA_COLLECTION);
    expect(await usage().track("userscript-installed")).toBe(false);
  });
});
