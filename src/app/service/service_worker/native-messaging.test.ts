import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  browserIdentityFromUserAgent,
  connectionStateForError,
  disconnect,
  initNativeMessaging,
  focusNativeTab,
  getNativeMessagingStatus,
  retryNativeConnection,
  limitNativeResponse,
  normalizeNativeTabEvent,
  tabToBrowserControlTab,
} from "./native-messaging";
import type { NativeScriptStatus } from "./native-messaging";
import type { ScriptService } from "./script";
import { ScriptCodeDAO, ScriptDAO, SCRIPT_STATUS_DISABLE, SCRIPT_STATUS_ENABLE } from "@App/app/repo/scripts";
import { prepareScriptByCode } from "@App/pkg/utils/script";
import { withNativeWindowOperation } from "@App/pkg/browser-control/capture";
import { clearTabActivations, consumeTabActivation } from "@App/pkg/browser-control/activation-source";
import { agentNotesService } from "@App/pkg/browser-control/agent-notes";
import { guideService } from "@App/pkg/browser-control/guide";
import { allowOnce, DOMAIN_RULES_KEY, grantTab, lastBlock } from "@App/pkg/browser-control/domain-policy";
import { agentWindowService } from "@App/pkg/browser-control/agent-window";
import { captureShadowRoots } from "@Tests/jsdom-shadow";

describe("原生主机连接错误分类", () => {
  it.each([
    ["Specified native messaging host not found."],
    ["No such native application com.latentbyte.browser_control"],
  ])("未安装配套工具（%s）归为 not_installed", (message) => {
    expect(connectionStateForError(message)).toBe("not_installed");
  });

  it.each([["Access to the specified native messaging host is forbidden."], ["Native host has exited."], [""]])(
    "其他错误（%s）仍归为 error",
    (message) => {
      expect(connectionStateForError(message)).toBe("error");
    }
  );
});

describe("原生消息大小限制", () => {
  it.each([1n, { nested: 1n }])("JSON 不兼容结果应返回结构化错误", (data) => {
    expect(limitNativeResponse({ id: "bigint", type: "response", payload: { data } })).toMatchObject({
      id: "bigint",
      payload: { cmd: "error", error: { code: "RESPONSE_NOT_SERIALIZABLE" } },
    });
  });
  it("超限响应返回错误并保留请求 ID", () => {
    const response = {
      id: "request-1",
      type: "response" as const,
      payload: { cmd: "page.content", data: "é".repeat(30) },
    };

    expect(limitNativeResponse(response, 90)).toMatchObject({
      id: "request-1",
      type: "response",
      payload: { cmd: "error", error: { code: "RESPONSE_TOO_LARGE" } },
    });
  });

  it("保留未超限响应", () => {
    const response = { id: "request-2", type: "response" as const, payload: { cmd: "tabs.list", data: [] } };

    expect(limitNativeResponse(response, 90)).toBe(response);
  });
});

