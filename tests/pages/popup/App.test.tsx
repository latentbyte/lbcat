import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { render, setupGlobalMocks } from "@Tests/test-utils";
import App from "@App/pages/popup/App";
import { ExtVersion } from "@App/app/const";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// Use vi.hoisted to avoid hoisting pitfalls
const hoisted = vi.hoisted(() => {
  const mockPopupClient = {
    getCurrentTab: vi.fn().mockResolvedValue({ id: 1, url: "https://example.com", title: "Test Page" }),
    getPopupData: vi.fn().mockResolvedValue({
      scriptList: [{ id: "1", name: "Test Script 1", enable: true, menus: [], runNum: 0, updatetime: Date.now() }],
      backScriptList: [
        { id: "2", name: "Background Script 1", enable: true, menus: [], runNum: 0, updatetime: Date.now() },
      ],
      isBlacklist: false,
    }),
    menuClick: vi.fn(),
  };

  const mockScriptClient = {
    run: vi.fn(),
    stop: vi.fn(),
    enableScript: vi.fn(),
    disableScript: vi.fn(),
    deleteScript: vi.fn(),
  };

  const mockSystemConfig = {
    getEnableScript: () => Promise.resolve(true),
    setEnableScript: vi.fn(),
    getCheckUpdate: () => Promise.resolve({ version: "1.0.0-beta.1", notice: "", isRead: false }),
    setCheckUpdate: vi.fn(),
    getMenuExpandNum: () => Promise.resolve(5),
  };

  const mockMessageQueue = {
    subscribe: () => () => {},
  };

  return { mockPopupClient, mockScriptClient, mockSystemConfig, mockMessageQueue };
});

// IMPORTANT: mock the exact paths used by App
vi.mock("@App/pages/store/features/script", () => ({
  popupClient: hoisted.mockPopupClient,
  scriptClient: hoisted.mockScriptClient,
}));

vi.mock("@App/pages/store/global", () => ({
  systemConfig: hoisted.mockSystemConfig,
  messageQueue: hoisted.mockMessageQueue,
  message: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
  subscribeMessage: () => vi.fn(),
}));

vi.mock("@App/pkg/utils/utils", () => ({
  checkUserScriptsAvailable: vi.fn(() => true),
  getBrowserType: vi.fn(() => "chrome"),
  getCurrentTab: vi.fn().mockResolvedValue({
    id: 1,
    url: "https://example.com",
    title: "Example",
  }),
  BrowserType: {
    Edge: 2,
    Chrome: 1,
    noUserScriptsAPI: 64,
    guardedByDeveloperMode: 128,
    guardedByAllowScript: 256,
    Mouse: 1,
    Touch: 2,
  },
  isPermissionOk: vi.fn(async (_s: string) => true),
}));

vi.mock("@App/locales/locales", () => ({
  localePath: "",
  initLocales: vi.fn(),
  changeLanguage: vi.fn(),
  i18nLang: vi.fn((): string => "en"),
  i18nName: vi.fn((script: any) => script.name),
  i18nDescription: vi.fn((script: any) => script.metadata?.description || ""),
  matchLanguage: () => Promise.resolve(undefined),
  isChineseUser: vi.fn(() => true),
  t: vi.fn((key: string) => key),
  default: {
    changeLanguage: vi.fn(),
    t: vi.fn((key: string) => key),
    store: {
      data: {},
    },
  },
  i18n: {
    changeLanguage: vi.fn(),
    t: vi.fn((key: string) => key),
    store: {
      data: {},
    },
  },
}));

