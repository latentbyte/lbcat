import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USAGE_ENDPOINT, USAGE_OPT_IN_KEY } from "@Packages/native-usage";
import type { TInstallScript } from "../queue";

type Handler = (msg: TInstallScript) => void;

async function setup(optIn: boolean) {
  const handlers: Record<string, Handler> = {};
  const mq = {
    subscribe: (topic: string, handler: Handler) => {
      handlers[topic] = handler;
      return () => {};
    },
  };
  const store: Record<string, unknown> = optIn ? { [USAGE_OPT_IN_KEY]: true } : {};
  const permissionListeners: Array<(removed: { data_collection?: string[] }) => void> = [];
  const addPermissionListener = vi.fn((cb: (removed: { data_collection?: string[] }) => void) => {
    permissionListeners.push(cb);
  });
  vi.stubGlobal("chrome", {
    runtime: {},
    permissions: { onRemoved: { addListener: addPermissionListener } },
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])),
        set: async (items: Record<string, unknown>) => Object.assign(store, items),
      },
    },
  });
  const fetchMock = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  // fresh modules per test: the tracker is built once and keeps the chrome stub it first saw
  const { initUsage } = await import("@App/app/service/service_worker/usage.ts");
  initUsage(mq as never);
  const install = (msg: Partial<TInstallScript>) => {
    handlers["installScript"]!({ script: {} as never, update: false, upsertBy: "user", ...msg });
    // the tracker runs on a promise chain
    return new Promise((r) => setTimeout(r, 20));
  };
  return {
    install,
    fetchMock,
    store,
    addPermissionListener,
    removeDataCollectionPermission: () =>
      permissionListeners.forEach((cb) => cb({ data_collection: ["technicalAndInteraction"] })),
  };
}

describe("新脚本安装计数", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it("未开启时安装脚本不发送任何请求", async () => {
    const { install, fetchMock } = await setup(false);
    await install({});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("开启后用户安装新脚本发送 userscript-installed", async () => {
    const { install, fetchMock } = await setup(true);
    await install({});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(USAGE_ENDPOINT);
    expect(JSON.parse(String(init.body))).toMatchObject({
      slug: "lbcat",
      surface: "extension",
      event: "userscript-installed",
    });
  });

  it("监听 Firefox 权限撤销并清除 opt-in", async () => {
    const { store, addPermissionListener, removeDataCollectionPermission } = await setup(true);
    expect(addPermissionListener).toHaveBeenCalledTimes(1);
    removeDataCollectionPermission();
    await vi.waitFor(() => expect(store[USAGE_OPT_IN_KEY]).toBe(false));
  });

  it.each([
    ["更新", { update: true }],
    ["同步", { upsertBy: "sync" as const }],
    ["订阅", { upsertBy: "subscribe" as const }],
    ["系统", { upsertBy: "system" as const }],
  ])("%s不计数", async (_name, msg) => {
    const { install, fetchMock } = await setup(true);
    await install(msg);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