describe("focusNativeTab", () => {
  const tabsUpdate = vi.fn();
  const windowsUpdate = vi.fn();
  const windowsGet = vi.fn();

  beforeEach(() => {
    tabsUpdate.mockReset();
    windowsUpdate.mockReset();
    windowsGet.mockReset();
    windowsGet.mockImplementation(async (id: number) => ({ id, focused: true }));
    clearTabActivations();
    vi.stubGlobal("chrome", {
      tabs: {
        get: vi.fn().mockResolvedValue({ id: 123, windowId: 42 }),
        update: tabsUpdate,
      },
      windows: {
        get: windowsGet,
        update: windowsUpdate,
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("activates the tab and focuses its window", async () => {
    tabsUpdate.mockResolvedValue({ windowId: 42 });
    windowsUpdate.mockResolvedValue({ id: 42, focused: true });

    await expect(focusNativeTab(123, undefined, undefined, "agent")).resolves.toEqual({ tabId: 123, windowId: 42 });

    expect(tabsUpdate).toHaveBeenCalledWith(123, { active: true });
    expect(windowsUpdate).toHaveBeenCalledWith(42, { focused: true });
    expect(consumeTabActivation(123)).toBe("agent");
  });

  it("uses requested window when provided", async () => {
    tabsUpdate.mockResolvedValue({ windowId: 42 });
    windowsUpdate.mockResolvedValue({ id: 7, focused: true });

    await expect(focusNativeTab(123, 7, undefined, "switcher")).resolves.toEqual({ tabId: 123, windowId: 7 });

    expect(windowsUpdate).toHaveBeenCalledWith(7, { focused: true });
    expect(consumeTabActivation(123)).toBe("switcher");
  });

  it("does not mark an already active tab", async () => {
    chrome.tabs.get = vi.fn().mockResolvedValue({ id: 123, windowId: 42, active: true });
    tabsUpdate.mockResolvedValue({ windowId: 42 });
    windowsUpdate.mockResolvedValue({ id: 42, focused: true });

    await focusNativeTab(123, undefined, undefined, "switcher");

    expect(consumeTabActivation(123)).toBeUndefined();
  });

  it("窗口不在前台时为窗口聚焦再留一个标记，已选中的标签也一样", async () => {
    chrome.tabs.get = vi.fn().mockResolvedValue({ id: 123, windowId: 42, active: true });
    windowsGet.mockResolvedValue({ id: 42, focused: false });
    tabsUpdate.mockResolvedValue({ windowId: 42 });

    await focusNativeTab(123, undefined, undefined, "switcher");

    expect(consumeTabActivation(123)).toBe("switcher");
    expect(consumeTabActivation(123)).toBeUndefined();
  });

  it("标签未选中且窗口不在前台时，标签激活与窗口聚焦各留一个标记", async () => {
    windowsGet.mockResolvedValue({ id: 42, focused: false });
    tabsUpdate.mockResolvedValue({ windowId: 42 });

    await focusNativeTab(123, undefined, undefined, "agent");

    expect(consumeTabActivation(123)).toBe("agent");
    expect(consumeTabActivation(123)).toBe("agent");
    expect(consumeTabActivation(123)).toBeUndefined();
  });
});

describe("normalizeNativeTabEvent", () => {
  it("maps created events into public event shape", async () => {
    const tab = {
      id: 123,
      windowId: 7,
      index: 2,
      title: "Example",
      url: "https://example.com/",
      active: true,
      incognito: false,
      audible: true,
    } as chrome.tabs.Tab;

    await expect(normalizeNativeTabEvent("onCreated", [tab])).resolves.toMatchObject({
      type: "tab-created",
      browserId: "",
      tabId: { browser: "", windowId: 7, tabId: 123 },
      tab: { id: 123, windowId: 7, browserName: expect.any(String), appName: expect.any(String) },
    });
  });

  it("falls back to tab ID when updated event lacks tab details", async () => {
    await expect(normalizeNativeTabEvent("onUpdated", [123])).resolves.toEqual({
      type: "tab-updated",
      browserId: "",
      tabId: { browser: "", windowId: -1, tabId: 123 },
    });
  });

  it("fetches tab details for activated events", async () => {
    const tabsGet = vi.fn().mockResolvedValue({
      id: 123,
      windowId: 7,
      index: 2,
      title: "Example",
      url: "https://example.com/",
      active: true,
      incognito: false,
      audible: false,
    });
    vi.stubGlobal("chrome", { tabs: { get: tabsGet } });

    await expect(normalizeNativeTabEvent("onActivated", [{ tabId: 123, windowId: 7 }])).resolves.toMatchObject({
      type: "tab-focused",
      tabId: { browser: "", windowId: 7, tabId: 123 },
      tab: { id: 123, title: "Example" },
    });
  });
});

describe("tabToBrowserControlTab", () => {
  it("保留 Firefox 的摄像头、麦克风和屏幕共享状态", () => {
    const tab = {
      id: 123,
      index: 0,
      windowId: 7,
      pinned: false,
      highlighted: false,
      active: true,
      incognito: false,
      selected: true,
      discarded: false,
      autoDiscardable: true,
      groupId: -1,
      frozen: false,
      sharingState: { camera: true, microphone: true, screen: "Window" },
    };

    expect(tabToBrowserControlTab(tab)).toMatchObject({ sharingState: tab.sharingState });
  });

  it("保留停止共享后的状态", async () => {
    const tab = {
      id: 123,
      windowId: 7,
      sharingState: { camera: false, microphone: false },
    };

    await expect(
      normalizeNativeTabEvent("onUpdated", [123, { sharingState: tab.sharingState }, tab])
    ).resolves.toMatchObject({
      type: "tab-updated",
      tab: { sharingState: { camera: false, microphone: false } },
    });
  });

  it("maps Chrome tabs into the public tab shape", () => {
    const tab = {
      id: 123,
      windowId: 7,
      index: 2,
      title: "Example",
      url: "https://example.com/",
      active: true,
      incognito: false,
      audible: true,
    } as chrome.tabs.Tab;

    expect(tabToBrowserControlTab(tab, { browserName: "chrome", appName: "Google Chrome" })).toEqual({
      browserId: "",
      browserName: "chrome",
      appName: "Google Chrome",
      id: 123,
      windowId: 7,
      index: 2,
      title: "Example",
      url: "https://example.com/",
      active: true,
      incognito: false,
      audible: true,
    });
  });

  it("passes favicon URLs through and drops oversized ones", () => {
    const tab = { id: 1, windowId: 2, favIconUrl: "https://example.com/favicon.ico" } as chrome.tabs.Tab;
    expect(tabToBrowserControlTab(tab)).toMatchObject({ favIconUrl: "https://example.com/favicon.ico" });

    // Firefox inlines declared icons; Gemini's 512px PNG is about 82K chars
    const large = "data:image/png;base64," + "A".repeat(82 * 1024);
    expect(tabToBrowserControlTab({ id: 1, windowId: 2, favIconUrl: large } as chrome.tabs.Tab)).toMatchObject({
      favIconUrl: large,
    });

    const huge = {
      id: 1,
      windowId: 2,
      favIconUrl: "data:image/png;base64," + "A".repeat(128 * 1024),
    } as chrome.tabs.Tab;
    expect(tabToBrowserControlTab(huge)).not.toHaveProperty("favIconUrl");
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
});

describe("原生消息并发控制", () => {
  const postMessage = vi.fn();
  const tabsGet = vi.fn();
  const tabsUpdate = vi.fn();
  const tabsCreate = vi.fn();
  const tabsQuery = vi.fn();
  const tabsReload = vi.fn();
  const tabsRemove = vi.fn();
  const commits = new Set<(info: { tabId: number; frameId: number }) => void>();
  const loadErrors = new Set<(info: { tabId: number; frameId: number; url: string; error: string }) => void>();
  const requestEvents = {
    onCompleted: new Set<(details: object) => void>(),
    onErrorOccurred: new Set<(details: object) => void>(),
  };
  const tabUpdates = new Set<(tabId: number, change: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) => void>();
  const activations = new Set<(info: { tabId: number; windowId: number }) => void>();
  const windowFocuses = new Set<(windowId: number) => void>();
  const windowsUpdate = vi.fn();
  const windowsGet = vi.fn();
  const captureTab = vi.fn();
  const captureVisibleTab = vi.fn();
  const executeScript = vi.fn();
  const eventAdd = vi.fn();
  const eventRemove = vi.fn();
  let dispatch: (message: {
    id: string;
    type: string;
    payload?: { cmd: string; args: Record<string, unknown> };
    conn_id?: string;
  }) => Promise<void>;
  let activeTab: number;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    activeTab = 99;
    tabsQuery.mockResolvedValue([
      { id: 101, windowId: 7 },
      { id: 102, windowId: 8 },
    ]);
    activations.clear();
    windowFocuses.clear();
    windowsGet.mockImplementation(async (id: number) => ({ id, focused: true }));
    commits.clear();
    loadErrors.clear();
    tabUpdates.clear();
    clearTabActivations();
    tabsCreate.mockImplementation(async ({ active }: { active: boolean }) => {
      if (active) activeTab = 103;
      return { id: 103, windowId: 7 };
    });
    tabsGet.mockImplementation(async (id: number) => ({ id, windowId: 7, active: activeTab === id }));
    tabsUpdate.mockImplementation(async (id: number) => {
      activeTab = id;
      return { id, windowId: 7, active: true };
    });
    captureTab.mockImplementation(async (id: number) => "captured-tab-" + id);
    captureVisibleTab.mockImplementation(async () => "captured-tab-" + activeTab);
    executeScript.mockResolvedValue([
      { result: { width: 100, height: 100, viewportWidth: 100, viewportHeight: 100, x: 0, y: 0, dpr: 1 } },
    ]);
    vi.stubGlobal("chrome", {
      storage: {
        local: (() => {
          const values: Record<string, unknown> = {
            "browserControl.agentWindow": {
              registration: {
                windowId: 7,
                markerTabId: 900,
                markerUrl: "chrome-extension://test/src/agent-window.html?registration=test",
                eligibleTabIds: [101, 102],
              },
              sessions: [
                { sessionId: "task", expiresAt: Date.now() + 900000, ttlMs: 900000, paused: false, tabIds: [] },
              ],
            },
          };
          return {
            get: vi.fn(async (key: unknown, callback?: (value: Record<string, unknown>) => void) => {
              if (typeof key === "function") {
                const all = structuredClone(values);
                key(all);
                return all;
              }
              const result = typeof key === "string" && key in values ? { [key]: structuredClone(values[key]) } : {};
              callback?.(result);
              return result;
            }),
            set: vi.fn(async (value: Record<string, unknown>, callback?: () => void) => {
              Object.assign(values, structuredClone(value));
              callback?.();
            }),
          };
        })(),
        session: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) },
      },
      runtime: {
        getManifest: () => ({ version: "4.2.1", manifest_version: 3 }),
        getURL: (path: string) => "chrome-extension://test/" + path,
        connectNative: () => ({
          postMessage,
          disconnect: vi.fn(),
          onMessage: {
            addListener: (listener: typeof dispatch) => {
              dispatch = listener;
            },
          },
          onDisconnect: { addListener: vi.fn() },
        }),
        onMessage: { addListener: vi.fn() },
      },
      tabs: {
        query: tabsQuery,
        get: async (id: number) =>
          id === 900
            ? { id: 900, windowId: 7, url: "chrome-extension://test/src/agent-window.html?registration=test" }
            : tabsGet(id),
        update: tabsUpdate,
        reload: tabsReload,
        remove: tabsRemove,
        captureTab,
        captureVisibleTab,
        create: tabsCreate,
        onActivated: {
          addListener: (fn: (info: { tabId: number; windowId: number }) => void) => activations.add(fn),
          removeListener: (fn: (info: { tabId: number; windowId: number }) => void) => activations.delete(fn),
        },
        onCreated: { addListener: eventAdd, removeListener: eventRemove },
        onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
        onUpdated: {
          addListener: (fn: Parameters<typeof tabUpdates.add>[0]) => tabUpdates.add(fn),
          removeListener: (fn: Parameters<typeof tabUpdates.add>[0]) => tabUpdates.delete(fn),
        },
        getZoom: vi.fn(async () => 1),
        goBack: vi.fn(async () => {}),
        goForward: vi.fn(async () => {}),
      },
      windows: {
        get: windowsGet,
        update: windowsUpdate,
        getCurrent: vi.fn().mockResolvedValue({ id: 7 }),
        WINDOW_ID_NONE: -1,
        onFocusChanged: {
          addListener: (fn: (windowId: number) => void) => windowFocuses.add(fn),
          removeListener: (fn: (windowId: number) => void) => windowFocuses.delete(fn),
        },
      },
      scripting: { executeScript },
      webRequest: Object.fromEntries(
        Object.entries(requestEvents).map(([name, listeners]) => [
          name,
          {
            addListener: (listener: (details: object) => void) => listeners.add(listener),
            removeListener: (listener: (details: object) => void) => listeners.delete(listener),
          },
        ])
      ),
      webNavigation: {
        onBeforeNavigate: { addListener: vi.fn(), removeListener: vi.fn() },
        onCommitted: {
          addListener: (listener: (info: { tabId: number; frameId: number }) => void) => commits.add(listener),
          removeListener: (listener: (info: { tabId: number; frameId: number }) => void) => commits.delete(listener),
        },
        onErrorOccurred: {
          addListener: (listener: Parameters<typeof loadErrors.add>[0]) => loadErrors.add(listener),
          removeListener: (listener: Parameters<typeof loadErrors.add>[0]) => loadErrors.delete(listener),
        },
      },
    });
    initNativeMessaging({} as ScriptService);
  });

  afterEach(() => {
    disconnect();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function request(id: string, cmd: string, args: Record<string, unknown>): Promise<void> {
    return dispatch({ id, type: "request", payload: { cmd, args: { sessionId: "task", ...args } } });
  }

  it("开启任务时保存标签供列表与标识显示", async () => {
    await request("open-labeled", "sessions.open", { label: "claude: fix login" });
    await request("list-labeled", "sessions.list", {});
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "list-labeled",
        payload: expect.objectContaining({
          data: expect.arrayContaining([expect.objectContaining({ label: "claude: fix login" })]),
        }),
      })
    );
  });

  it("代理在可访问标签留下页面便签并读取人工回复", async () => {
    tabsGet.mockImplementation(async (id: number) => ({
      id,
      windowId: 7,
      url: "https://example.com/pay#card",
      title: "Pay",
    }));
    await request("note-add", "notes.add", { tabId: 101, kind: "needs-human", text: "Solve the captcha" });
    const added = postMessage.mock.calls.find(([message]) => message.id === "note-add")![0];
    expect(added.payload.data).toMatchObject({
      url: "https://example.com/pay",
      title: "Pay",
      sessionId: "task",
      kind: "needs-human",
      status: "open",
    });
    await agentNotesService.reply(added.payload.data.id, "done");
    await request("note-get", "notes.get", { id: added.payload.data.id });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "note-get",
        payload: { cmd: "notes.get", data: expect.objectContaining({ status: "acknowledged", reply: "done" }) },
      })
    );
    await request("note-resolve", "notes.resolve", { id: added.payload.data.id });
    await request("note-list", "notes.list", { status: "resolved" });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "note-list",
        payload: { cmd: "notes.list", data: [expect.objectContaining({ id: added.payload.data.id })] },
      })
    );
  });

  it("代理不能在无权访问的标签留下便签", async () => {
    tabsGet.mockResolvedValue({ id: 101, windowId: 8, url: "https://bank.example/" });
    await request("note-denied", "notes.add", { tabId: 101, kind: "info", text: "hi" });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "note-denied",
        payload: expect.objectContaining({ error: expect.objectContaining({ code: "PERSONAL_TAB_DENIED" }) }),
      })
    );
  });

  it("内容注入错误应保留原因且不存在元素返回明确错误", async () => {
    executeScript.mockResolvedValueOnce([{ error: { message: "Missing host permission" } }]);
    await request("content-error", "page.content", { tabId: 101 });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "content-error",
        payload: expect.objectContaining({
          cmd: "error",
          error: expect.objectContaining({ message: "Missing host permission" }),
        }),
      })
    );
    executeScript.mockImplementationOnce(async ({ func, args }) => [{ result: await func(...args) }]);
    await request("content-absent", "page.content", { tabId: 101, selector: "#absent" });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "content-absent",
        payload: {
          cmd: "error",
          error: { code: "SELECTOR_NOT_FOUND", message: "no element matches selector: #absent" },
        },
      })
    );
  });

  function tabUpdated(tabId: number, change: Partial<chrome.tabs.OnUpdatedInfo>) {
    for (const listener of [...tabUpdates])
      listener(tabId, change as chrome.tabs.OnUpdatedInfo, { id: tabId, ...change } as chrome.tabs.Tab);
  }

  function responseOf(id: string) {
    return postMessage.mock.calls.find(([message]) => message.id === id)?.[0].payload;
  }

  describe("页面动作与导航", () => {
    beforeEach(() => {
      (Element.prototype as Element & { checkVisibility?: () => boolean }).checkVisibility = () => true;
      document.body.innerHTML = "";
      executeScript.mockImplementation(async ({ func, args }) => [{ result: await func(...args) }]);
    });
    afterEach(() => {
      delete (Element.prototype as { checkVisibility?: unknown }).checkVisibility;
    });

    it("点击按文本定位并返回匹配元素与当前页面", async () => {
      document.body.innerHTML = `<button id="save">Save</button>`;
      const clicked = vi.fn();
      document.getElementById("save")!.addEventListener("click", clicked);
      tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/", title: "A", status: "complete" });
      await request("click", "page.click", { tabId: 101, text: "Save" });
      expect(clicked).toHaveBeenCalledTimes(1);
      expect(responseOf("click")).toEqual({
        cmd: "page.click",
        data: {
          matched: { tag: "button", id: "save", text: "Save" },
          navigated: false,
          url: "https://a.test/",
          title: "A",
        },
      });
    });

    it("点击触发导航时等待新页面加载完成", async () => {
      document.body.innerHTML = `<a id="next">Next</a>`;
      const tab = { id: 101, windowId: 7, url: "https://a.test/", title: "A", status: "complete" };
      tabsGet.mockImplementation(async () => ({ ...tab }));
      document.getElementById("next")!.addEventListener("click", () => {
        setTimeout(() => {
          Object.assign(tab, { status: "loading", url: "https://a.test/next" });
          tabUpdated(101, { status: "loading", url: "https://a.test/next" });
        }, 50);
        setTimeout(() => {
          Object.assign(tab, { status: "complete", title: "Next" });
          tabUpdated(101, { status: "complete" });
        }, 400);
      });
      const pending = request("nav-click", "page.click", { tabId: 101, selector: "#next", wait: "load" });
      await vi.advanceTimersByTimeAsync(500);
      await pending;
      expect(responseOf("nav-click").data).toMatchObject({
        navigated: true,
        url: "https://a.test/next",
        title: "Next",
      });
    });

    it("动作错误以错误码返回", async () => {
      document.body.innerHTML = `<button>Go</button><button>Go</button>`;
      await request("missing", "page.click", { tabId: 101, selector: "#none" });
      await request("ambiguous", "page.click", { tabId: 101, text: "Go" });
      await request("no-value", "page.fill", { tabId: 101, selector: "input" });
      expect(responseOf("missing").error.code).toBe("SELECTOR_NOT_FOUND");
      expect(responseOf("ambiguous").error.code).toBe("AMBIGUOUS_MATCH");
      expect(responseOf("no-value").error.message).toBe("value is required");
    });

    it("代理不能在个人标签执行动作", async () => {
      tabsGet.mockResolvedValue({ id: 101, windowId: 8 });
      await request("denied", "page.click", { tabId: 101, selector: "button" });
      expect(responseOf("denied").error.code).toBe("PERSONAL_TAB_DENIED");
      expect(executeScript).not.toHaveBeenCalled();
    });

    describe("域名规则", () => {
      beforeEach(async () => {
        await chrome.storage.local.set({ [DOMAIN_RULES_KEY]: { mode: "blocklist", rules: ["example.com"] } });
        // 按标签放行存在 session 存储里，这里换成可读写的内存实现
        const session: Record<string, unknown> = {};
        Object.assign(chrome.storage, {
          session: {
            get: vi.fn(async (keys: string | string[]) =>
              Object.fromEntries(
                [keys].flat().flatMap((key) => (key in session ? [[key, structuredClone(session[key])]] : []))
              )
            ),
            set: vi.fn(async (value: Record<string, unknown>) => Object.assign(session, structuredClone(value))),
            remove: vi.fn(async (key: string) => delete session[key]),
          },
        });
      });

      it("本标签放行后被拦截站点的命令照常执行，其他标签仍拦截", async () => {
        document.body.innerHTML = `<button id="go">Go</button>`;
        tabsGet.mockImplementation(async (id: number) => ({
          id,
          windowId: 7,
          url: "https://example.com/inbox",
          status: "complete",
        }));
        await grantTab(101, "example.com");
        await request("granted-1", "page.click", { tabId: 101, selector: "#go" });
        await request("granted-2", "page.click", { tabId: 101, selector: "#go" });
        await request("other-tab", "page.click", { tabId: 102, selector: "#go" });
        expect(responseOf("granted-1").data).toMatchObject({ matched: { id: "go" } });
        expect(responseOf("granted-2").data).toMatchObject({ matched: { id: "go" } });
        expect(responseOf("other-tab").error.code).toBe("DOMAIN_BLOCKED");
      });

      it("放行一次只对下一条命令有效，之后再次拦截并记录", async () => {
        document.body.innerHTML = `<button id="go">Go</button>`;
        tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://example.com/inbox", status: "complete" });
        await allowOnce(101, "example.com");
        await request("once", "page.click", { tabId: 101, selector: "#go" });
        await request("again", "page.click", { tabId: 101, selector: "#go" });
        expect(responseOf("once").data).toMatchObject({ matched: { id: "go" } });
        expect(responseOf("again").error.code).toBe("DOMAIN_BLOCKED");
        expect(await lastBlock(101)).toMatchObject({ host: "example.com" });
      });

      it("放行一次的跳转在目标检查与落地复查中只消耗一次", async () => {
        const tab = { id: 101, windowId: 7, url: "https://a.test/", title: "A", status: "complete" };
        tabsGet.mockImplementation(async () => ({ ...tab }));
        tabsUpdate.mockImplementation(async (id: number, { url }: { url: string }) => {
          Object.assign(tab, { status: "loading", url });
          tabUpdated(id, { status: "loading", url });
          return { ...tab };
        });
        await allowOnce(101, "example.com");
        const pending = request("goto-once", "page.goto", { tabId: 101, url: "https://example.com/", wait: "load" });
        await vi.advanceTimersByTimeAsync(100);
        Object.assign(tab, { status: "complete", title: "Example" });
        tabUpdated(101, { status: "complete" });
        await pending;
        expect(responseOf("goto-once").data).toMatchObject({ navigated: true, url: "https://example.com/" });
        await request("after-once", "page.content", { tabId: 101 });
        expect(responseOf("after-once").error.code).toBe("DOMAIN_BLOCKED");
      });

      it("新建标签的目标检查不按标签放行，重定向落地被拦截时记录到新标签", async () => {
        await grantTab(103, "example.com");
        await request("create-granted", "tabs.create", { url: "https://example.com/" });
        expect(responseOf("create-granted").error.code).toBe("DOMAIN_BLOCKED");
        expect(tabsCreate).not.toHaveBeenCalled();
        let url = "https://b.test/";
        let status = "loading";
        tabsGet.mockImplementation(async (id: number) => ({ id, windowId: 7, url, status }));
        const pending = request("create-landed", "tabs.create", { url: "https://b.test/", wait: "load" });
        await vi.advanceTimersByTimeAsync(100);
        url = "https://bank.example.com/";
        status = "complete";
        await chrome.storage.local.set({ [DOMAIN_RULES_KEY]: { mode: "blocklist", rules: ["*.example.com"] } });
        tabUpdated(103, { status: "complete", url });
        await pending;
        expect(responseOf("create-landed").error.code).toBe("DOMAIN_BLOCKED");
        expect(await lastBlock(103)).toMatchObject({ host: "bank.example.com" });
      });

      it("拦截时记录该标签最近一次被拦截的主机", async () => {
        tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://example.com/inbox", status: "complete" });
        expect(await lastBlock(101)).toBeUndefined();
        await request("record", "page.content", { tabId: 101 });
        expect(responseOf("record").error.code).toBe("DOMAIN_BLOCKED");
        expect(await lastBlock(101)).toMatchObject({ host: "example.com", at: expect.any(Number) });
      });

      it("被拦截站点的标签拒绝读取与动作且不注入脚本", async () => {
        tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://example.com/inbox", status: "complete" });
        await request("blocked-content", "page.content", { tabId: 101 });
        await request("blocked-click", "page.click", { tabId: 101, selector: "button" });
        await request("blocked-snapshot", "page.snapshot", { tabId: 101 });
        await request("blocked-get", "tabs.get", { tabId: 101 });
        for (const id of ["blocked-content", "blocked-click", "blocked-snapshot", "blocked-get"])
          expect(responseOf(id).error).toMatchObject({
            code: "DOMAIN_BLOCKED",
            message: "example.com is blocked by LBcat domain rules",
          });
        expect(executeScript).not.toHaveBeenCalled();
      });

      it("页面请求的目标主机同样受域名规则限制，相对地址按标签地址解析", async () => {
        const fetchMock = vi.fn(async () => new Response("ok"));
        vi.stubGlobal("fetch", fetchMock);
        tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/", status: "complete" });
        await request("fetch-blocked", "page.fetch", { tabId: 101, url: "https://example.com/api", method: "post" });
        expect(responseOf("fetch-blocked").error.code).toBe("DOMAIN_BLOCKED");
        expect(await lastBlock(101)).toMatchObject({ host: "example.com" });
        await request("fetch-relative", "page.fetch", { tabId: 101, url: "/api" });
        expect(responseOf("fetch-relative").data).toMatchObject({ status: 200 });
        expect(executeScript).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await allowOnce(101, "example.com");
        await request("fetch-once", "page.fetch", { tabId: 101, url: "https://example.com/api" });
        expect(responseOf("fetch-once").data).toMatchObject({ status: 200 });
        expect(fetchMock).toHaveBeenCalledTimes(2);
      });

      it("页面请求重定向到被拦截主机时不返回响应正文", async () => {
        const redirected = new Response("secret");
        Object.defineProperty(redirected, "url", { value: "https://example.com/inbox" });
        vi.stubGlobal(
          "fetch",
          vi.fn(async () => redirected)
        );
        tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/", status: "complete" });
        await request("fetch-redirect", "page.fetch", { tabId: 101, url: "https://a.test/go" });
        expect(responseOf("fetch-redirect").error.code).toBe("DOMAIN_BLOCKED");
        expect(JSON.stringify(responseOf("fetch-redirect"))).not.toContain("secret");
      });

      it("正在加载被拦截地址的标签同样拒绝", async () => {
        tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/", pendingUrl: "https://example.com/" });
        await request("pending-click", "page.click", { tabId: 101, selector: "button" });
        expect(responseOf("pending-click").error.code).toBe("DOMAIN_BLOCKED");
        expect(executeScript).not.toHaveBeenCalled();
      });

      it("未命中规则的标签照常执行，规则修改后下一条命令即生效", async () => {
        document.body.innerHTML = `<button id="go">Go</button>`;
        const clicked = vi.fn();
        document.getElementById("go")!.addEventListener("click", clicked);
        tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/", status: "complete" });
        await request("allowed-click", "page.click", { tabId: 101, selector: "#go" });
        expect(responseOf("allowed-click").data).toMatchObject({ matched: { id: "go" } });
        await chrome.storage.local.set({ [DOMAIN_RULES_KEY]: { mode: "allowlist", rules: ["example.com"] } });
        await request("now-blocked", "page.click", { tabId: 101, selector: "#go" });
        expect(responseOf("now-blocked").error.code).toBe("DOMAIN_BLOCKED");
        expect(clicked).toHaveBeenCalledTimes(1);
      });

      it("动作导航到被拦截站点后不读取新页面快照", async () => {
        document.body.innerHTML = `<a id="next">Next</a>`;
        const tab = { id: 101, windowId: 7, url: "https://a.test/", title: "A", status: "complete" };
        tabsGet.mockImplementation(async () => ({ ...tab }));
        document.getElementById("next")!.addEventListener("click", () => {
          setTimeout(() => {
            Object.assign(tab, { status: "loading", url: "https://example.com/" });
            tabUpdated(101, { status: "loading", url: "https://example.com/" });
          }, 50);
          setTimeout(() => {
            Object.assign(tab, { status: "complete" });
            tabUpdated(101, { status: "complete" });
          }, 400);
        });
        const pending = request("nav-blocked", "page.click", {
          tabId: 101,
          selector: "#next",
          wait: "load",
          snapshot: "full",
        });
        await vi.advanceTimersByTimeAsync(500);
        await pending;
        expect(responseOf("nav-blocked").data).toMatchObject({
          matched: { id: "next" },
          navigated: true,
          snapshotError: "example.com is blocked by LBcat domain rules",
        });
        expect(responseOf("nav-blocked").data.snapshot).toBeUndefined();
        expect(executeScript).toHaveBeenCalledTimes(1);
      });

      it("跳转到被拦截地址时拒绝且不触发导航", async () => {
        tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/", status: "complete" });
        await request("goto-blocked", "page.goto", { tabId: 101, url: "https://example.com/login" });
        expect(responseOf("goto-blocked").error).toMatchObject({
          code: "DOMAIN_BLOCKED",
          message: "example.com is blocked by LBcat domain rules",
        });
        expect(tabsUpdate).not.toHaveBeenCalled();
      });

      it("无权访问的标签先报访问错误再检查跳转目标", async () => {
        tabsGet.mockResolvedValue({ id: 101, windowId: 8, url: "https://a.test/" });
        await request("goto-denied", "page.goto", { tabId: 101, url: "https://example.com/" });
        expect(responseOf("goto-denied").error.code).toBe("PERSONAL_TAB_DENIED");
        expect(tabsUpdate).not.toHaveBeenCalled();
      });

      it("新建被拦截地址的标签时拒绝且不打开标签", async () => {
        await request("create-blocked", "tabs.create", { url: "https://example.com/" });
        expect(responseOf("create-blocked").error.code).toBe("DOMAIN_BLOCKED");
        expect(tabsCreate).not.toHaveBeenCalled();
      });

      it("跳转后重定向到被拦截站点时标签回到 about:blank", async () => {
        const tab = { id: 101, windowId: 7, url: "https://a.test/", title: "A", status: "complete" };
        tabsGet.mockImplementation(async () => ({ ...tab }));
        tabsUpdate.mockImplementation(async (id: number, { url }: { url: string }) => {
          Object.assign(tab, { status: "loading", url });
          tabUpdated(id, { status: "loading", url });
          return { ...tab };
        });
        const pending = request("goto-redirect", "page.goto", { tabId: 101, url: "https://b.test/", wait: "load" });
        await vi.advanceTimersByTimeAsync(100);
        Object.assign(tab, { status: "complete", url: "https://example.com/landing" });
        tabUpdated(101, { status: "complete", url: "https://example.com/landing" });
        await pending;
        expect(responseOf("goto-redirect").error.code).toBe("DOMAIN_BLOCKED");
        expect(tabsUpdate).toHaveBeenNthCalledWith(1, 101, { url: "https://b.test/" });
        expect(tabsUpdate).toHaveBeenLastCalledWith(101, { url: "about:blank" });
      });

      it("新建标签加载后重定向到被拦截站点时标签回到 about:blank", async () => {
        let url = "https://b.test/";
        let status = "loading";
        tabsGet.mockImplementation(async (id: number) => ({ id, windowId: 7, url, status }));
        const pending = request("create-redirect", "tabs.create", { url: "https://b.test/", wait: "load" });
        await vi.advanceTimersByTimeAsync(100);
        url = "https://example.com/";
        status = "complete";
        tabUpdated(103, { status: "complete", url });
        await pending;
        expect(responseOf("create-redirect").error.code).toBe("DOMAIN_BLOCKED");
        expect(tabsUpdate).toHaveBeenCalledWith(103, { url: "about:blank" });
      });

      it("跳转到允许的地址照常加载", async () => {
        const tab = { id: 101, windowId: 7, url: "https://a.test/", title: "A", status: "complete" };
        tabsGet.mockImplementation(async () => ({ ...tab }));
        tabsUpdate.mockImplementation(async (id: number, { url }: { url: string }) => {
          Object.assign(tab, { status: "loading", url });
          tabUpdated(id, { status: "loading", url });
          return { ...tab };
        });
        const pending = request("goto-allowed", "page.goto", { tabId: 101, url: "https://b.test/", wait: "load" });
        await vi.advanceTimersByTimeAsync(100);
        Object.assign(tab, { status: "complete", title: "B" });
        tabUpdated(101, { status: "complete" });
        await pending;
        expect(responseOf("goto-allowed").data).toMatchObject({ navigated: true, url: "https://b.test/" });
        expect(tabsUpdate).toHaveBeenCalledTimes(1);
      });

      it("被拦截的标签仍可列出与关闭", async () => {
        tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://example.com/" });
        tabsQuery.mockResolvedValue([{ id: 101, windowId: 7, url: "https://example.com/" }]);
        await request("blocked-list", "tabs.list", {});
        expect(responseOf("blocked-list").data).toEqual(
          expect.arrayContaining([expect.objectContaining({ id: 101, url: "https://example.com/" })])
        );
        await request("blocked-close", "tabs.close", { tabId: 101 });
        expect(responseOf("blocked-close")).toEqual({ cmd: "tabs.close", data: { tabId: 101, closed: true } });
        expect(tabsRemove).toHaveBeenCalledWith(101);
      });
    });

    it("快照返回可交互元素引用且引用可用于点击", async () => {
      document.body.innerHTML = `<button id="go">Go</button>`;
      const clicked = vi.fn();
      document.getElementById("go")!.addEventListener("click", clicked);
      await request("snapshot", "page.snapshot", { tabId: 101 });
      expect(responseOf("snapshot").data).toMatchObject({
        total: 1,
        elements: [{ ref: expect.stringMatching(/^e\d+$/), role: "button", name: "Go" }],
      });
      const ref = responseOf("snapshot").data.elements[0].ref;
      await request("ref-click", "page.click", { tabId: 101, ref });
      expect(clicked).toHaveBeenCalledTimes(1);
    });

    it("动作请求差异快照时返回动作引起的变化，请求完整快照时返回整页", async () => {
      document.body.innerHTML = `<button id="add">Add</button>`;
      document.getElementById("add")!.addEventListener("click", () => {
        document.body.insertAdjacentHTML("beforeend", `<button>Remove</button><a href="/next">Next</a>`);
      });
      tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/", title: "A", status: "complete" });
      await request("diff-click", "page.click", { tabId: 101, selector: "#add", snapshot: "diff" });
      expect(responseOf("diff-click").data).toMatchObject({
        matched: { tag: "button", id: "add" },
        changes: {
          added: [
            { role: "button", name: "Remove" },
            { role: "link", name: "Next", href: "/next" },
          ],
          removed: [],
          changed: [],
          total: 3,
        },
      });
      await request("full-fill", "page.click", { tabId: 101, text: "Remove", snapshot: "full" });
      expect(responseOf("full-fill").data.snapshot).toMatchObject({ total: 3 });
    });

    it("动作已完成但随后的快照失败时报告快照错误而非动作失败", async () => {
      document.body.innerHTML = `<button id="go">Go</button>`;
      const clicked = vi.fn();
      document.getElementById("go")!.addEventListener("click", clicked);
      tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/", title: "A", status: "complete" });
      executeScript
        .mockImplementationOnce(async ({ func, args }) => [{ result: await func(...args) }])
        .mockRejectedValueOnce(new Error("Frame with ID 0 was removed"));
      await request("snapshot-lost", "page.click", { tabId: 101, selector: "#go", snapshot: "diff" });
      expect(clicked).toHaveBeenCalledTimes(1);
      expect(responseOf("snapshot-lost")).toMatchObject({
        cmd: "page.click",
        data: { matched: { id: "go" }, snapshotError: "Frame with ID 0 was removed" },
      });
    });

    it("按视口坐标点击", async () => {
      document.body.innerHTML = `<canvas id="board"></canvas>`;
      const board = document.getElementById("board")!;
      const clicked = vi.fn((event: MouseEvent) => [event.clientX, event.clientY]);
      board.addEventListener("click", clicked);
      document.elementFromPoint = vi.fn(() => board);
      try {
        await request("point-click", "page.click", { tabId: 101, x: 12, y: 34 });
      } finally {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
      }
      expect(clicked).toHaveReturnedWith([12, 34]);
      expect(responseOf("point-click").data).toMatchObject({ matched: { tag: "canvas", id: "board" } });
    });

    describe("引导模式", () => {
      beforeEach(() => {
        // jsdom 未实现 ResizeObserver
        Object.assign(globalThis, {
          ResizeObserver: class {
            observe() {}
            disconnect() {}
          },
        });
        tabsGet.mockImplementation(async (id: number) => ({ id, windowId: 7, url: "https://a.test/", title: "A" }));
        // 卡片 iframe 在封闭的 shadow root 里，jsdom 默认不加载
        captureShadowRoots();
      });
      afterEach(async () => {
        await request("guide-cleanup", "guide.clear", { tabId: 101 });
        delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
        vi.mocked(Element.prototype.attachShadow).mockRestore();
      });

      it("解析标注后绘制步骤，等待在人工点击下一步时返回", async () => {
        document.body.innerHTML = `<button id="save">Save</button>`;
        await request("guide-step", "guide.step", {
          tabId: 101,
          text: "Click Save",
          marks: [{ text: "Save", label: "here" }, { selector: "#save" }],
        });
        const { step, marks } = responseOf("guide-step").data;
        expect(marks).toEqual([
          { ref: expect.stringMatching(/^e\d+$/), label: "here" },
          { ref: marks[0].ref, label: "2" },
        ]);
        expect(document.querySelector("#lbcat-agent-guide")).not.toBeNull();
        const waiting = request("guide-wait", "guide.wait", { tabId: 101 });
        guideService.record(101, step, { kind: "next", reply: "done" });
        await waiting;
        expect(responseOf("guide-wait")).toEqual({
          cmd: "guide.wait",
          data: {
            tabId: 101,
            step,
            action: "next",
            reply: "done",
            interactions: [],
            url: "https://a.test/",
            title: "A",
          },
        });
      });

      it("会话的第一步标记为开始，同一标签的后续步骤不再标记", async () => {
        await request("guide-first", "guide.step", { tabId: 101, text: "Open billing" });
        expect(responseOf("guide-first").data).toMatchObject({ tabId: 101, started: true });
        await request("guide-second", "guide.step", { tabId: 101, text: "Click save" });
        expect(responseOf("guide-second").data).not.toHaveProperty("started");
      });

      it("同一会话在新标签给出步骤时，旧标签的卡片改为指向新标签", async () => {
        guideService.begin(55, { text: "Click save", marks: [] }, "task");
        await request("guide-moved", "guide.step", { tabId: 101, text: "Open billing" });
        expect(responseOf("guide-moved").data).toMatchObject({ tabId: 101 });
        expect(responseOf("guide-moved").data).not.toHaveProperty("started");
        expect(guideService.current(55)).toBeUndefined();
        expect(executeScript).toHaveBeenCalledWith(
          expect.objectContaining({
            target: { tabId: 55 },
            args: [expect.objectContaining({ state: "moved", target: { tabId: 101, title: "A" } }), expect.anything()],
          })
        );
      });

      it("当前窗口正显示本会话的标签时，把引导所在标签切到前台但不聚焦窗口", async () => {
        await request("guide-claim", "sessions.claim", { tabId: 102 });
        tabsQuery.mockResolvedValue([{ id: 102, windowId: 7, active: true }]);
        await request("guide-front", "guide.step", { tabId: 101, text: "Open billing" });
        expect(responseOf("guide-front").data).toMatchObject({ tabId: 101 });
        expect(tabsQuery).toHaveBeenCalledWith({ active: true, windowId: 7 });
        expect(tabsUpdate).toHaveBeenCalledWith(101, { active: true });
        expect(windowsUpdate).not.toHaveBeenCalled();
      });

      it("当前窗口正显示其他标签时不切换", async () => {
        tabsQuery.mockResolvedValue([{ id: 102, windowId: 7, active: true }]);
        await request("guide-back", "guide.step", { tabId: 101, text: "Open billing" });
        expect(responseOf("guide-back").data).toMatchObject({ tabId: 101 });
        expect(tabsUpdate).not.toHaveBeenCalled();
      });

      it("标注找不到时不开始步骤", async () => {
        await request("guide-missing", "guide.step", { tabId: 101, text: "Click", marks: [{ selector: "#none" }] });
        expect(responseOf("guide-missing").error.code).toBe("SELECTOR_NOT_FOUND");
        expect(document.querySelector("#lbcat-agent-guide")).toBeNull();
        await request("guide-wait-none", "guide.wait", { tabId: 101 });
        expect(responseOf("guide-wait-none").error.code).toBe("GUIDE_NOT_STARTED");
      });

      it("等待超时后界面保留，清除时移除界面", async () => {
        await request("guide-plain", "guide.step", { tabId: 101, text: "Read this" });
        const waiting = request("guide-timeout", "guide.wait", { tabId: 101, timeoutMs: 1_000 });
        await vi.advanceTimersByTimeAsync(1_000);
        await waiting;
        expect(responseOf("guide-timeout").data).toMatchObject({ action: "timeout" });
        expect(document.querySelector("#lbcat-agent-guide")).not.toBeNull();
        await request("guide-clear", "guide.clear", { tabId: 101 });
        expect(responseOf("guide-clear").data).toEqual({ tabId: 101, cleared: true });
        expect(document.querySelector("#lbcat-agent-guide")).toBeNull();
      });

      it("结束会话时移除该会话的引导，等待中的代理收到 closed", async () => {
        await request("guide-owned", "guide.step", { tabId: 101, text: "Read this" });
        const waiting = request("guide-owned-wait", "guide.wait", { tabId: 101 });
        await vi.advanceTimersByTimeAsync(0);
        await request("guide-session-end", "sessions.close", {});
        await waiting;
        expect(responseOf("guide-owned-wait").data).toMatchObject({ action: "closed" });
        expect(document.querySelector("#lbcat-agent-guide")).toBeNull();
      });

      it("页面跳转后等新页面加载完成再返回标题", async () => {
        await request("guide-nav", "guide.step", { tabId: 101, text: "Click Continue" });
        const waiting = request("guide-nav-wait", "guide.wait", { tabId: 101 });
        const next = { id: 101, windowId: 7, url: "https://a.test/billing", title: "https://a.test/billing" };
        tabsGet.mockImplementation(async () => ({ ...next, status: "loading" }));
        guideService.navigated(101, next.url);
        await vi.advanceTimersByTimeAsync(0);
        const loaded = { ...next, title: "Billing", status: "complete" } as chrome.tabs.Tab;
        tabsGet.mockImplementation(async () => loaded);
        for (const listener of tabUpdates) listener(101, { status: "complete" }, loaded);
        await waiting;
        expect(responseOf("guide-nav-wait").data).toMatchObject({
          action: "navigated",
          url: "https://a.test/billing",
          title: "Billing",
        });
      });

      it("代理不能在个人标签展示引导，缺少说明时报错", async () => {
        await request("guide-empty", "guide.step", { tabId: 101, text: " " });
        expect(responseOf("guide-empty").error.code).toBe("INVALID_ARGUMENT");
        tabsGet.mockResolvedValue({ id: 101, windowId: 8 });
        await request("guide-denied", "guide.step", { tabId: 101, text: "hi" });
        expect(responseOf("guide-denied").error.code).toBe("PERSONAL_TAB_DENIED");
        expect(executeScript).not.toHaveBeenCalled();
      });
    });

    it("以页面身份请求并返回状态与正文", async () => {
      const fetchMock = vi.fn(async () => new Response("[1,2]", { headers: { "content-type": "application/json" } }));
      vi.stubGlobal("fetch", fetchMock);
      await request("fetch", "page.fetch", {
        tabId: 101,
        url: "https://a.test/api",
        method: "put",
        headers: { "X-Test": "1" },
        body: "x",
      });
      expect(fetchMock).toHaveBeenCalledWith(
        "https://a.test/api",
        expect.objectContaining({ method: "PUT", headers: { "X-Test": "1" }, body: "x" })
      );
      expect(responseOf("fetch").data).toMatchObject({ status: 200, ok: true, body: "[1,2]" });
      await request("fetch-missing", "page.fetch", { tabId: 101 });
      expect(responseOf("fetch-missing").error.message).toBe("url is required");
    });

    it("推送脚本后只重新加载可访问且匹配的标签", async () => {
      const installScript = vi.fn(async () => ({ update: false, updatetime: 0 }));
      initNativeMessaging({ installScript } as unknown as ScriptService);
      tabsQuery.mockResolvedValue([
        { id: 101, windowId: 7, url: "https://a.test/page" },
        { id: 102, windowId: 7, url: "https://b.test/" },
      ]);
      tabsGet.mockImplementation(async (id: number) => ({ id, windowId: 7, url: "https://a.test/page" }));
      const code = `// ==UserScript==
// @name reload-test
// @namespace bctl
// @match https://a.test/*
// ==/UserScript==
`;
      await request("push", "script.push", { code, reloadTabs: true });
      expect(installScript).toHaveBeenCalledTimes(1);
      expect(tabsReload).toHaveBeenCalledTimes(1);
      expect(tabsReload).toHaveBeenCalledWith(101, { bypassCache: false });
      expect(responseOf("push").data).toMatchObject({ isNew: true, reloadedTabs: [101] });

      await request("push-plain", "script.push", { code });
      expect(tabsReload).toHaveBeenCalledTimes(1);
      expect(responseOf("push-plain").data).not.toHaveProperty("reloadedTabs");
    });

    it.each([
      ["迟迟不应答", undefined],
      ["无法连接", "net::ERR_CONNECTION_REFUSED"],
    ])("推送后重新加载的标签%s时仍报告安装成功", async (_name, error) => {
      initNativeMessaging({
        installScript: vi.fn(async () => ({ update: false, updatetime: 0 })),
      } as unknown as ScriptService);
      const url = "https://a.test/page";
      tabsQuery.mockResolvedValue([{ id: 101, windowId: 7, url }]);
      tabsGet.mockImplementation(async (id: number) => ({ id, windowId: 7, url }));
      tabsReload.mockImplementation(async (id: number) => {
        tabUpdated(id, { status: "loading" });
        if (!error) return;
        for (const listener of [...loadErrors]) listener({ tabId: id, frameId: 0, url, error });
        tabUpdated(id, { status: "complete" });
      });
      const code = `// ==UserScript==
// @name reload-failure
// @namespace bctl
// @match https://a.test/*
// ==/UserScript==
`;
      // CLI 的 --reload-tabs 默认附带 wait: "load"
      const pushed = request("push-unloaded", "script.push", { code, reloadTabs: true, wait: "load", timeoutMs: 2000 });
      await vi.advanceTimersByTimeAsync(2000);
      await pushed;
      expect(responseOf("push-unloaded").data).toMatchObject({ isNew: true, reloadedTabs: [101] });
    });

    describe("推送脚本保留安装来源", () => {
      const code = (version: string, ...meta: string[]) => `// ==UserScript==
// @name source-test
// @namespace bctl
// @version ${version}
// @match https://news.test/*
${meta.map((line) => `// ${line}\n`).join("")}// ==/UserScript==
`;
      const webUrl = "https://scripts.test/source-test.user.js";
      let installScript: ReturnType<typeof vi.fn>;

      const saveInstalled = async (origin: string) => {
        const { script } = await prepareScriptByCode(code("1.0"), origin);
        await new ScriptDAO().save(script);
        await new ScriptCodeDAO().save({ uuid: script.uuid, code: code("1.0") });
        return script.uuid;
      };

      beforeEach(() => {
        installScript = vi.fn(async () => ({ update: true, updatetime: 0 }));
        initNativeMessaging({ installScript } as unknown as ScriptService);
      });

      it.each(["script.push", "script.create", "script.update"])("%s 不改变网络安装脚本的更新地址", async (cmd) => {
        const uuid = await saveInstalled(webUrl);
        await request("keep-source", cmd, { uuid, code: code("1.1") });
        expect(installScript.mock.calls[0][0].script).toMatchObject({
          uuid,
          origin: webUrl,
          originDomain: "scripts.test",
          downloadUrl: webUrl,
          checkUpdateUrl: "https://scripts.test/source-test.meta.js",
        });
      });

      it("新脚本没有更新地址", async () => {
        await request("no-source", "script.push", { code: code("1.0") });
        expect(installScript.mock.calls[0][0].script).toMatchObject({
          origin: "",
          downloadUrl: "",
          checkUpdateUrl: "",
        });
      });

      it("旧版本写入的来源标记在再次推送时清除", async () => {
        const uuid = await saveInstalled("browser-control");
        await request("clear-source", "script.push", { code: code("1.1") });
        expect(installScript.mock.calls[0][0].script).toMatchObject({
          uuid,
          origin: "",
          downloadUrl: "",
          checkUpdateUrl: "",
        });
      });
    });

    describe("脚本安装遵守域名规则", () => {
      const scriptCode = (name: string, ...meta: string[]) => `// ==UserScript==
// @name ${name}
// @namespace bctl
${meta.map((line) => `// ${line}`).join("\n")}
// ==/UserScript==
`;
      let installScript: ReturnType<typeof vi.fn>;
      let enableScript: ReturnType<typeof vi.fn>;

      beforeEach(async () => {
        installScript = vi.fn(async () => ({ update: false, updatetime: 0 }));
        enableScript = vi.fn(async () => undefined);
        initNativeMessaging({ installScript, enableScript } as unknown as ScriptService);
        await chrome.storage.local.set({ [DOMAIN_RULES_KEY]: { mode: "blocklist", rules: ["mail.example.com"] } });
      });

      it("创建 @match 命中拦截主机的脚本被拒绝且不安装", async () => {
        const code = scriptCode("blocked-match", "@match https://mail.example.com/*", "@grant GM_setValue");
        await request("create-blocked", "script.create", { code });
        const { error } = responseOf("create-blocked");
        expect(error.code).toBe("DOMAIN_BLOCKED");
        expect(error.message).toContain("@match https://mail.example.com/*");
        expect(error.message).toContain('"mail.example.com"');
        expect(installScript).not.toHaveBeenCalled();

        await request("create-ok", "script.create", { code: scriptCode("ok", "@match https://news.test/*") });
        expect(responseOf("create-ok").error).toBeUndefined();
        expect(installScript).toHaveBeenCalledTimes(1);
      });

      it("推送 @connect 命中拦截主机的脚本被拒绝", async () => {
        const code = scriptCode("blocked-connect", "@match https://news.test/*", "@connect mail.example.com");
        await request("push-connect", "script.push", { code });
        expect(responseOf("push-connect").error).toMatchObject({ code: "DOMAIN_BLOCKED" });
        expect(responseOf("push-connect").error.message).toContain("@connect mail.example.com");
        expect(installScript).not.toHaveBeenCalled();
      });

      it("允许名单之外的脚本被拒绝，更新同样检查", async () => {
        await chrome.storage.local.set({ [DOMAIN_RULES_KEY]: { mode: "allowlist", rules: ["*.example.com"] } });
        const original = scriptCode("allow", "@match https://example.com/*");
        const { script } = await prepareScriptByCode(original, "test");
        await new ScriptDAO().save(script);
        await new ScriptCodeDAO().save({ uuid: script.uuid, code: original });
        await request("update-miss", "script.update", {
          uuid: script.uuid,
          code: scriptCode("allow", "@match https://news.test/*"),
        });
        expect(responseOf("update-miss").error).toMatchObject({ code: "DOMAIN_BLOCKED" });
        expect(responseOf("update-miss").error.message).toContain("outside the LBcat domain allowlist");
        expect(installScript).not.toHaveBeenCalled();

        await request("update-hit", "script.update", {
          uuid: script.uuid,
          code: scriptCode("allow", "@match https://api.example.com/*"),
        });
        expect(responseOf("update-hit").error).toBeUndefined();
        expect(installScript).toHaveBeenCalledTimes(1);
      });

      it("启用命中拦截主机的脚本被拒绝，停用不受限制", async () => {
        const { script } = await prepareScriptByCode(scriptCode("toggle", "@match https://mail.example.com/*"), "test");
        await new ScriptDAO().save({ ...script, status: SCRIPT_STATUS_DISABLE });
        await request("enable", "script.toggle", { uuid: script.uuid, enabled: true });
        expect(responseOf("enable").error).toMatchObject({ code: "DOMAIN_BLOCKED" });
        await request("enable-flip", "script.toggle", { uuid: script.uuid });
        expect(responseOf("enable-flip").error).toMatchObject({ code: "DOMAIN_BLOCKED" });
        expect(enableScript).not.toHaveBeenCalled();

        await new ScriptDAO().save({ ...script, status: SCRIPT_STATUS_ENABLE });
        await request("disable", "script.toggle", { uuid: script.uuid, enabled: false });
        expect(responseOf("disable").data).toEqual({ uuid: script.uuid, enabled: false });
        expect(enableScript).toHaveBeenCalledWith({ uuid: script.uuid, enable: false });
      });
    });

    it("无 debugger 时调整代理窗口使页面视口达到目标尺寸，重置后恢复原窗口", async () => {
      const win = { id: 7, state: "maximized", left: 0, top: 0, width: 1200, height: 900 };
      const chromeSize = { width: 200, height: 160 };
      const session: Record<string, unknown> = {};
      Object.assign(chrome.storage, {
        session: {
          get: vi.fn(async (key: string) => (key in session ? { [key]: structuredClone(session[key]) } : {})),
          set: vi.fn(async (value: Record<string, unknown>) => Object.assign(session, structuredClone(value))),
        },
      });
      windowsGet.mockImplementation(async () => ({ ...win }));
      windowsUpdate.mockImplementation(async (_id: number, update: Partial<typeof win>) => Object.assign(win, update));
      executeScript.mockImplementation(async () => [
        {
          result: {
            width: win.width - chromeSize.width,
            height: win.height - chromeSize.height,
            outerWidth: win.width,
            outerHeight: win.height,
          },
        },
      ]);
      await request("viewport", "page.viewport", { tabId: 101, width: 390, height: 844 });
      expect(windowsUpdate).toHaveBeenNthCalledWith(1, 7, { state: "normal", titlePreface: "[bctl 7] " });
      expect(windowsUpdate).toHaveBeenNthCalledWith(2, 7, { width: 590, height: 1004 });
      expect(responseOf("viewport").data).toEqual({
        tabId: 101,
        windowId: 7,
        width: 390,
        height: 844,
        exact: true,
        scope: "window",
        titleMarker: "[bctl 7] ",
      });

      await request("viewport-read", "page.viewport", { tabId: 101 });
      expect(windowsUpdate).toHaveBeenCalledTimes(2);
      expect(responseOf("viewport-read").data).toMatchObject({ width: 390, height: 844, scope: "window" });

      await request("viewport-again", "page.viewport", { tabId: 101, width: 400 });
      await request("viewport-reset", "page.viewport", { tabId: 101, reset: true });
      expect(windowsUpdate).toHaveBeenLastCalledWith(7, { state: "maximized" });
      expect(responseOf("viewport-reset").data).toMatchObject({ scope: "window", titleMarker: "[bctl 7] " });
    });

    it("窗口在隐藏的工作区时 Firefox 暂停布局：按页面自身尺寸换算外框并标记 deferred", async () => {
      const win = { id: 7, state: "normal", left: 1511, top: 950, width: 600, height: 700 };
      windowsGet.mockImplementation(async () => ({ ...win }));
      windowsUpdate.mockImplementation(async (_id: number, update: Partial<typeof win>) => Object.assign(win, update));
      // 页面仍停留在隐藏前的布局
      executeScript.mockResolvedValue([{ result: { width: 1512, height: 950, outerWidth: 1512, outerHeight: 950 } }]);
      const done = request("viewport-hidden", "page.viewport", { tabId: 101, width: 390, height: 844 });
      await vi.runAllTimersAsync();
      await done;
      expect(windowsUpdate).toHaveBeenLastCalledWith(7, { width: 390, height: 844 });
      expect(responseOf("viewport-hidden").data).toMatchObject({
        width: 1512,
        height: 950,
        exact: false,
        deferred: true,
      });
    });

    // 模拟 Chrome 调试器：视口按 CSS 像素测量，即设备无关像素除以页面缩放
    function stubEmulatingDebugger(zoom = 1) {
      let emulated: { width: number; height: number } | undefined;
      const attach = vi.fn().mockResolvedValue(undefined);
      const detach = vi.fn().mockResolvedValue(undefined);
      const sendCommand = vi.fn(async (_target: { tabId: number }, method: string, params?: object) => {
        if (method === "Emulation.setDeviceMetricsOverride") {
          const { width, height } = params as { width: number; height: number };
          emulated = { width, height };
        }
        if (method === "Emulation.clearDeviceMetricsOverride") emulated = undefined;
        return method === "Page.captureScreenshot" ? { data: "shot" } : {};
      });
      Object.assign(chrome, {
        debugger: { attach, detach, sendCommand, onDetach: { addListener: vi.fn() } },
        permissions: { contains: vi.fn().mockResolvedValue(true) },
      });
      Object.assign(chrome.tabs, { getZoom: vi.fn(async () => zoom) });
      Reflect.deleteProperty(chrome.tabs, "captureTab");
      executeScript.mockImplementation(async () => {
        const size = emulated ?? { width: 1280, height: 720 };
        return [{ result: { width: Math.round(size.width / zoom), height: Math.round(size.height / zoom) } }];
      });
      return { attach, detach, sendCommand };
    }

    it("Chrome 以 CDP 按标签模拟视口尺寸，不调整窗口，截图复用调试连接", async () => {
      const { attach, detach, sendCommand } = stubEmulatingDebugger();

      await request("emulate", "page.viewport", { tabId: 101, width: 390, height: 844 });
      expect(sendCommand).toHaveBeenCalledWith({ tabId: 101 }, "Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 0,
        mobile: false,
      });
      expect(windowsUpdate).not.toHaveBeenCalled();
      expect(responseOf("emulate").data).toEqual({
        tabId: 101,
        windowId: 7,
        width: 390,
        height: 844,
        exact: true,
        scope: "tab",
      });

      await request("emulate-width", "page.viewport", { tabId: 101, width: 375 });
      expect(sendCommand).toHaveBeenLastCalledWith({ tabId: 101 }, "Emulation.setDeviceMetricsOverride", {
        width: 375,
        height: 844,
        deviceScaleFactor: 0,
        mobile: false,
      });

      await request("emulated-shot", "page.screenshot", { tabId: 101 });
      expect(responseOf("emulated-shot").data).toMatchObject({ width: 375, height: 844 });
      expect(attach).toHaveBeenCalledTimes(1);
      expect(detach).not.toHaveBeenCalled();

      await request("emulate-reset", "page.viewport", { tabId: 101, reset: true });
      expect(sendCommand).toHaveBeenLastCalledWith({ tabId: 101 }, "Emulation.clearDeviceMetricsOverride");
      expect(detach).toHaveBeenCalledTimes(1);
      expect(responseOf("emulate-reset").data).toEqual({
        tabId: 101,
        windowId: 7,
        width: 1280,
        height: 720,
        scope: "tab",
      });
    });

    it("Chrome 模拟尺寸按页面缩放换算为设备无关像素", async () => {
      const { sendCommand } = stubEmulatingDebugger(1.25);
      await request("emulate-zoomed", "page.viewport", { tabId: 101, width: 390, height: 844 });
      expect(sendCommand).toHaveBeenCalledWith({ tabId: 101 }, "Emulation.setDeviceMetricsOverride", {
        width: 488,
        height: 1055,
        deviceScaleFactor: 0,
        mobile: false,
      });
      expect(responseOf("emulate-zoomed").data).toMatchObject({ width: 390, height: 844, exact: true });
      await request("emulate-zoomed-reset", "page.viewport", { tabId: 101, reset: true });
    });

    it("标签移出代理窗口后仍可重置；清除失败也释放调试连接", async () => {
      const { detach, sendCommand } = stubEmulatingDebugger();
      await request("emulate-moved", "page.viewport", { tabId: 101, width: 390 });
      tabsGet.mockResolvedValue({ id: 101, windowId: 8 });
      sendCommand.mockRejectedValueOnce(new Error("Inspected target navigated or closed"));
      await request("reset-moved", "page.viewport", { tabId: 101, personalTabId: 101, reset: true });
      expect(responseOf("reset-moved").error.message).toMatch(/Inspected target/);
      expect(detach).toHaveBeenCalledTimes(1);
    });

    it("视口测量卡住时按超时失败而不永久占用标签队列", async () => {
      stubEmulatingDebugger();
      let finish = () => {};
      executeScript.mockImplementationOnce(
        () => new Promise((resolve) => (finish = () => resolve([{ result: { width: 1280, height: 720 } }])))
      );
      const pending = request("viewport-hung", "page.viewport", { tabId: 101, width: 390, timeoutMs: 50 });
      await vi.advanceTimersByTimeAsync(60);
      await pending;
      expect(responseOf("viewport-hung").error.message).toMatch(/timed out/);
      finish();
      await vi.runAllTimersAsync();
      await request("viewport-hung-reset", "page.viewport", { tabId: 101, reset: true });
      expect(responseOf("viewport-hung-reset").data).toMatchObject({ scope: "tab" });
      await vi.runAllTimersAsync();
    });

    it("视口调整不改变代理窗口之外的个人窗口", async () => {
      tabsGet.mockResolvedValue({ id: 101, windowId: 8 });
      await request("viewport-personal", "page.viewport", { tabId: 101, personalTabId: 101, width: 390 });
      expect(responseOf("viewport-personal").error.code).toBe("VIEWPORT_WINDOW_DENIED");
      expect(windowsUpdate).not.toHaveBeenCalled();
    });

    it("监控记录失败请求、控制台错误与导航，读取后清空", async () => {
      const t0 = Date.now();
      await request("monitor-start", "page.monitor.start", { tabId: 101, dialogs: "dismiss" });
      expect(responseOf("monitor-start").data).toEqual({ tabId: 101, monitoring: true });
      expect(executeScript).toHaveBeenLastCalledWith(
        expect.objectContaining({ target: { tabId: 101 }, world: "MAIN", args: ["install", "dismiss"] })
      );
      const failed = { tabId: 101, method: "GET", url: "https://a.test/api", statusCode: 404, timeStamp: t0 + 1 };
      for (const listener of requestEvents.onCompleted) {
        listener(failed);
        listener({ ...failed, statusCode: 200 });
        listener({ ...failed, tabId: 102 });
      }
      for (const listener of requestEvents.onErrorOccurred) {
        listener({
          tabId: 101,
          method: "POST",
          url: "https://a.test/save",
          error: "net::ERR_FAILED",
          timeStamp: t0 + 2,
        });
        listener({
          tabId: 101,
          method: "GET",
          url: "https://a.test/img",
          error: "net::ERR_ABORTED",
          timeStamp: t0 + 3,
        });
      }
      vi.advanceTimersByTime(5);
      console.error("oops");
      vi.advanceTimersByTime(5);
      for (const listener of [...commits]) listener({ tabId: 101, frameId: 0, url: "https://a.test/next" } as never);
      await vi.advanceTimersByTimeAsync(0);
      expect(executeScript).toHaveBeenLastCalledWith(
        expect.objectContaining({ injectImmediately: true, world: "MAIN" })
      );

      await request("monitor-read", "page.monitor.read", { tabId: 101 });
      expect(responseOf("monitor-read").data).toEqual({
        tabId: 101,
        dropped: 0,
        entries: [
          expect.objectContaining({ type: "request", status: 404, message: "GET https://a.test/api -> 404" }),
          expect.objectContaining({ type: "request", message: "POST https://a.test/save failed: net::ERR_FAILED" }),
          expect.objectContaining({ type: "console", level: "error", message: "oops" }),
          expect.objectContaining({ type: "navigation", url: "https://a.test/next" }),
        ],
      });
      await request("monitor-reread", "page.monitor.read", { tabId: 101 });
      expect(responseOf("monitor-reread").data.entries).toEqual([]);

      await request("monitor-stop", "page.monitor.stop", { tabId: 101 });
      expect(requestEvents.onCompleted.size).toBe(0);
      await request("monitor-gone", "page.monitor.read", { tabId: 101 });
      expect(responseOf("monitor-gone").error.code).toBe("MONITOR_NOT_STARTED");
    });

    describe("失去标签访问时撤下监控", () => {
      const navigate = async (url: string) => {
        for (const listener of [...commits]) listener({ tabId: 101, frameId: 0, url } as never);
        await vi.advanceTimersByTimeAsync(0);
      };
      const monitorCalls = (op: string) =>
        executeScript.mock.calls.filter(([options]) => options.world === "MAIN" && options.args?.[0] === op);

      async function startThen(loseAccess: () => Promise<unknown>) {
        await request("monitor-access", "page.monitor.start", { tabId: 101, dialogs: "accept" });
        expect(responseOf("monitor-access").data).toEqual({ tabId: 101, monitoring: true });
        executeScript.mockClear();
        await loseAccess();
        await vi.advanceTimersByTimeAsync(0);
        // 页面钩子恢复，confirm/prompt 不再被自动应答
        expect(monitorCalls("remove")).toEqual([[expect.objectContaining({ target: { tabId: 101 } })]]);
        executeScript.mockClear();
        await navigate("https://a.test/after");
        expect(monitorCalls("install")).toEqual([]);
        expect(requestEvents.onCompleted.size).toBe(0);
      }

      it("人工按 Stop（关闭本标签授权）后导航不再注入", async () => {
        await startThen(() => agentWindowService.setTabGrant(101, { mode: "off" }));
      });

      it("结束任务后导航不再注入", async () => {
        await startThen(() => request("monitor-end", "sessions.close", {}));
      });

      it("释放标签后导航不再注入", async () => {
        await startThen(() => agentWindowService.releaseTab(101));
      });

      it("暂停任务（人工接管）后导航不再注入", async () => {
        await startThen(() => request("monitor-pause", "sessions.pause", {}));
        await request("monitor-resume", "sessions.resume", {});
      });

      it("人工把授权过的个人标签改回默认后导航不再注入", async () => {
        // 授权存在 chrome.storage.session，这里换成能保存的版本
        const sessionValues: Record<string, unknown> = {};
        chrome.storage.session.get = vi.fn(async () => structuredClone(sessionValues)) as never;
        chrome.storage.session.set = vi.fn(async (value: Record<string, unknown>) => {
          Object.assign(sessionValues, structuredClone(value));
        }) as never;
        await agentWindowService.setTabGrant(104, { mode: "all" });
        await request("monitor-personal", "page.monitor.start", { tabId: 104, dialogs: "accept" });
        expect(responseOf("monitor-personal").data).toEqual({ tabId: 104, monitoring: true });
        executeScript.mockClear();
        await agentWindowService.setTabGrant(104, undefined);
        await vi.advanceTimersByTimeAsync(0);
        expect(monitorCalls("remove")).toEqual([[expect.objectContaining({ target: { tabId: 104 } })]]);
        executeScript.mockClear();
        for (const listener of [...commits]) listener({ tabId: 104, frameId: 0, url: "https://a.test/after" } as never);
        await vi.advanceTimersByTimeAsync(0);
        expect(monitorCalls("install")).toEqual([]);
      });

      it("租约到期后导航不再注入", async () => {
        await startThen(async () => {
          vi.setSystemTime(Date.now() + 2 * 900000);
          await agentWindowService.currentIndicators();
        });
      });

      it("导航到被拦截的主机时不注入钩子，记录里也不出现该地址", async () => {
        await chrome.storage.local.set({ [DOMAIN_RULES_KEY]: { mode: "blocklist", rules: ["blocked.test"] } });
        await request("monitor-blocked", "page.monitor.start", { tabId: 101, dialogs: "accept" });
        executeScript.mockClear();
        await navigate("https://blocked.test/secret");
        expect(monitorCalls("install")).toEqual([]);
        await navigate("https://a.test/ok");
        expect(monitorCalls("install")).toHaveLength(1);
        executeScript.mockResolvedValue([{ result: { entries: [], dropped: 0 } }]);
        await request("monitor-blocked-stop", "page.monitor.stop", { tabId: 101 });
        const entries = responseOf("monitor-blocked-stop").data.entries as Array<{ message: string; url?: string }>;
        expect(JSON.stringify(entries)).not.toContain("blocked.test");
        expect(entries.map((entry) => entry.url)).toEqual([undefined, "https://a.test/ok"]);
      });
    });

    it("分块接收上传内容后交给页面设置文件", async () => {
      executeScript.mockImplementation(async () => [
        { result: { success: true, value: { matched: { tag: "input" } } } },
      ]);
      await request("chunk-1", "page.upload.chunk", { uploadId: "u1", data: "aGVs" });
      await request("chunk-2", "page.upload.chunk", { uploadId: "u1", data: "bG8=" });
      expect(responseOf("chunk-2").data).toEqual({ uploadId: "u1", received: 8 });
      await request("upload", "page.upload", {
        tabId: 101,
        selector: "#cv",
        wait: "none",
        files: [{ name: "cv.txt", type: "text/plain", uploadId: "u1" }],
      });
      expect(executeScript).toHaveBeenLastCalledWith(
        expect.objectContaining({
          args: [{ op: "upload", selector: "#cv", files: [{ name: "cv.txt", type: "text/plain", data: "aGVsbG8=" }] }],
        })
      );
      expect(responseOf("upload").data).toMatchObject({ matched: { tag: "input" }, navigated: false });

      await request("upload-again", "page.upload", {
        tabId: 101,
        files: [{ name: "cv.txt", type: "text/plain", uploadId: "u1" }],
      });
      expect(responseOf("upload-again").error.code).toBe("UPLOAD_NOT_FOUND");
    });

    it("跳转地址并等待加载完成", async () => {
      const tab = { id: 101, windowId: 7, url: "https://a.test/", title: "A", status: "complete" };
      tabsGet.mockImplementation(async () => ({ ...tab }));
      tabsUpdate.mockImplementation(async (id: number, { url }: { url: string }) => {
        Object.assign(tab, { status: "loading", url });
        tabUpdated(id, { status: "loading", url });
        return tab;
      });
      const pending = request("goto", "page.goto", { tabId: 101, url: "https://b.test/", wait: "load" });
      await vi.advanceTimersByTimeAsync(100);
      Object.assign(tab, { status: "complete", title: "B" });
      tabUpdated(101, { status: "complete" });
      await pending;
      expect(tabsUpdate).toHaveBeenCalledWith(101, { url: "https://b.test/" });
      expect(responseOf("goto").data).toEqual({
        tabId: 101,
        navigated: true,
        url: "https://b.test/",
        title: "B",
        status: "complete",
      });
    });

    it.each([
      ["example.com", "https://example.com"],
      ["//example.com/a", "https://example.com/a"],
      ["example.com:8443/a", "https://example.com:8443/a"],
      ["localhost:3000", "http://localhost:3000"],
      ["127.0.0.1:3000/x", "http://127.0.0.1:3000/x"],
    ])("缺少协议的地址 %s 被拒绝并给出完整写法", async (url, full) => {
      tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/", status: "complete" });
      tabsCreate.mockClear();
      await request("goto-bare", "page.goto", { tabId: 101, url, wait: "load" });
      await request("create-bare", "tabs.create", { url, wait: "load" });
      for (const id of ["goto-bare", "create-bare"]) {
        expect(responseOf(id).error.code).toBe("INVALID_ARGUMENT");
        expect(responseOf(id).error.message).toContain(`"${full}"`);
      }
      expect(tabsUpdate).not.toHaveBeenCalled();
      expect(tabsCreate).not.toHaveBeenCalled();
    });

    it.each(["about:blank", "data:text/html,hi", "HTTPS://b.test/", "file:///tmp/a.html"])(
      "带协议的地址 %s 照常打开",
      async (url) => {
        tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/", status: "complete" });
        await request("goto-full", "page.goto", { tabId: 101, url });
        expect(responseOf("goto-full").error).toBeUndefined();
        expect(tabsUpdate).toHaveBeenCalledWith(101, { url });
      }
    );

    it("跳转与新建标签遇到无法连接的站点时报告失败", async () => {
      const tab = { windowId: 7, url: "https://a.test/", title: "A", status: "complete" };
      tabsGet.mockImplementation(async (id: number) => ({ id, ...tab }));
      const fail = async (tabId: number) => {
        await vi.advanceTimersByTimeAsync(50);
        Object.assign(tab, { status: "loading", url: "https://b.test/" });
        tabUpdated(tabId, { status: "loading", url: "https://b.test/" });
        for (const listener of [...loadErrors])
          listener({ tabId, frameId: 0, url: "https://b.test/", error: "net::ERR_NAME_NOT_RESOLVED" });
        await vi.advanceTimersByTimeAsync(50);
        tab.status = "complete";
        tabUpdated(tabId, { status: "complete" });
      };
      const goto = request("goto-down", "page.goto", { tabId: 101, url: "https://b.test/", wait: "load" });
      await fail(101);
      await goto;
      tab.status = "loading";
      const create = request("create-down", "tabs.create", { url: "https://b.test/", wait: "load" });
      await fail(103);
      await create;
      for (const [id, tabId] of [
        ["goto-down", 101],
        ["create-down", 103],
      ] as const) {
        expect(responseOf(id).error.code).toBe("LOAD_FAILED");
        expect(responseOf(id).error.message).toContain(`tab ${tabId} `);
        expect(responseOf(id).error.message).toContain("net::ERR_NAME_NOT_RESOLVED");
      }
    });

    it("后台标签等待超时时提示浏览器暂停了渲染，已选中的标签不提示", async () => {
      tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/", status: "complete", active: false });
      const hidden = request("wait-bg", "page.wait", { tabId: 101, selector: ".never", timeoutMs: 500 });
      await vi.advanceTimersByTimeAsync(600);
      await hidden;
      const { error } = responseOf("wait-bg");
      expect(error.code).toBe("WAIT_TIMEOUT");
      expect(error.message).toContain("tab 101 is not the selected tab");
      expect(error.message).toContain("tabs focus 101");

      tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/", status: "complete", active: true });
      const shown = request("wait-fg", "page.wait", { tabId: 101, selector: ".never", timeoutMs: 500 });
      await vi.advanceTimersByTimeAsync(600);
      await shown;
      expect(responseOf("wait-fg").error.code).toBe("WAIT_TIMEOUT");
      expect(responseOf("wait-fg").error.message).not.toContain("selected tab");
    });

    it("等待元素出现，超时返回 WAIT_TIMEOUT，缺少条件时拒绝", async () => {
      tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/done", status: "complete" });
      setTimeout(() => document.body.insertAdjacentHTML("beforeend", `<p class="ok">ok</p>`), 200);
      const found = request("wait", "page.wait", { tabId: 101, selector: ".ok", url: "/done$", timeoutMs: 2000 });
      await vi.advanceTimersByTimeAsync(300);
      await found;
      expect(responseOf("wait").data).toMatchObject({ matched: { tag: "p" }, url: "https://a.test/done" });

      const missing = request("wait-timeout", "page.wait", { tabId: 101, selector: ".never", timeoutMs: 500 });
      await vi.advanceTimersByTimeAsync(600);
      await missing;
      expect(responseOf("wait-timeout").error.code).toBe("WAIT_TIMEOUT");

      await request("wait-empty", "page.wait", { tabId: 101 });
      expect(responseOf("wait-empty").error.code).toBe("INVALID_ARGUMENT");
    });

    it("等待期间主文档导航应在新文档上继续等待", async () => {
      tabsGet.mockResolvedValue({ id: 101, windowId: 7, url: "https://a.test/next", status: "complete" });
      executeScript.mockImplementationOnce(() => new Promise(() => {}));
      const waiting = request("wait-across", "page.wait", { tabId: 101, selector: ".welcome", timeoutMs: 2000 });
      await vi.advanceTimersByTimeAsync(10);
      for (const listener of commits) listener({ tabId: 101, frameId: 0 });
      document.body.insertAdjacentHTML("beforeend", `<p class="welcome">Welcome</p>`);
      await vi.advanceTimersByTimeAsync(300);
      await waiting;
      expect(responseOf("wait-across").data).toMatchObject({ matched: { tag: "p" } });
    });

    it("新建标签可等待加载完成并返回状态", async () => {
      let status = "loading";
      tabsGet.mockImplementation(async (id: number) => ({ id, windowId: 7, status }));
      const pending = request("create-wait", "tabs.create", { url: "https://a.test/", wait: "load" });
      await vi.advanceTimersByTimeAsync(100);
      status = "complete";
      tabUpdated(103, { status: "complete" });
      await pending;
      expect(responseOf("create-wait").data).toMatchObject({ id: 103, status: "complete" });
    });
  });

  it("无效选择器应通过可克隆结果保留语法错误", async () => {
    executeScript.mockImplementationOnce(async ({ func, args }) => {
      try {
        return [{ result: await func(...args) }];
      } catch {
        return [{ error: { message: "non-structured-clonable data" } }];
      }
    });
    await request("content-selector", "page.content", { tabId: 101, selector: "[" });
    const response = postMessage.mock.calls.find(([message]) => message.id === "content-selector")?.[0];
    expect(response.payload.cmd).toBe("error");
    expect(response.payload.error.message).toContain("selector");
    expect(response.payload.error.message).not.toContain("non-structured-clonable");
  });

  it("运行超时后应立即拒绝同标签操作并在原执行结束后恢复", async () => {
    let release!: () => void;
    executeScript.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve([{ result: { success: true, value: 1 } }]);
        })
    );
    const exec = request("active-timeout", "page.exec", { tabId: 101, code: "new Promise(() => {})", timeoutMs: 5 });
    await vi.advanceTimersByTimeAsync(6);
    await exec;
    const content = request("blocked-content", "page.content", { tabId: 101 });
    await vi.advanceTimersByTimeAsync(0);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "blocked-content",
        payload: expect.objectContaining({ error: expect.objectContaining({ code: "TAB_EXECUTION_PENDING" }) }),
      })
    );
    release();
    await content;
    await vi.advanceTimersByTimeAsync(0);
    executeScript.mockResolvedValueOnce([{ result: { success: true, value: 2 } }]);
    await request("recovered", "page.exec", { tabId: 101, code: "2" });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "recovered", payload: { cmd: "page.exec", data: { result: 2 } } })
    );
  });

  it("脚本列表应保留 run-at 元数据", async () => {
    disconnect();
    initNativeMessaging({
      getAllScripts: async () => [{ uuid: "script", metadata: { "run-at": ["document-end"] } }],
    } as unknown as ScriptService);
    await request("scripts", "script.list", {});
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "scripts",
        payload: expect.objectContaining({ data: [expect.objectContaining({ runAt: "document-end" })] }),
      })
    );
  });

  it("脚本状态应只读地汇总页面脚本运行状态", async () => {
    disconnect();
    const status: NativeScriptStatus = {
      userScriptsApi: true,
      scriptingFallback: false,
      enabled: true,
      registration: {
        state: "registered",
        scripts: 3,
        bootstrap: ["scriptcat-inject", "scriptcat-content", "scriptcat-scripting"],
      },
      listeners: { message: false, connect: false },
    };
    const getPageScriptStatus = vi.fn(async () => status);
    initNativeMessaging({} as ScriptService, getPageScriptStatus);
    await request("status", "script.status", {});
    expect(getPageScriptStatus).toHaveBeenCalledTimes(1);
    // bctl doctor 靠它在没有 agent 窗口时读取扩展版本
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "status",
        payload: { cmd: "script.status", data: { ...status, extensionVersion: chrome.runtime.getManifest().version } },
      })
    );
  });

  it("超时标签应允许授权重载并在主文档提交后恢复所有操作", async () => {
    let release!: () => void;
    executeScript.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve([{ result: { success: true, value: 1 } }]);
        })
    );
    const running = request("never", "page.exec", { tabId: 101, code: "new Promise(() => {})", timeoutMs: 5 });
    await vi.advanceTimersByTimeAsync(6);
    await running;
    await request("pause", "sessions.pause", {});
    await request("paused-reload", "page.reload", { tabId: 101 });
    expect(tabsReload).not.toHaveBeenCalled();
    await request("resume", "sessions.resume", {});
    await request("recovery-reload", "page.reload", { tabId: 101 });
    expect(tabsReload).toHaveBeenCalledWith(101, { bypassCache: false });
    await request("still-blocked", "page.screenshot", { tabId: 101 });
    expect(captureTab).not.toHaveBeenCalled();
    for (const listener of commits) listener({ tabId: 101, frameId: 0 });
    executeScript.mockResolvedValueOnce([{ result: { success: true, value: 2 } }]);
    await request("new-document", "page.exec", { tabId: 101, code: "2" });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "new-document", payload: { cmd: "page.exec", data: { result: 2 } } })
    );
    release();
    await vi.advanceTimersByTimeAsync(0);
  });

  function errorOf(id: string) {
    const call = postMessage.mock.calls.find(([message]) => message.id === id);
    return call?.[0].payload.error as { code?: string; message: string } | undefined;
  }

  it("内容读取挂起时应在期限内报错、隔离标签并可经重载恢复", async () => {
    executeScript.mockImplementationOnce(() => new Promise(() => {}));
    const content = request("hung-content", "page.content", { tabId: 101, timeoutMs: 5 });
    await vi.advanceTimersByTimeAsync(6);
    await content;
    expect(errorOf("hung-content")?.message).toContain("page.content timed out after 5ms");
    await request("blocked", "page.exec", { tabId: 101, code: "1" });
    expect(errorOf("blocked")?.code).toBe("TAB_EXECUTION_PENDING");
    await request("recovery-reload", "page.reload", { tabId: 101 });
    expect(tabsReload).toHaveBeenCalledWith(101, { bypassCache: false });
    for (const listener of commits) listener({ tabId: 101, frameId: 0 });
    executeScript.mockResolvedValueOnce([{ result: { success: true, value: 2 } }]);
    await request("after-reload", "page.exec", { tabId: 101, code: "2" });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "after-reload", payload: { cmd: "page.exec", data: { result: 2 } } })
    );
  });

  it("挂起的快照在用户重载主文档后应释放标签队列", async () => {
    executeScript.mockImplementationOnce(() => new Promise(() => {}));
    const snapshot = request("hung-snapshot", "page.snapshot", { tabId: 101 });
    await vi.advanceTimersByTimeAsync(0);
    for (const listener of commits) listener({ tabId: 101, frameId: 0 });
    await snapshot;
    expect(errorOf("hung-snapshot")?.code).toBe("TAB_DOCUMENT_CHANGED");
    executeScript.mockResolvedValueOnce([{ result: { success: true, value: 2 } }]);
    await request("fresh-document", "page.exec", { tabId: 101, code: "2" });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "fresh-document", payload: { cmd: "page.exec", data: { result: 2 } } })
    );
  });

  it("挂起的页面动作与截图应在调用方期限内报错而非无限占用标签", async () => {
    executeScript.mockImplementationOnce(() => new Promise(() => {}));
    const click = request("hung-click", "page.click", { tabId: 101, selector: "button", timeoutMs: 5 });
    captureTab.mockImplementationOnce(() => new Promise(() => {}));
    const shot = request("hung-shot", "page.screenshot", { tabId: 102, timeoutMs: 5 });
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([click, shot]);
    expect(errorOf("hung-click")?.message).toContain("page.click timed out");
    expect(errorOf("hung-shot")?.message).toContain("page.screenshot timed out after 5ms");
    for (const listener of commits) {
      listener({ tabId: 101, frameId: 0 });
      listener({ tabId: 102, frameId: 0 });
    }
  });

  it("人工切换器无需登记代理窗口即可列出普通窗口标签", async () => {
    await chrome.storage.local.set({ "browserControl.agentWindow": { sessions: [] } });
    await request("switcher-list", "switcher.tabs.list", { sessionId: undefined });
    expect(tabsQuery).toHaveBeenCalledWith({});
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "switcher-list",
        payload: {
          cmd: "switcher.tabs.list",
          data: [expect.objectContaining({ id: 101, windowId: 7 }), expect.objectContaining({ id: 102, windowId: 8 })],
        },
      })
    );
    await request("agent-list", "tabs.list", {});
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "agent-list",
        payload: expect.objectContaining({ error: expect.objectContaining({ code: "AGENT_WINDOW_MISSING" }) }),
      })
    );
  });

  it("Zen 人工切换器列表只保留非代理基准窗口的固定标签", async () => {
    vi.mocked(chrome.storage.session.get).mockImplementation(async () => ({
      "browserControl.verifiedMarkerUrl": "chrome-extension://test/src/agent-window.html?registration=test",
    }));
    tabsQuery.mockResolvedValue([
      { id: 201, windowId: 7, url: "https://calendar.example/", pinned: true },
      { id: 900, windowId: 7, url: "chrome-extension://test/src/agent-window.html?registration=test" },
      { id: 202, windowId: 8, url: "https://calendar.example/", pinned: true },
      { id: 102, windowId: 8, url: "https://work.example/" },
    ]);
    const listed = async (id: string) => {
      await request(id, "switcher.tabs.list", {});
      return postMessage.mock.calls
        .map(([message]) => message)
        .find((message) => message.id === id)
        .payload.data.map((tab: { id: number }) => tab.id);
    };
    expect(await listed("chrome-list")).toEqual([201, 900, 202, 102]);
    await chrome.storage.local.set({ "browserControl.identityOverride": { browserName: "zen" } });
    expect(await listed("zen-list")).toEqual([900, 202, 102]);
  });

  it("shim 转发的握手确认让 Firefox UA 下的 Zen 以 zen 标识标签", async () => {
    tabsQuery.mockResolvedValue([{ id: 102, windowId: 8, url: "https://work.example/" }]);
    await dispatch({ id: "shim-handshake", type: "handshake-ack", conn_id: "zen-01" });
    await request("zen-ack-list", "switcher.tabs.list", {});
    const listed = postMessage.mock.calls.map(([message]) => message).find((message) => message.id === "zen-ack-list");
    expect(listed.payload.data).toEqual([expect.objectContaining({ id: 102, browserName: "zen", appName: "Zen" })]);
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ id: "shim-handshake" }));
  });

  it("人工切换器列表与事件标出代理管理的标签", async () => {
    // 本次浏览器运行内已确认过标记
    vi.mocked(chrome.storage.session.get).mockImplementation(async () => ({
      "browserControl.verifiedMarkerUrl": "chrome-extension://test/src/agent-window.html?registration=test",
    }));
    await request("switcher-agent-list", "switcher.tabs.list", {});
    const listed = postMessage.mock.calls
      .map(([message]) => message)
      .find((message) => message.id === "switcher-agent-list");
    expect(listed.payload.data).toEqual([
      expect.objectContaining({ id: 101, agent: { role: "work" } }),
      expect.not.objectContaining({ agent: expect.anything() }),
    ]);

    await request("agent-events", "tabs.subscribe", { events: ["onActivated"] });
    await request("switcher-events", "switcher.tabs.subscribe", { events: ["onActivated"] });
    tabsGet.mockResolvedValue({ id: 101, windowId: 7 });
    for (const handler of activations) handler({ tabId: 101, windowId: 7 });
    await vi.advanceTimersByTimeAsync(0);
    const events = postMessage.mock.calls
      .map(([message]) => message)
      .filter((message) => message.type === "event")
      .map((message) => [message.payload.cmd, message.payload.data.tab.agent]);
    expect(events).toEqual(
      expect.arrayContaining([
        ["switcher.tabs.event", { role: "work" }],
        ["tabs.event", undefined],
      ])
    );
    expect(events).toHaveLength(2);
  });

  it("代理关闭工作标签而不能关闭个人或标记标签", async () => {
    await request("close-work", "tabs.close", { tabId: 101 });
    expect(tabsRemove).toHaveBeenCalledWith(101);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "close-work", payload: { cmd: "tabs.close", data: { tabId: 101, closed: true } } })
    );
    tabsGet.mockResolvedValue({ id: 102, windowId: 8 });
    await request("close-personal", "tabs.close", { tabId: 102, personalTabId: 102 });
    await request("close-marker", "tabs.close", { tabId: 900 });
    expect(tabsRemove).toHaveBeenCalledTimes(1);
    for (const [id, code] of [
      ["close-personal", "PERSONAL_TAB_DENIED"],
      ["close-marker", "AGENT_MARKER_PROTECTED"],
    ])
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ id, payload: expect.objectContaining({ error: expect.objectContaining({ code }) }) })
      );
  });

  it("人工切换器可关闭任意标签但不能关闭代理窗口标记", async () => {
    tabsGet.mockResolvedValue({ id: 102, windowId: 8 });
    await request("switcher-close", "switcher.tabs.close", { tabId: 102, sessionId: undefined });
    await request("switcher-close-marker", "switcher.tabs.close", { tabId: 900, sessionId: undefined });
    expect(tabsRemove).toHaveBeenCalledTimes(1);
    expect(tabsRemove).toHaveBeenCalledWith(102);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "switcher-close-marker",
        payload: expect.objectContaining({ error: expect.objectContaining({ code: "AGENT_MARKER_PROTECTED" }) }),
      })
    );
  });

  it("人工切换器可聚焦个人标签且不会授权代理读取页面", async () => {
    tabsGet.mockResolvedValue({ id: 101, windowId: 8 });
    tabsUpdate.mockResolvedValue({ id: 101, windowId: 8 });
    await request("switcher-focus", "switcher.tabs.focus", { tabId: 101, windowId: 8, sessionId: undefined });
    expect(tabsUpdate).toHaveBeenCalledWith(101, { active: true });
    expect(windowsUpdate).toHaveBeenCalledWith(8, { focused: true });
    await request("agent-content", "page.content", { tabId: 101 });
    expect(executeScript).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "agent-content",
        payload: expect.objectContaining({ error: expect.objectContaining({ code: "PERSONAL_TAB_DENIED" }) }),
      })
    );
  });

  it("人工切换器拒绝错误窗口及未实现的页面命令", async () => {
    await request("wrong-window", "switcher.tabs.focus", { tabId: 101, windowId: 8 });
    await request("switcher-page", "switcher.page.exec", { tabId: 101, code: "document.title" });
    expect(tabsUpdate).not.toHaveBeenCalled();
    expect(executeScript).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "wrong-window",
        payload: expect.objectContaining({
          error: expect.objectContaining({ message: "windowId does not match target tab" }),
        }),
      })
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "switcher-page",
        payload: expect.objectContaining({ error: expect.objectContaining({ code: "UNKNOWN_COMMAND" }) }),
      })
    );
  });

  it("人工切换器聚焦请求排队期间标签移到其他窗口时应拒绝激活", async () => {
    let release!: () => void;
    const held = withNativeWindowOperation(
      7,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    await vi.advanceTimersByTimeAsync(0);
    const pending = request("moved-switcher-tab", "switcher.tabs.focus", { tabId: 101 });
    await vi.advanceTimersByTimeAsync(0);
    tabsGet.mockResolvedValue({ id: 101, windowId: 8 });
    release();
    await held;
    await pending;
    expect(tabsUpdate).not.toHaveBeenCalled();
    expect(windowsUpdate).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "moved-switcher-tab",
        payload: expect.objectContaining({
          error: expect.objectContaining({ message: "windowId does not match target tab" }),
        }),
      })
    );
  });

  it("未登记代理窗口时人工切换器仍可聚焦标签并接收关闭事件", async () => {
    await chrome.storage.local.set({ "browserControl.agentWindow": { sessions: [] } });
    await request("switcher-focus-no-agent", "switcher.tabs.focus", { tabId: 101, sessionId: undefined });
    expect(tabsUpdate).toHaveBeenCalledWith(101, { active: true });
    await request("switcher-removed", "switcher.tabs.subscribe", { events: ["onRemoved"] });
    const [handler] = vi.mocked(chrome.tabs.onRemoved.addListener).mock.calls.at(-1)!;
    handler(101, { windowId: 7, isWindowClosing: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "event",
        payload: {
          cmd: "switcher.tabs.event",
          data: expect.objectContaining({
            type: "tab-removed",
            tabId: expect.objectContaining({ tabId: 101, windowId: 7 }),
          }),
        },
      })
    );
  });

  it("人工切换器事件单独发送且代理事件仍限定专用窗口", async () => {
    await request("agent-events", "tabs.subscribe", { events: ["onActivated"] });
    await request("switcher-events", "switcher.tabs.subscribe", { events: ["onActivated"] });
    await request("switcher-events-repeat", "switcher.tabs.subscribe", { events: ["onActivated"] });
    tabsGet.mockResolvedValue({ id: 102, windowId: 8 });
    for (const handler of activations) handler({ tabId: 102, windowId: 8 });
    await vi.advanceTimersByTimeAsync(0);
    const events = postMessage.mock.calls.map(([message]) => message).filter((message) => message.type === "event");
    expect(events).toEqual([
      expect.objectContaining({
        payload: {
          cmd: "switcher.tabs.event",
          data: expect.objectContaining({
            type: "tab-focused",
            tabId: expect.objectContaining({ tabId: 102, windowId: 8 }),
          }),
        },
      }),
    ]);
    disconnect();
    expect(activations.size).toBe(0);
  });

  it("人工切换器的聚焦标为 switcher，用户自己的切换标为 user", async () => {
    await request("switcher-source", "switcher.tabs.subscribe", { events: ["onActivated"] });
    tabsGet.mockResolvedValue({ id: 102, windowId: 8, active: false });
    await request("switcher-source-focus", "switcher.tabs.focus", { tabId: 102, windowId: 8 });

    for (const handler of activations) handler({ tabId: 102, windowId: 8 });
    for (const handler of activations) handler({ tabId: 101, windowId: 7 });
    await vi.advanceTimersByTimeAsync(0);

    const sources = postMessage.mock.calls
      .map(([message]) => message)
      .filter((message) => message.type === "event")
      .map((message) => message.payload.data.source);
    expect(sources).toEqual(["switcher", "user"]);
  });

  describe("切换浏览器窗口", () => {
    function focusedEvents() {
      return postMessage.mock.calls
        .map(([message]) => message)
        .filter((message) => message.type === "event")
        .map((message) => message.payload.data);
    }

    it("切到另一个窗口时报告该窗口活动标签的聚焦", async () => {
      await request("window-focus", "switcher.tabs.subscribe", { events: ["onActivated"] });
      tabsQuery.mockResolvedValue([{ id: 102, windowId: 8, active: true }]);
      tabsGet.mockResolvedValue({ id: 102, windowId: 8, active: true });

      for (const handler of windowFocuses) handler(8);
      await vi.advanceTimersByTimeAsync(0);

      expect(tabsQuery).toHaveBeenCalledWith({ active: true, windowId: 8 });
      expect(focusedEvents()).toEqual([
        expect.objectContaining({
          type: "tab-focused",
          source: "user",
          tabId: expect.objectContaining({ tabId: 102, windowId: 8 }),
        }),
      ]);
    });

    it("浏览器失去焦点时不报告", async () => {
      await request("window-blur", "switcher.tabs.subscribe", { events: ["onActivated"] });

      for (const handler of windowFocuses) handler(-1);
      await vi.advanceTimersByTimeAsync(0);

      expect(focusedEvents()).toEqual([]);
    });

    it("切换器聚焦另一个窗口里已选中的标签时，事件来源为 switcher", async () => {
      await request("window-switcher", "switcher.tabs.subscribe", { events: ["onActivated"] });
      tabsGet.mockResolvedValue({ id: 102, windowId: 8, active: true });
      tabsUpdate.mockResolvedValue({ id: 102, windowId: 8, active: true });
      windowsGet.mockResolvedValue({ id: 8, focused: false });
      tabsQuery.mockResolvedValue([{ id: 102, windowId: 8, active: true }]);
      await request("window-switcher-focus", "switcher.tabs.focus", { tabId: 102, windowId: 8 });

      for (const handler of windowFocuses) handler(8);
      await vi.advanceTimersByTimeAsync(0);

      expect(focusedEvents().map((event) => event.source)).toEqual(["switcher"]);
    });

    it("只订阅其他事件时不监听窗口聚焦，断开后移除监听", async () => {
      await request("window-other", "switcher.tabs.subscribe", { events: ["onRemoved"] });
      expect(windowFocuses.size).toBe(0);
      await request("window-activated", "switcher.tabs.subscribe", { events: ["onActivated"] });
      await request("window-activated-agent", "tabs.subscribe", { events: ["onActivated"] });
      expect(windowFocuses.size).toBe(1);
      disconnect();
      expect(windowFocuses.size).toBe(0);
    });
  });

  describe("不聚焦窗口地选中标签", () => {
    it("未授权前台时只在代理窗口内选中标签，不聚焦窗口", async () => {
      tabsQuery.mockResolvedValue([{ id: 900, windowId: 7, active: true }]);
      await request("select-own", "tabs.focus", { tabId: 101 });
      expect(responseOf("select-own").data).toEqual({ tabId: 101, windowId: 7, windowFocused: false });
      expect(tabsUpdate).toHaveBeenCalledWith(101, { active: true });
      expect(windowsUpdate).not.toHaveBeenCalled();
    });

    it("代理窗口外的标签需要前台授权", async () => {
      tabsGet.mockImplementation(async (id: number) => ({ id, windowId: 8, active: false }));
      await request("select-outside", "tabs.focus", { tabId: 101, sessionId: "task", personalTabId: 101 });
      expect(responseOf("select-outside").error.code).toBe("FOREGROUND_PERMISSION_REQUIRED");
      expect(tabsUpdate).not.toHaveBeenCalled();
    });

    it("窗口正显示其他任务的标签时拒绝切换", async () => {
      await request("other-open", "sessions.open", {});
      const other = responseOf("other-open").data.sessionId;
      await request("other-claim", "sessions.claim", { tabId: 102, sessionId: other });
      tabsQuery.mockResolvedValue([{ id: 102, windowId: 7, active: true }]);
      await request("select-busy", "tabs.focus", { tabId: 101 });
      expect(responseOf("select-busy").error.code).toBe("TAB_BUSY");
      expect(tabsUpdate).not.toHaveBeenCalled();
    });

    it("窗口显示本会话的标签时可以切换", async () => {
      await request("own-claim", "sessions.claim", { tabId: 102 });
      tabsQuery.mockResolvedValue([{ id: 102, windowId: 7, active: true }]);
      await request("select-mine", "tabs.focus", { tabId: 101 });
      expect(responseOf("select-mine").data).toMatchObject({ tabId: 101, windowFocused: false });
      expect(tabsUpdate).toHaveBeenCalledWith(101, { active: true });
    });
  });

  it("代理聚焦的标签事件标为 agent", async () => {
    await request("agent-source", "tabs.subscribe", { events: ["onActivated"] });
    tabsGet.mockResolvedValue({ id: 101, windowId: 7, active: false });
    await request("agent-source-focus", "tabs.focus", { tabId: 101, windowId: 7, allowFocus: true });

    for (const handler of activations) handler({ tabId: 101, windowId: 7 });
    await vi.advanceTimersByTimeAsync(0);

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          cmd: "tabs.event",
          data: expect.objectContaining({ type: "tab-focused", source: "agent" }),
        }),
      })
    );
  });

  it("代理流与切换器流同时订阅时，同一次聚焦在两条流上来源一致", async () => {
    await request("both-agent", "tabs.subscribe", { events: ["onActivated"] });
    await request("both-switcher", "switcher.tabs.subscribe", { events: ["onActivated"] });
    tabsGet.mockResolvedValue({ id: 101, windowId: 7, active: false });
    await request("both-focus", "tabs.focus", { tabId: 101, windowId: 7, allowFocus: true });

    for (const handler of activations) handler({ tabId: 101, windowId: 7 });
    await vi.advanceTimersByTimeAsync(0);

    const sources = postMessage.mock.calls
      .map(([message]) => message)
      .filter((message) => message.type === "event")
      .map((message) => [message.payload.cmd, message.payload.data.source]);
    expect(sources).toEqual(
      expect.arrayContaining([
        ["tabs.event", "agent"],
        ["switcher.tabs.event", "agent"],
      ])
    );
    expect(sources).toHaveLength(2);
  });

  it("新工作标签默认后台创建且限定专用窗口", async () => {
    await request("create", "tabs.create", { url: "https://example.com" });
    expect(tabsCreate).toHaveBeenCalledWith({ url: "https://example.com", windowId: 7, active: false });
    expect(windowsUpdate).not.toHaveBeenCalled();
  });

  it("默认截图不允许可见捕获降级抢占标签", async () => {
    Reflect.deleteProperty(chrome.tabs, "captureTab");
    const done = request("strict", "page.screenshot", { tabId: 101 });
    await vi.runAllTimersAsync();
    await done;
    expect(tabsUpdate).not.toHaveBeenCalled();
    expect(captureVisibleTab).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "strict", payload: expect.objectContaining({ cmd: "error" }) })
    );
  });

  it("个人窗口标签应拒绝执行且不泄露页面内容", async () => {
    tabsGet.mockResolvedValue({ id: 101, windowId: 8 });
    await request("personal", "page.content", { tabId: 101 });
    expect(executeScript).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "personal",
        payload: expect.objectContaining({ error: expect.objectContaining({ code: "PERSONAL_TAB_DENIED" }) }),
      })
    );
  });

  it("Zen 并发截图应捕获各自的后台标签且不改变焦点", async () => {
    const done = Promise.all([
      request("a", "page.screenshot", { tabId: 101 }),
      request("b", "page.screenshot", { tabId: 102 }),
    ]);
    await vi.runAllTimersAsync();
    await done;
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "a",
        payload: expect.objectContaining({ data: expect.objectContaining({ dataUrl: "captured-tab-101" }) }),
      })
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "b",
        payload: expect.objectContaining({ data: expect.objectContaining({ dataUrl: "captured-tab-102" }) }),
      })
    );
    expect(tabsUpdate).not.toHaveBeenCalled();
    expect(windowsUpdate).not.toHaveBeenCalled();
    expect(captureVisibleTab).not.toHaveBeenCalled();
  });

  it("Zen 完整页面截图应使用文档矩形且不滚动页面", async () => {
    executeScript.mockResolvedValue([{ result: { x: 0, y: 0, width: 600, height: 1200 } }]);
    const done = request("full", "page.screenshot", { tabId: 101, fullPage: true });
    await vi.runAllTimersAsync();
    await done;
    expect(captureTab).toHaveBeenCalledWith(
      101,
      expect.objectContaining({ rect: { x: 0, y: 0, width: 600, height: 1200 } })
    );
    expect(executeScript).toHaveBeenCalledTimes(1);
  });

  it.each(["tabs.focus", "page.screenshot"])("窗口队列等待期间暂停任务后 %s 不应抢占焦点", async (command) => {
    Reflect.deleteProperty(chrome.tabs, "captureTab");
    let release!: () => void;
    const held = withNativeWindowOperation(
      7,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    await vi.advanceTimersByTimeAsync(0);
    const pending = request("queued", command, { tabId: 101, allowFocus: true, allowForeground: true });
    await vi.advanceTimersByTimeAsync(0);
    await request("pause", "sessions.pause", {});
    release();
    await held;
    await vi.runAllTimersAsync();
    await pending;
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "queued",
        payload: expect.objectContaining({ cmd: "error", error: expect.objectContaining({ code: "SESSION_PAUSED" }) }),
      })
    );
    expect(tabsUpdate).not.toHaveBeenCalled();
    expect(windowsUpdate).not.toHaveBeenCalled();
    expect(captureVisibleTab).not.toHaveBeenCalled();
  });

  it("不支持按标签截图时应串行捕获同一窗口的不同标签", async () => {
    Reflect.deleteProperty(chrome.tabs, "captureTab");
    const done = Promise.all([
      request("a", "page.screenshot", { tabId: 101, allowForeground: true, personalTabId: 101 }),
      request("b", "page.screenshot", { tabId: 102, allowForeground: true, personalTabId: 102 }),
    ]);
    await vi.runAllTimersAsync();
    await done;
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "a",
        payload: expect.objectContaining({ data: expect.objectContaining({ dataUrl: "captured-tab-101" }) }),
      })
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "b",
        payload: expect.objectContaining({ data: expect.objectContaining({ dataUrl: "captured-tab-102" }) }),
      })
    );
  });

  it("截图期间外部焦点改变应报错而非返回错误标签图像", async () => {
    Reflect.deleteProperty(chrome.tabs, "captureTab");
    captureVisibleTab.mockImplementation(async () => {
      activeTab = 102;
      return "captured-tab-102";
    });
    const done = request("a", "page.screenshot", { tabId: 101, allowForeground: true, personalTabId: 101 });
    await vi.runAllTimersAsync();
    await done;
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a", payload: expect.objectContaining({ cmd: "error" }) })
    );
  });

  it("截图请求失败不应隐式激活标签或改用当前可见标签", async () => {
    captureTab.mockRejectedValueOnce(new Error("capture permission denied"));
    const done = request("a", "page.screenshot", { tabId: 101 });
    await vi.runAllTimersAsync();
    await done;
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "a",
        payload: expect.objectContaining({
          cmd: "error",
          error: expect.objectContaining({ message: "capture permission denied" }),
        }),
      })
    );
    expect(tabsUpdate).not.toHaveBeenCalled();
    expect(captureVisibleTab).not.toHaveBeenCalled();
  });

  it("多个订阅者应保留事件并集且重复订阅不增加监听器", async () => {
    await request("a", "tabs.subscribe", { events: ["onCreated"] });
    await request("b", "tabs.subscribe", { events: ["onRemoved"] });
    await request("c", "tabs.subscribe", { events: ["onCreated"] });
    expect(eventAdd).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.onRemoved.addListener).toHaveBeenCalledTimes(2);
    expect(eventRemove).not.toHaveBeenCalled();
  });

  it("动态脚本应默认在页面世界执行", async () => {
    await request("a", "page.exec", { tabId: 101, code: "document.title" });
    expect(executeScript).toHaveBeenCalledWith(expect.objectContaining({ world: "MAIN", target: { tabId: 101 } }));
  });

  it("MV3 隔离世界动态执行应明确报错而非静默切换世界", async () => {
    await request("a", "page.exec", { tabId: 101, code: "document.title", world: "ISOLATED" });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "a",
        payload: expect.objectContaining({
          cmd: "error",
          error: expect.objectContaining({ message: expect.stringContaining("ISOLATED") }),
        }),
      })
    );
    expect(executeScript).not.toHaveBeenCalled();
  });

  it("截图失败后应释放标签队列并允许后续请求", async () => {
    captureTab.mockRejectedValueOnce(new Error("failed"));
    const done = Promise.all([
      request("a", "page.screenshot", { tabId: 101 }),
      request("b", "page.screenshot", { tabId: 101 }),
    ]);
    await vi.runAllTimersAsync();
    await done;
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a", payload: expect.objectContaining({ cmd: "error" }) })
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "b",
        payload: expect.objectContaining({ data: expect.objectContaining({ dataUrl: "captured-tab-101" }) }),
      })
    );
  });

  it("排队期间超时的脚本不得在截图结束后执行", async () => {
    let release!: () => void;
    captureTab.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve("captured-tab-101");
        })
    );
    const screenshot = request("shot", "page.screenshot", { tabId: 101 });
    await vi.advanceTimersByTimeAsync(0);
    const exec = request("exec", "page.exec", { tabId: 101, code: "document.title", timeoutMs: 5 });
    await vi.advanceTimersByTimeAsync(6);
    await exec;
    release();
    await screenshot;
    await vi.runAllTimersAsync();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "exec", payload: expect.objectContaining({ cmd: "error" }) })
    );
    expect(executeScript).toHaveBeenCalledTimes(1);
  });

  it("Chrome 应通过 CDP 按标签截图且保持焦点", async () => {
    Reflect.deleteProperty(chrome.tabs, "captureTab");
    const attach = vi.fn().mockResolvedValue(undefined);
    const detach = vi.fn().mockResolvedValue(undefined);
    const sendCommand = vi
      .fn()
      .mockImplementation(async (target: { tabId: number }) => ({ data: "tab-" + target.tabId }));
    Object.assign(chrome, {
      debugger: { attach, detach, sendCommand, onDetach: { addListener: vi.fn() } },
      permissions: { contains: vi.fn().mockResolvedValue(true) },
    });
    const done = Promise.all([
      request("a", "page.screenshot", { tabId: 101 }),
      request("b", "page.screenshot", { tabId: 102, format: "jpeg", quality: 0, fullPage: true }),
    ]);
    await vi.runAllTimersAsync();
    await done;
    expect(sendCommand).toHaveBeenCalledWith(
      { tabId: 101 },
      "Page.captureScreenshot",
      expect.objectContaining({ format: "png", captureBeyondViewport: false })
    );
    expect(sendCommand).toHaveBeenCalledWith(
      { tabId: 102 },
      "Page.captureScreenshot",
      expect.objectContaining({ format: "jpeg", quality: 0, captureBeyondViewport: true })
    );
    expect(detach).toHaveBeenCalledTimes(2);
    expect(tabsUpdate).not.toHaveBeenCalled();
    expect(captureVisibleTab).not.toHaveBeenCalled();
  });

  it("Zen 元素截图应传递文档坐标并保留零质量设置", async () => {
    executeScript.mockResolvedValue([{ result: { x: 40, y: 900, width: 100, height: 200 } }]);
    const done = request("region", "page.screenshot", { tabId: 101, selector: "#target", format: "jpeg", quality: 0 });
    await vi.runAllTimersAsync();
    await done;
    expect(captureTab).toHaveBeenCalledWith(101, {
      format: "jpeg",
      quality: 0,
      rect: { x: 40, y: 900, width: 100, height: 200 },
    });
    expect(tabsUpdate).not.toHaveBeenCalled();
  });

  it("可见标签截图应跨窗口共享捕获速率限制", async () => {
    Reflect.deleteProperty(chrome.tabs, "captureTab");
    const active = new Map<number, number>();
    tabsGet.mockImplementation(async (id: number) => ({ id, windowId: id, active: active.get(id) === id }));
    tabsUpdate.mockImplementation(async (id: number) => {
      active.set(id, id);
      return { id, windowId: id, active: true };
    });
    const times: number[] = [];
    captureVisibleTab.mockImplementation(async (windowId: number) => {
      times.push(Date.now());
      return "captured-tab-" + windowId;
    });
    const done = Promise.all([
      request("a", "page.screenshot", { tabId: 101, allowForeground: true, personalTabId: 101 }),
      request("b", "page.screenshot", { tabId: 102, allowForeground: true, personalTabId: 102 }),
    ]);
    await vi.runAllTimersAsync();
    await done;
    expect(times).toHaveLength(2);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(500);
  });

  it("可见截图期间创建前台标签应等待截图结束", async () => {
    Reflect.deleteProperty(chrome.tabs, "captureTab");
    const screenshot = request("shot", "page.screenshot", { tabId: 101, allowForeground: true, personalTabId: 101 });
    await vi.advanceTimersByTimeAsync(0);
    const create = request("create", "tabs.create", { url: "https://example.com", active: true, allowFocus: true });
    await vi.runAllTimersAsync();
    await Promise.all([screenshot, create]);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "shot",
        payload: expect.objectContaining({ data: expect.objectContaining({ dataUrl: "captured-tab-101" }) }),
      })
    );
    expect(activeTab).toBe(103);
  });

  it("捕获中焦点切换后恢复也应拒绝错误标签图像", async () => {
    Reflect.deleteProperty(chrome.tabs, "captureTab");
    captureVisibleTab.mockImplementation(async () => {
      for (const listener of activations) listener({ tabId: 102, windowId: 7 });
      for (const listener of activations) listener({ tabId: 101, windowId: 7 });
      return "captured-tab-102";
    });
    const done = request("shot", "page.screenshot", { tabId: 101, allowForeground: true, personalTabId: 101 });
    await vi.runAllTimersAsync();
    await done;
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "shot", payload: expect.objectContaining({ cmd: "error" }) })
    );
    expect(activations.size).toBe(0);
  });

  it("Firefox 注入错误应返回失败而非成功空结果", async () => {
    executeScript.mockResolvedValueOnce([{ frameId: 0, error: { message: "CSP blocked eval" } }]);
    await request("exec-error", "page.exec", { tabId: 101, code: "1 + 1" });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "exec-error",
        payload: expect.objectContaining({
          cmd: "error",
          error: expect.objectContaining({ message: "CSP blocked eval" }),
        }),
      })
    );
  });

  it("脚本异常应在浏览器丢弃注入异常之前传回调用方", async () => {
    executeScript.mockImplementationOnce(
      async ({ func, args }: { func: (code: string) => unknown; args: [string] }) => {
        try {
          return [{ frameId: 0, result: await func(...args) }];
        } catch {
          return [{ frameId: 0 }];
        }
      }
    );
    await request("exec-error", "page.exec", { tabId: 101, code: "throw new Error('script failed')" });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "exec-error",
        payload: expect.objectContaining({
          cmd: "error",
          error: { code: "SCRIPT_ERROR", message: "script failed" },
        }),
      })
    );
  });

  it("脚本结果超过字符上限时截断并报告总长度", async () => {
    executeScript.mockImplementationOnce(
      async ({ func, args }: { func: (code: string, maxChars: number) => unknown; args: [string, number] }) => [
        { frameId: 0, result: await func(...args) },
      ]
    );
    await request("exec-long", "page.exec", { tabId: 101, code: "'x'.repeat(50)", maxChars: 10 });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "exec-long",
        payload: { cmd: "page.exec", data: { result: "x".repeat(10), truncated: true, totalLength: 50 } },
      })
    );
  });

  it("页面 CSP 禁止 eval 时经 userScripts 注入源码执行，语句形式回退为函数体", async () => {
    const execute = vi.fn(async ({ js }: { js: [{ code: string }] }) => {
      (0, eval)(js[0].code);
      return [{ frameId: 0 }];
    });
    (chrome as unknown as { userScripts: unknown }).userScripts = { execute };
    executeScript.mockImplementation(
      async ({ func, args }: { func: (...values: unknown[]) => unknown; args: unknown[] }) =>
        args.length === 2
          ? [{ frameId: 0, result: { success: false, code: "CSP_BLOCKED", error: "unsafe-eval" } }]
          : [{ frameId: 0, result: await func(...args) }]
    );
    await request("csp-expr", "page.exec", { tabId: 101, code: "({ sum: 1 + 1 })" });
    expect(responseOf("csp-expr")).toEqual({ cmd: "page.exec", data: { result: { sum: 2 } } });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 101 }, world: "MAIN" }));

    await request("csp-body", "page.exec", { tabId: 101, code: "const a = 2;\nreturn a * 3" });
    expect(responseOf("csp-body")).toEqual({ cmd: "page.exec", data: { result: 6 } });
    expect(execute).toHaveBeenCalledTimes(3);

    await request("csp-syntax", "page.exec", { tabId: 101, code: "return (" });
    expect(responseOf("csp-syntax").error).toMatchObject({ code: "SCRIPT_ERROR" });
  });

  it("没有 userScripts.execute 时保留 CSP_BLOCKED", async () => {
    executeScript.mockResolvedValueOnce([
      { frameId: 0, result: { success: false, code: "CSP_BLOCKED", error: "unsafe-eval" } },
    ]);
    await request("csp-none", "page.exec", { tabId: 101, code: "1" });
    expect(responseOf("csp-none").error.code).toBe("CSP_BLOCKED");
  });

  it("脚本返回空值应保持成功并区别于注入失败", async () => {
    executeScript.mockImplementationOnce(
      async ({ func, args }: { func: (code: string) => unknown; args: [string] }) => [
        { frameId: 0, result: await func(...args) },
      ]
    );
    await request("exec-null", "page.exec", { tabId: 101, code: "null" });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "exec-null",
        payload: expect.objectContaining({ cmd: "page.exec", data: { result: null } }),
      })
    );
  });
});

describe("设置页手动重连浏览器控制", () => {
  const stubChrome = (connectNative: () => unknown, lastError?: { message: string }) =>
    vi.stubGlobal("chrome", {
      action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn(), setTitle: vi.fn() },
      runtime: { connectNative, lastError, onMessage: { addListener: vi.fn() } },
      tabs: { onRemoved: { addListener: vi.fn(), removeListener: vi.fn() } },
    });

  afterEach(() => {
    disconnect();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("握手确认带来守护进程版本，旧守护进程没有版本字段，断开后清空", async () => {
    let onPortMessage: ((message: unknown) => Promise<void>) | undefined;
    const fakePort = () => ({
      onMessage: { addListener: (fn: (message: unknown) => Promise<void>) => (onPortMessage = fn) },
      onDisconnect: { addListener: vi.fn() },
      postMessage: vi.fn(),
      disconnect: vi.fn(),
    });
    stubChrome(vi.fn(fakePort));
    initNativeMessaging({} as ScriptService);
    expect(getNativeMessagingStatus()).toEqual(expect.objectContaining({ status: "connected" }));
    expect(getNativeMessagingStatus()).not.toHaveProperty("daemon");

    await onPortMessage!({ id: "shim-handshake", type: "handshake-ack", conn_id: "cli-01", daemon_version: "4.35.53" });
    expect(getNativeMessagingStatus().daemon).toEqual({ version: "4.35.53" });

    await onPortMessage!({ id: "shim-handshake", type: "handshake-ack", conn_id: "cli-01" });
    expect(getNativeMessagingStatus().daemon).toEqual({});

    disconnect();
    expect(getNativeMessagingStatus()).not.toHaveProperty("daemon");
  });

  it("未安装时重试立即重新连接，不等 60 秒退避", () => {
    vi.useFakeTimers();
    const connectNative = vi.fn(() => {
      throw new Error("Specified native messaging host not found.");
    });
    stubChrome(connectNative);
    initNativeMessaging({} as ScriptService);
    expect(connectNative).toHaveBeenCalledTimes(1);
    expect(getNativeMessagingStatus().status).toBe("not_installed");

    const status = retryNativeConnection();

    expect(connectNative).toHaveBeenCalledTimes(2);
    expect(status.status).toBe("not_installed");
    // 退避计时器只保留一个
    vi.advanceTimersByTime(60_000);
    expect(connectNative).toHaveBeenCalledTimes(3);
  });

  it.each([
    [
      "Firefox port.error",
      { error: { message: "No such native application com.latentbyte.browser_control" } },
      undefined,
    ],
    ["Chrome runtime.lastError", {}, { message: "Specified native messaging host not found." }],
  ])("断开时读取 %s：未安装归为 not_installed，60 秒后重试", (_name, portFields, lastError) => {
    vi.useFakeTimers();
    let onPortDisconnect: ((p: unknown) => void) | undefined;
    const fakePort = {
      ...portFields,
      postMessage: vi.fn(),
      disconnect: vi.fn(),
      onMessage: { addListener: vi.fn() },
      onDisconnect: { addListener: (fn: (p: unknown) => void) => (onPortDisconnect = fn) },
    };
    const connectNative = vi.fn(() => fakePort);
    stubChrome(connectNative, lastError);
    initNativeMessaging({} as ScriptService);

    onPortDisconnect!(fakePort);

    expect(getNativeMessagingStatus().status).toBe("not_installed");
    expect(getNativeMessagingStatus().lastError).toMatch(/native/i);
    vi.advanceTimersByTime(59_000);
    expect(connectNative).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(connectNative).toHaveBeenCalledTimes(2);
  });

  it("已连接时重试不重复建立连接", () => {
    const connectNative = vi.fn(() => ({
      postMessage: vi.fn(),
      disconnect: vi.fn(),
      onMessage: { addListener: vi.fn() },
      onDisconnect: { addListener: vi.fn() },
    }));
    stubChrome(connectNative);
    initNativeMessaging({} as ScriptService);

    expect(retryNativeConnection().status).toBe("connected");
    expect(connectNative).toHaveBeenCalledTimes(1);
  });
});
