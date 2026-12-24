import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navigateTab, waitForTabComplete, waitForTabUrl, watchLoadFailures } from "./tab-navigation";

type NavEvent = "onBeforeNavigate" | "onErrorOccurred" | "onCommitted";
type NavDetails = { tabId: number; frameId: number; url: string; error?: string };
type Listener = (tabId: number, change: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) => void;

describe("标签导航等待", () => {
  let listeners: Set<Listener>;
  let navListeners: Record<NavEvent, Set<(details: NavDetails) => void>>;
  let tab: Partial<chrome.tabs.Tab>;

  function navigation(event: NavEvent, details: Partial<NavDetails> = {}) {
    for (const listener of [...navListeners[event]])
      listener({ tabId: 5, frameId: 0, url: "https://b.test/", ...details });
  }

  function update(change: Partial<chrome.tabs.OnUpdatedInfo>, tabId = 5) {
    if (tabId === 5) Object.assign(tab, change);
    for (const listener of [...listeners]) listener(tabId, change as chrome.tabs.OnUpdatedInfo, tab as chrome.tabs.Tab);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    listeners = new Set();
    navListeners = { onBeforeNavigate: new Set(), onErrorOccurred: new Set(), onCommitted: new Set() };
    tab = { id: 5, status: "complete", url: "https://a.test/", title: "A" };
    const navEvent = (event: NavEvent) => ({
      addListener: (listener: (details: NavDetails) => void) => navListeners[event].add(listener),
      removeListener: (listener: (details: NavDetails) => void) => navListeners[event].delete(listener),
    });
    vi.stubGlobal("chrome", {
      webNavigation: {
        onBeforeNavigate: navEvent("onBeforeNavigate"),
        onErrorOccurred: navEvent("onErrorOccurred"),
        onCommitted: navEvent("onCommitted"),
      },
      tabs: {
        get: vi.fn(async () => ({ ...tab })),
        onUpdated: {
          addListener: (listener: Listener) => listeners.add(listener),
          removeListener: (listener: Listener) => listeners.delete(listener),
        },
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("导航后等待加载完成而非读取旧页面的 complete 状态", async () => {
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 5000 });
    await vi.advanceTimersByTimeAsync(50);
    update({ status: "loading", url: "https://b.test/" });
    await vi.advanceTimersByTimeAsync(50);
    let settled = false;
    void result.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    update({ status: "complete", title: "B" });
    await expect(result).resolves.toMatchObject({ navigated: true, tab: { url: "https://b.test/", title: "B" } });
    expect(listeners.size).toBe(0);
  });

  it("其他标签的事件不影响等待", async () => {
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 5000 });
    update({ status: "loading" }, 6);
    update({ status: "complete" }, 6);
    update({ status: "loading" });
    update({ status: "complete" });
    await expect(result).resolves.toMatchObject({ navigated: true });
  });

  it("点击未触发导航时在短暂观察期后返回且不报告导航", async () => {
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 5000, settleMs: 300 });
    await vi.advanceTimersByTimeAsync(300);
    await expect(result).resolves.toMatchObject({ navigated: false, tab: { url: "https://a.test/" } });
  });

  it("单页应用仅地址变化也视为导航", async () => {
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 5000, settleMs: 300 });
    update({ url: "https://a.test/#/next" });
    await vi.advanceTimersByTimeAsync(300);
    await expect(result).resolves.toMatchObject({ navigated: true, tab: { url: "https://a.test/#/next" } });
  });

  it("标签在动作前已在加载、仅地址变化后完成时不误报 LOAD_TIMEOUT", async () => {
    // 标签本来就在加载中：新导航可能只发 url 事件（status 一直是 loading）
    tab.status = "loading";
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 1000, settleMs: 300 });
    await vi.advanceTimersByTimeAsync(0);
    update({ url: "https://b.test/" });
    // 让代码读到仍在 loading 的标签后再发出 complete 事件
    await vi.advanceTimersByTimeAsync(0);
    update({ status: "complete", title: "B" });
    await expect(result).resolves.toMatchObject({ navigated: true, tab: { status: "complete" } });
  });

  it("标签在动作前已在加载、无新事件直接完成时视为已导航", async () => {
    tab.status = "loading";
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 1000, settleMs: 300 });
    await vi.advanceTimersByTimeAsync(0);
    update({ status: "complete", title: "B" });
    await expect(result).resolves.toMatchObject({ navigated: true, tab: { status: "complete", title: "B" } });
  });

  it("加载超时返回 LOAD_TIMEOUT", async () => {
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 1000 });
    update({ status: "loading" });
    const settled = expect(result).rejects.toMatchObject({ code: "LOAD_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(1100);
    await settled;
    expect(listeners.size).toBe(0);
  });

  it("不等待时触发后立即返回当前标签", async () => {
    const trigger = vi.fn(async () => {});
    await expect(navigateTab(5, trigger, { wait: "none", timeoutMs: 5000 })).resolves.toMatchObject({
      tab: { id: 5 },
    });
    expect(trigger).toHaveBeenCalled();
  });

  it("等待加载完成与地址匹配", async () => {
    tab.status = "loading";
    const loaded = waitForTabComplete(5, 5000);
    update({ status: "complete" });
    await expect(loaded).resolves.toMatchObject({ status: "complete" });

    const url = waitForTabUrl(5, /\/done$/, 5000);
    update({ url: "https://a.test/step" });
    update({ url: "https://a.test/done" });
    await expect(url).resolves.toMatchObject({ url: "https://a.test/done" });

    const never = waitForTabUrl(5, /nope/, 500);
    const rejected = expect(never).rejects.toMatchObject({ code: "WAIT_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(600);
    await rejected;
  });

  // Chrome 的顺序：loading 与地址、网络错误、错误页 complete
  function loadErrorPage(error: string) {
    update({ status: "loading", url: "https://b.test/" });
    navigation("onErrorOccurred", { error });
    update({ status: "complete" });
  }

  it("目标站点无法连接时报告 LOAD_FAILED 与网络错误", async () => {
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 5000 });
    loadErrorPage("net::ERR_CONNECTION_REFUSED");
    const { failure } = await result;
    expect(failure).toMatchObject({ code: "LOAD_FAILED" });
    expect(failure?.message).toContain("https://b.test/");
    expect(failure?.message).toContain("net::ERR_CONNECTION_REFUSED");
    expect(Object.values(navListeners).every((set) => set.size === 0)).toBe(true);
  });

  it("没有正文的错误状态页仍算加载成功", async () => {
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 5000 });
    loadErrorPage("net::ERR_HTTP_RESPONSE_CODE_FAILURE");
    await expect(result).resolves.toMatchObject({ navigated: true, failure: undefined });
  });

  it.each(["net::ERR_ABORTED", "Error code 2152398850"])("被取消的导航（%s）不算失败", async (error) => {
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 5000 });
    navigation("onErrorOccurred", { error });
    update({ status: "loading", url: "https://b.test/" });
    update({ status: "complete" });
    await expect(result).resolves.toMatchObject({ navigated: true, failure: undefined });
  });

  it("加载失败只认主框架与目标标签，之后成功提交则清除", () => {
    const failures = watchLoadFailures();
    navigation("onErrorOccurred", { frameId: 3, error: "net::ERR_FAILED" });
    navigation("onErrorOccurred", { tabId: 6, error: "net::ERR_FAILED" });
    expect(failures.get(5)).toBeUndefined();
    expect(failures.get(6)).toMatchObject({ code: "LOAD_FAILED" });
    navigation("onCommitted", { tabId: 6, frameId: 3 });
    expect(failures.get(6)).toBeDefined();
    navigation("onCommitted", { tabId: 6 });
    expect(failures.get(6)).toBeUndefined();
    failures.stop();
  });

  // 以下事件顺序取自真实 Chromium：导航开始只有 onBeforeNavigate，标签事件要等服务器应答
  function startNavigation(url = "https://b.test/") {
    Object.assign(tab, { status: "loading", pendingUrl: url });
    navigation("onBeforeNavigate", { url });
  }

  function commitAndComplete(url = "https://b.test/") {
    tab.pendingUrl = undefined;
    update({ status: "loading", url });
    navigation("onCommitted", { url });
    update({ status: "complete" });
  }

  async function isSettled(result: Promise<unknown>) {
    let settled = false;
    void result.finally(() => (settled = true)).catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    return settled;
  }

  it.each([undefined, 300])("服务器 3 秒后才应答时等到新页面（settleMs=%s）", async (settleMs) => {
    const result = navigateTab(5, async () => startNavigation(), { wait: "load", timeoutMs: 5000, settleMs });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await isSettled(result)).toBe(false);
    commitAndComplete();
    await expect(result).resolves.toMatchObject({ navigated: true, tab: { url: "https://b.test/" } });
  });

  it("服务器一直不应答时按 timeoutMs 报 LOAD_TIMEOUT", async () => {
    const result = navigateTab(5, async () => startNavigation(), { wait: "load", timeoutMs: 2000 });
    const settled = expect(result).rejects.toMatchObject({ code: "LOAD_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(1900);
    expect(await isSettled(result)).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    await settled;
    expect(Object.values(navListeners).every((set) => set.size === 0)).toBe(true);
  });

  it("离开确认框拦住导航时继续等待而非返回旧页面", async () => {
    const trigger = async () => void (tab.pendingUrl = "https://b.test/");
    const result = navigateTab(5, trigger, { wait: "load", timeoutMs: 5000 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(await isSettled(result)).toBe(false);
    startNavigation();
    commitAndComplete();
    await expect(result).resolves.toMatchObject({ navigated: true, tab: { url: "https://b.test/" } });
  });

  it("动作前就在等待的导航不拖住未触发导航的动作", async () => {
    Object.assign(tab, { status: "loading", pendingUrl: "https://slow.test/" });
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 5000, settleMs: 300 });
    await vi.advanceTimersByTimeAsync(300);
    await expect(result).resolves.toMatchObject({ navigated: false });
  });

  it("慢速下载在取消事件后返回原页面且不报告导航", async () => {
    const result = navigateTab(5, async () => startNavigation(), { wait: "load", timeoutMs: 5000 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(await isSettled(result)).toBe(false);
    Object.assign(tab, { status: "complete", pendingUrl: undefined });
    navigation("onErrorOccurred", { error: "net::ERR_ABORTED" });
    await expect(result).resolves.toMatchObject({
      navigated: false,
      tab: { url: "https://a.test/" },
      failure: undefined,
    });
  });

  it.each([
    ["一直加载不完", undefined],
    ["随后加载完", 500],
  ])("原页面%s时，下载仍返回原页面且不报告导航", async (_name, completeAfterMs) => {
    tab.status = "loading";
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 5000 });
    startNavigation("https://b.test/redirect");
    tab.pendingUrl = undefined;
    navigation("onErrorOccurred", { url: "https://b.test/file", error: "net::ERR_ABORTED" });
    if (completeAfterMs) {
      await vi.advanceTimersByTimeAsync(completeAfterMs);
      update({ status: "complete" });
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(await isSettled(result)).toBe(true);
    await expect(result).resolves.toMatchObject({ navigated: false, tab: { url: "https://a.test/" } });
  });

  it("下载取消后紧接着的新导航仍等到新页面", async () => {
    tab.status = "loading";
    const result = navigateTab(5, async () => startNavigation(), { wait: "load", timeoutMs: 5000 });
    navigation("onErrorOccurred", { error: "net::ERR_ABORTED" });
    await vi.advanceTimersByTimeAsync(500);
    startNavigation("https://c.test/");
    // Firefox 没有 pendingUrl
    tab.pendingUrl = undefined;
    navigation("onErrorOccurred", { url: "https://a.test/", error: "Error code 2152398850" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await isSettled(result)).toBe(false);
    commitAndComplete("https://c.test/");
    await expect(result).resolves.toMatchObject({ navigated: true, tab: { url: "https://c.test/" } });
  });

  it("服务器重定向后等到最终页面", async () => {
    const result = navigateTab(5, async () => startNavigation("https://b.test/old"), { wait: "load", timeoutMs: 5000 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(await isSettled(result)).toBe(false);
    commitAndComplete("https://b.test/new");
    await expect(result).resolves.toMatchObject({
      navigated: true,
      tab: { url: "https://b.test/new" },
      failure: undefined,
    });
  });

  it("后退到缓存页面时等到该页面", async () => {
    const result = navigateTab(5, async () => startNavigation("https://prev.test/"), { wait: "load", timeoutMs: 5000 });
    commitAndComplete("https://prev.test/");
    expect(await isSettled(result)).toBe(true);
    await expect(result).resolves.toMatchObject({ navigated: true, tab: { url: "https://prev.test/" } });
  });

  it("取代加载中的页面时，旧导航的取消事件不结束等待", async () => {
    tab.status = "loading";
    const result = navigateTab(5, async () => startNavigation(), { wait: "load", timeoutMs: 5000 });
    navigation("onErrorOccurred", { url: "https://a.test/", error: "net::ERR_ABORTED" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await isSettled(result)).toBe(false);
    commitAndComplete();
    await expect(result).resolves.toMatchObject({ navigated: true, tab: { url: "https://b.test/" } });
  });

  it("先改地址再跳转到慢页面时等到新页面", async () => {
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 5000, settleMs: 300 });
    Object.assign(tab, { status: "loading", url: "https://a.test/p", pendingUrl: "https://b.test/" });
    // Chrome 为 pushState 立即报告 complete，此时标签实际仍在加载
    for (const change of [{ status: "loading", url: "https://a.test/p" }, { status: "complete" }] as const)
      for (const listener of [...listeners]) listener(5, change, tab as chrome.tabs.Tab);
    navigation("onBeforeNavigate");
    await vi.advanceTimersByTimeAsync(2000);
    expect(await isSettled(result)).toBe(false);
    commitAndComplete();
    await expect(result).resolves.toMatchObject({ navigated: true, tab: { url: "https://b.test/" } });
  });

  it.each([
    ["锚点", [{ status: "loading", url: "https://a.test/#x" }, { status: "complete" }]],
    ["相同锚点", [{ status: "loading" }, { status: "complete" }]],
  ] as const)("同文档跳转（%s）立即返回", async (_name, changes) => {
    const result = navigateTab(5, async () => {}, { wait: "load", timeoutMs: 5000 });
    for (const change of changes) update(change);
    expect(await isSettled(result)).toBe(true);
    await expect(result).resolves.toMatchObject({ navigated: true, tab: { status: "complete" } });
  });

  it("慢速应答后连接失败时报告 LOAD_FAILED，错误页自动重试不掩盖失败", async () => {
    const result = navigateTab(5, async () => startNavigation(), { wait: "load", timeoutMs: 5000 });
    await vi.advanceTimersByTimeAsync(1500);
    tab.pendingUrl = undefined;
    loadErrorPage("net::ERR_CONNECTION_REFUSED");
    startNavigation();
    await expect(result).resolves.toMatchObject({ failure: { code: "LOAD_FAILED" } });
  });
});
