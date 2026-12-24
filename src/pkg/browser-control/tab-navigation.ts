import { BrowserControlError } from "./errors";

export type TabWaitMode = "load" | "none";
export type NavigateOptions = {
  wait: TabWaitMode;
  timeoutMs: number;
  // 动作可能不导航：在此时间内未开始导航则直接返回
  settleMs?: number;
};
// failure：主框架加载失败，标签停在浏览器错误页；由调用方复查落地地址后抛出
export type NavigateResult = { navigated: boolean; tab: chrome.tabs.Tab; failure?: BrowserControlError };

// 等待导航时 URL 不变的同文档跳转可能没有 loading 事件，给它一个短窗口
const SAME_DOCUMENT_GRACE_MS = 1000;

// 下载、204 响应与被新导航取代都以“已取消”结束，标签留在原页面，不算失败；
// Firefox 用 nsresult 数字表示：BINDING_ABORTED、BINDING_RETARGETED、PARSED_DATA_CACHED、WONT_HANDLE_CONTENT
const CANCELLED_ERRORS = new Set([
  "net::ERR_ABORTED",
  "Error code 2152398850",
  "Error code 2152398852",
  "Error code 2152398881",
  "Error code 2153578497",
]);
// 服务器已应答，只是错误状态没有正文，Chrome 以自带页面代替
const EMPTY_ERROR_STATUS = "net::ERR_HTTP_RESPONSE_CODE_FAILURE";

export type LoadFailures = { get: (tabId: number) => BrowserControlError | undefined; stop: () => void };

// 加载失败的标签同样以 complete 结束，网络错误只出现在 webNavigation 事件中；须在触发导航前注册
export function watchLoadFailures(): LoadFailures {
  const failures = new Map<number, BrowserControlError>();
  const onError = ({ tabId, frameId, url, error }: chrome.webNavigation.WebNavigationFramedErrorCallbackDetails) => {
    if (frameId !== 0 || CANCELLED_ERRORS.has(error) || error === EMPTY_ERROR_STATUS) return;
    failures.set(tabId, new BrowserControlError("LOAD_FAILED", `tab ${tabId} could not load ${url}: ${error}`));
  };
  const onCommitted = ({ tabId, frameId }: { tabId: number; frameId: number }) => {
    if (frameId === 0) failures.delete(tabId);
  };
  chrome.webNavigation.onErrorOccurred.addListener(onError);
  chrome.webNavigation.onCommitted.addListener(onCommitted);
  return {
    get: (tabId) => failures.get(tabId),
    stop: () => {
      chrome.webNavigation.onErrorOccurred.removeListener(onError);
      chrome.webNavigation.onCommitted.removeListener(onCommitted);
    },
  };
}

type Watch = {
  started: Promise<void>;
  completed: Promise<void>;
  urlChanged: () => boolean;
  seedLoading: () => void;
  stop: () => void;
};

// 在触发导航前注册，避免错过事件或把旧页面的 complete 当作新页面
// 标签在动作前已在加载时由调用方 seedLoading 种下标记：此后只来 url 事件、或直接 complete，也能认出这次加载
function watchTab(tabId: number): Watch {
  let urlChanged = false;
  let loading = false;
  let markStarted!: () => void;
  let markCompleted!: () => void;
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  const completed = new Promise<void>((resolve) => (markCompleted = resolve));
  const listener = (id: number, change: chrome.tabs.OnUpdatedInfo) => {
    if (id !== tabId) return;
    if (change.url) {
      urlChanged = true;
      markStarted();
    }
    if (change.status === "loading") {
      loading = true;
      markStarted();
    }
    if (change.status === "complete" && loading) {
      markStarted();
      markCompleted();
    }
  };
  chrome.tabs.onUpdated.addListener(listener);
  return {
    started,
    completed,
    urlChanged: () => urlChanged,
    seedLoading: () => {
      loading = true;
    },
    stop: () => chrome.tabs.onUpdated.removeListener(listener),
  };
}

function deadline<T>(promise: Promise<T>, timeoutMs: number, onTimeout: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(onTimeout()), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

const elapsed = <T>(promise: Promise<T>, ms: number) =>
  deadline(
    promise.then(() => true),
    ms,
    () => new Error("elapsed")
  ).catch(() => false);

export async function navigateTab(
  tabId: number,
  trigger: () => Promise<unknown>,
  options: NavigateOptions
): Promise<NavigateResult> {
  const watch = watchTab(tabId);
  const failures = watchLoadFailures();
  const loadTimeout = () =>
    new BrowserControlError("LOAD_TIMEOUT", `tab ${tabId} did not finish loading within ${options.timeoutMs}ms`);
  try {
    const initial = await chrome.tabs.get(tabId).catch(() => undefined);
    if (initial?.status === "loading") watch.seedLoading();
    await trigger();
    if (options.wait === "none") return { navigated: false, tab: await chrome.tabs.get(tabId) };
    const grace = options.settleMs ?? SAME_DOCUMENT_GRACE_MS;
    const started = await elapsed(watch.started, grace);
    if (!started) return { navigated: false, tab: await chrome.tabs.get(tabId) };
    const current = await chrome.tabs.get(tabId);
    // 仅地址变化（单页应用或锚点）没有加载周期
    if (current.status === "complete" && watch.urlChanged()) {
      const loading = await elapsed(watch.completed, 0);
      if (!loading) return { navigated: true, tab: current };
    }
    await deadline(watch.completed, options.timeoutMs, loadTimeout);
    return { navigated: true, tab: await chrome.tabs.get(tabId), failure: failures.get(tabId) };
  } finally {
    watch.stop();
    failures.stop();
  }
}

export async function waitForTabComplete(tabId: number, timeoutMs: number): Promise<chrome.tabs.Tab> {
  return waitForTab(tabId, timeoutMs, (tab) => tab.status === "complete", "load");
}

export async function waitForTabUrl(tabId: number, pattern: RegExp, timeoutMs: number): Promise<chrome.tabs.Tab> {
  return waitForTab(tabId, timeoutMs, (tab) => pattern.test(tab.url || tab.pendingUrl || ""), `url ${pattern}`);
}

async function waitForTab(
  tabId: number,
  timeoutMs: number,
  done: (tab: chrome.tabs.Tab) => boolean,
  label: string
): Promise<chrome.tabs.Tab> {
  let listener!: (id: number, change: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) => void;
  const matched = new Promise<chrome.tabs.Tab>((resolve) => {
    listener = (id, _change, tab) => {
      if (id === tabId && done(tab)) resolve(tab);
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
  try {
    const current = await chrome.tabs.get(tabId);
    if (done(current)) return current;
    return await deadline(
      matched,
      timeoutMs,
      () => new BrowserControlError("WAIT_TIMEOUT", `tab ${tabId} ${label} not reached within ${timeoutMs}ms`)
    );
  } finally {
    chrome.tabs.onUpdated.removeListener(listener);
  }
}