beforeEach(() => {
  setupGlobalMocks(); // Setup global window mocks
  vi.clearAllMocks();

  // Default tabs query behavior for tests
  vi.spyOn(chrome.tabs, "query").mockImplementation((_query: any, callback?: (tabs: chrome.tabs.Tab[]) => void) => {
    const mockTabs = [{ id: 1, url: "https://example.com", title: "Example", active: true }] as chrome.tabs.Tab[];
    callback?.(mockTabs);
    return Promise.resolve(mockTabs);
  });
  vi.spyOn(chrome.action, "getBadgeText").mockImplementation(() => Promise.resolve(""));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Popup App Component", () => {
  it("should render popup app successfully", async () => {
    render(<App />);

    // 应用应该成功渲染
    expect(document.body).toBeInTheDocument();
  });

  it("点击版本号不应向上游服务器检查扩展更新", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    render(<App />);

    const version = await screen.findByText("v" + ExtVersion);
    fireEvent.click(version);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(fetchSpy.mock.calls.map(([url]) => String(url)).join()).not.toContain("ext.scriptcat.org");
  });

  it("更多菜单的项目链接应指向 LBcat 而非上游 ScriptCat", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<App />);

    const more = document.querySelector(".arco-icon-more-vertical")?.closest("button");
    expect(more).toBeTruthy();
    fireEvent.click(more!);

    for (const label of ["report_issue", "project_docs", "GitHub"]) {
      fireEvent.click(await screen.findByText(label));
    }
    const opened = openSpy.mock.calls.map(([url]) => String(url));
    expect(opened).toHaveLength(3);
    for (const url of opened) {
      expect(url.startsWith("https://github.com/latentbyte/lbcat")).toBe(true);
    }
    expect(opened[0]).toContain("/issues/new?");
    expect(screen.queryByText("community")).toBeNull();
  });

  it("报告问题应在 LBcat 仓库预填模板、版本与浏览器信息", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<App />);

    const more = document.querySelector(".arco-icon-more-vertical")?.closest("button");
    fireEvent.click(more!);
    fireEvent.click(await screen.findByText("report_issue"));

    const url = new URL(String(openSpy.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe("https://github.com/latentbyte/lbcat/issues/new");
    expect(url.searchParams.get("template")).toBe("bug_report.yaml");
    expect(url.searchParams.get("scriptcat-version")).toBe(ExtVersion);
    expect(url.searchParams.get("browser-version")).toBe(navigator.userAgent);
    // 预填参数必须对应 LBcat 仓库模板里的字段 id
    for (const template of ["bug_report.yaml", "bug_report_en.yaml"]) {
      const yaml = readFileSync(`.github/ISSUE_TEMPLATE/${template}`, "utf8");
      expect(yaml).toContain("id: scriptcat-version");
      expect(yaml).toContain("id: browser-version");
    }
  });

  it("should render basic UI elements", async () => {
    render(<App />);

    await waitFor(() => {
      // 检查是否有LBcat标题
      expect(screen.getByText("LBcat")).toBeInTheDocument();
    });
  });

  // it("should handle chrome extension calls", async () => {
  //   render(<App />);

  //   // 验证初始化时调用了必要的API
  //   await waitFor(() => {
  //     expect(chrome.tabs.query).toHaveBeenCalled();
  //   });
  // });

  it("should display scripts in the menu list", async () => {
    // 确保URL被正确设置以避免ScriptMenuList中的URL错误
    vi.spyOn(chrome.tabs, "query").mockImplementation((query, callback) => {
      const mockTabs = [
        {
          id: 1,
          url: "https://example.com/test",
          title: "Example",
          active: true,
        },
      ] as chrome.tabs.Tab[];
      if (callback) {
        callback(mockTabs);
      }
      return Promise.resolve(mockTabs);
    });

    render(<App />);

    // 等待组件渲染完成，但不期望特定的脚本名称出现
    await waitFor(
      () => {
        // 检查是否存在折叠面板结构
        expect(screen.getByText("current_page_scripts (0/0)")).toBeInTheDocument();
        expect(screen.getByText("enabled_background_scripts (0/0)")).toBeInTheDocument();
      },
      { timeout: 3000 }
    );
  });

  it("弹窗应只有一个滚动容器：脚本列表不自带 maxHeight/overflow", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("LBcat")).toBeInTheDocument();
    });
    const collapse = document.querySelector<HTMLElement>(".arco-collapse");
    expect(collapse).toBeTruthy();
    // 列表自带滚动框时，卡片区上方的内容会把列表推到弹窗折叠线以下且无法滚到
    expect(collapse!.style.maxHeight).toBe("");
    expect(collapse!.style.overflow).toBe("");
  });

  it("弹窗样式应让文档本身成为滚动容器", () => {
    const css = readFileSync("src/pages/popup/index.css", "utf8");
    // 全局 #root 的 overscroll-behavior:none 会阻断弹窗内的滚动链
    expect(css).toMatch(/#root\s*\{[^}]*overscroll-behavior:\s*auto/);
  });

  it("should handle popup client initialization", async () => {
    render(<App />);

    // 验证chrome tabs API被调用
    // await waitFor(
    //   () => {
    //     expect(chrome.tabs.query).toHaveBeenCalled();
    //   },
    //   { timeout: 1000 }
    // );

    // 验证UI渲染正常，说明组件初始化成功
    await waitFor(
      () => {
        expect(screen.getByText("LBcat")).toBeInTheDocument();
        expect(screen.getByText("current_page_scripts (0/0)")).toBeInTheDocument();
        expect(screen.getByText("enabled_background_scripts (0/0)")).toBeInTheDocument();
        expect(screen.getByText("v" + ExtVersion)).toBeInTheDocument();
      },
      { timeout: 3000 }
    );
  });
});
