import { initTestEnv } from "@Tests/utils";
import { RuntimeService } from "./runtime";
import { vi, describe, it, expect, beforeEach, afterEach, onTestFinished, type MockedFunction } from "vitest";
import { randomUUID } from "crypto";
import type { Script, ScriptRunResource } from "@App/app/repo/scripts";
import type { CompiledResource } from "@App/app/repo/resource";
import { SCRIPT_STATUS_DISABLE, SCRIPT_STATUS_ENABLE, SCRIPT_TYPE_NORMAL } from "@App/app/repo/scripts";
import type { ValueUpdateDataEncoded } from "../content/types";
import { buildScriptRunResourceBasic, getCombinedMeta } from "./utils";
import type { SystemConfig } from "@App/pkg/config/config";
import type { Group } from "@Packages/message/server";
import type { ServiceWorkerMessageSend, WindowMessageBody } from "@Packages/message/window_message";
import type { IMessageQueue } from "@Packages/message/message_queue";
import type { ValueService } from "./value";
import type { ScriptService } from "./script";
import type { ResourceService } from "./resource";
import type { ScriptDAO } from "@App/app/repo/scripts";
import { LocalStorageDAO } from "@App/app/repo/localStorage";
import type { MessageConnect, TMessage } from "@Packages/message/types";
import { obtainBlackList } from "@App/pkg/utils/utils";
import { extractUrlPatterns } from "@App/pkg/utils/url_matcher";

initTestEnv();

describe.concurrent("RuntimeService - getPageScriptMatchingResultByUrl 脚本匹配", () => {
  let runtime: RuntimeService;
  let mockSystemConfig: {
    getBlacklist: MockedFunction<() => string>;
  };
  let mockScriptService: {
    buildScriptRunResource: MockedFunction<(script: Script, scriptFlag?: string) => ScriptRunResource>;
  };

  // 测试数据创建工具函数
  const createMockScript = (overrides: Partial<Script> = {}): Script => ({
    uuid: randomUUID(),
    name: "test-script",
    namespace: "test-namespace",
    type: SCRIPT_TYPE_NORMAL,
    status: SCRIPT_STATUS_ENABLE,
    sort: 0,
    runStatus: "running" as const,
    createtime: Date.now(),
    checktime: Date.now(),
    metadata: {
      match: ["https://www.example.com/*"],
    },
    ...overrides,
  });

  const createScriptRunResource = (script: Script): ScriptRunResource => {
    let metadata = { ...script.metadata };
    const { match, include, exclude } = metadata;
    const originalMetadata = { match, include, exclude }; // 目前只需要 match, include, exclude
    if (script.selfMetadata) {
      metadata = getCombinedMeta(script.metadata, script.selfMetadata);
    }
    return {
      ...script,
      code: "// test code",
      flag: "",
      value: {},
      resource: {},
      metadata,
      originalMetadata,
    };
  };

  beforeEach(() => {
    // 创建所有必需的mock对象
    mockSystemConfig = {
      getBlacklist: vi.fn().mockReturnValue(""),
    };

    mockScriptService = {
      buildScriptRunResource: vi.fn(),
    };

    const mockGroup = {
      use: vi.fn().mockReturnThis(),
    } as unknown as Group;
    const mockSender = {
      async init() {},
      messageHandle(_data: WindowMessageBody) {},
      async connect(_data: TMessage): Promise<MessageConnect> {
        return {} as MessageConnect;
      },
      async sendMessage<T = any>(_data: TMessage): Promise<T> {
        return {} as T;
      },
    } as ServiceWorkerMessageSend;
    const mockMessageQueue = {
      group: vi.fn().mockReturnValue(mockGroup),
    } as unknown as IMessageQueue;
    const mockValueService = {} as ValueService;
    const mockResourceService = {} as ResourceService;
    const mockScriptDAO = {
      all: vi.fn().mockResolvedValue([]),
    } as unknown as ScriptDAO;
    const mockLocalStorageDAO = new LocalStorageDAO();

    runtime = new RuntimeService(
      mockSystemConfig as unknown as SystemConfig,
      mockGroup,
      mockSender,
      mockMessageQueue,
      mockValueService,
      mockScriptService as unknown as ScriptService,
      mockResourceService,
      mockScriptDAO,
      mockLocalStorageDAO
    );
  });

  describe.concurrent("scripting fallback bootstrap", () => {
    it.concurrent("should register scripting plus page runtimes when userScripts is unavailable", () => {
      const scripts = runtime.getScriptingBootstrapScripts({
        excludeMatches: ["https://blocked.example.com/*"],
        includePageRuntimes: true,
      });

      expect(scripts).toHaveLength(3);
      expect(scripts.map((script) => script.id)).toEqual([
        "scriptcat-scripting",
        "scriptcat-inject",
        "scriptcat-content",
      ]);
      expect(scripts[1].world).toBe("MAIN");
      expect(scripts.every((script) => script.matches?.includes("https://*/*"))).toBe(true);
      expect(scripts.every((script) => !script.matches?.includes("<all_urls>"))).toBe(true);
      expect(scripts.every((script) => script.runAt === "document_start")).toBe(true);
      expect(scripts.every((script) => script.excludeMatches?.[0] === "https://blocked.example.com/*")).toBe(true);
    });
  });

  describe.sequential("页面脚本注册状态", () => {
    it("应报告 userScripts 可用性、总开关、注册数量与引导脚本", async () => {
      runtime.isUserScriptsAvailable = true;
      runtime.isScriptingFallbackAvailable = false;
      runtime.isLoadScripts = true;
      const userScriptsMock = chrome.userScripts as unknown as { scripts: { id: string }[] };
      const previous = userScriptsMock.scripts;
      userScriptsMock.scripts = [
        { id: "scriptcat-inject" },
        { id: "scriptcat-content" },
        { id: "11111111-1111-4111-8111-111111111111" },
        { id: "22222222-2222-4222-8222-222222222222" },
      ];
      // 内容脚本引导 scriptcat-scripting 经由 chrome.scripting 注册
      Object.defineProperty(chrome, "scripting", {
        value: { getRegisteredContentScripts: async () => [{ id: "scriptcat-scripting" }] },
        configurable: true,
      });
      onTestFinished(() => {
        userScriptsMock.scripts = previous;
        delete (chrome as { scripting?: unknown }).scripting;
      });
      const getScripts = vi.spyOn(chrome.userScripts, "getScripts");

      const status = await runtime.getPageScriptStatus();

      expect(getScripts).toHaveBeenCalledTimes(1);
      expect(status).toEqual({
        userScriptsApi: true,
        scriptingFallback: false,
        enabled: true,
        registration: {
          state: expect.stringMatching(/^(registered|unregistered|unset)$/),
          scripts: 2,
          bootstrap: ["scriptcat-inject", "scriptcat-content", "scriptcat-scripting"],
        },
      });
    });

    it("初始化完成前应等待初始化结果，避免误报 userScripts 不可用", async () => {
      runtime.isUserScriptsAvailable = false;
      let finishInit!: (value: boolean) => void;
      runtime.initReady = new Promise<boolean>((resolve) => {
        finishInit = resolve;
      });
      onTestFinished(() => {
        runtime.initReady = false;
      });

      const pending = runtime.getPageScriptStatus();
      runtime.isUserScriptsAvailable = true;
      runtime.isLoadScripts = true;
      finishInit(true);

      expect((await pending).userScriptsApi).toBe(true);
    });

    it("userScripts 不可用时不应调用 userScripts API", async () => {
      runtime.isUserScriptsAvailable = false;
      runtime.isScriptingFallbackAvailable = false;
      runtime.isLoadScripts = false;
      const getScripts = vi.spyOn(chrome.userScripts, "getScripts");
      getScripts.mockClear();

      const status = await runtime.getPageScriptStatus();

      expect(getScripts).not.toHaveBeenCalled();
      expect(status).toMatchObject({
        userScriptsApi: false,
        enabled: false,
        registration: { scripts: 0, bootstrap: [] },
      });
    });
  });

  describe.concurrent("脚本匹配基础功能", () => {
    it.concurrent("应该匹配没有自定义metadata的脚本", async () => {
      // Arrange
      const script = createMockScript({
        metadata: {
          match: ["https://www.example.com/*"],
        },
      });

      const scriptRunResource = createScriptRunResource(script);
      mockScriptService.buildScriptRunResource.mockReturnValue(scriptRunResource);

      // Act
      const scriptMatchInfo = await runtime.applyScriptMatchInfo(scriptRunResource);
      expect(scriptMatchInfo).toBeDefined();
      const result = runtime.getPageScriptMatchingResultByUrl("https://www.example.com/path");

      // Assert
      // expect(mockScriptService.buildScriptRunResource).toHaveBeenCalledWith(script);
      expect(result.has(script.uuid)).toBe(true);

      const matchInfo = result.get(script.uuid);
      expect(matchInfo).toBeDefined();
      expect(matchInfo!.effective).toBe(true);
    });

    it.concurrent("应该正确处理被自定义规则排除的脚本", async () => {
      // Arrange
      const script = createMockScript({
        metadata: {
          match: ["https://www.example.com/*"],
        },
        selfMetadata: {
          exclude: ["https://www.example.com/*"],
        },
      });

      const scriptRunResource = createScriptRunResource(script);
      mockScriptService.buildScriptRunResource.mockReturnValue(scriptRunResource);

      // Act
      const scriptMatchInfo = await runtime.applyScriptMatchInfo(scriptRunResource);
      expect(scriptMatchInfo).toBeDefined();

      // 测试默认查询（不包含无效匹配）
      const defaultResult = runtime.getPageScriptMatchingResultByUrl("https://www.example.com/path");

      // 测试包含无效匹配的查询
      const allResult = runtime.getPageScriptMatchingResultByUrl("https://www.example.com/path", true, true);

      // Assert
      // expect(mockScriptService.buildScriptRunResource).toHaveBeenCalledWith(script);

      // 默认查询应该不包含被排除的脚本
      expect(defaultResult.has(script.uuid)).toBe(false);

      // 包含无效匹配的查询应该包含被排除的脚本，但标记为无效
      expect(allResult.has(script.uuid)).toBe(true);
      const matchInfo = allResult.get(script.uuid);
      expect(matchInfo).toBeDefined();
      expect(matchInfo!.effective).toBe(false);
    });
  });

  describe.concurrent("脚本匹配边界情况", () => {
    it.concurrent("应该正确处理多个匹配规则的脚本", async () => {
      // Arrange
      const script = createMockScript({
        metadata: {
          match: ["https://www.example.com/*", "https://www.test.com/*"],
          include: ["*://*/api/*"],
        },
      });

      const scriptRunResource = createScriptRunResource(script);
      mockScriptService.buildScriptRunResource.mockReturnValue(scriptRunResource);

      // Act
      const scriptMatchInfo = await runtime.applyScriptMatchInfo(scriptRunResource);
      expect(scriptMatchInfo).toBeDefined();

      // 测试匹配第一个规则
      const result1 = runtime.getPageScriptMatchingResultByUrl("https://www.example.com/path");
      // 测试匹配第二个规则
      const result2 = runtime.getPageScriptMatchingResultByUrl("https://www.test.com/page");
      // 测试匹配include规则
      const result3 = runtime.getPageScriptMatchingResultByUrl("https://example.org/api/users");
      // 测试不匹配的URL
      const result4 = runtime.getPageScriptMatchingResultByUrl("https://other.com/page");

      // Assert
      expect(result1.has(script.uuid)).toBe(true);
      expect(result1.get(script.uuid)?.effective).toBe(true);

      expect(result2.has(script.uuid)).toBe(true);
      expect(result2.get(script.uuid)?.effective).toBe(true);

      expect(result3.has(script.uuid)).toBe(true);
      expect(result3.get(script.uuid)?.effective).toBe(true);

      expect(result4.has(script.uuid)).toBe(false);
    });

    it.concurrent("应该正确处理include和exclude规则的优先级", async () => {
      // Arrange
      const script = createMockScript({
        metadata: {
          include: ["*://www.example.com/*"],
        },
        selfMetadata: {
          exclude: ["*://www.example.com/admin/*"],
        },
      });

      const scriptRunResource = createScriptRunResource(script);
      mockScriptService.buildScriptRunResource.mockReturnValue(scriptRunResource);

      // Act
      const scriptMatchInfo = await runtime.applyScriptMatchInfo(scriptRunResource);
      expect(scriptMatchInfo).toBeDefined();

      // 测试被include但不被exclude的URL
      const includeResult = runtime.getPageScriptMatchingResultByUrl("https://www.example.com/user");
      // 测试被include但也被exclude的URL
      const excludeResult = runtime.getPageScriptMatchingResultByUrl("https://www.example.com/admin/panel");
      // 测试被include但也被exclude的URL（包含无效匹配）
      const excludeAllResult = runtime.getPageScriptMatchingResultByUrl(
        "https://www.example.com/admin/panel",
        true,
        true
      );

      // Assert
      expect(includeResult.has(script.uuid)).toBe(true);
      expect(includeResult.get(script.uuid)?.effective).toBe(true);

      expect(excludeResult.has(script.uuid)).toBe(false);

      expect(excludeAllResult.has(script.uuid)).toBe(true);
      expect(excludeAllResult.get(script.uuid)?.effective).toBe(false);
    });
  });

  describe.concurrent("错误处理", () => {
    // it.concurrent("应该正确处理buildScriptRunResource抛出异常的情况", async () => {
    //   // Arrange
    //   const script = createMockScript();
    //   mockScriptService.buildScriptRunResource.mockImplementation(() => {
    //     throw new Error("Build script run resource failed");
    //   });

    //   // Act & Assert
    //   await expect(runtime.applyScriptMatchInfo(script)).rejects.toThrow("Build script run resource failed");
    // });

    it.concurrent("应该正确处理空metadata的脚本", async () => {
      // Arrange
      const script = createMockScript({
        metadata: {},
      });

      const scriptRunResource = createScriptRunResource(script);
      mockScriptService.buildScriptRunResource.mockReturnValue(scriptRunResource);

      // Act
      const scriptMatchInfo = await runtime.applyScriptMatchInfo(scriptRunResource);
      expect(scriptMatchInfo).toBeUndefined();
      const result = runtime.getPageScriptMatchingResultByUrl("https://www.example.com/path");

      // Assert
      expect(result.has(script.uuid)).toBe(false);
    });
  });

  describe.concurrent("includeDisabled 选项", () => {
    it.concurrent("当 includeDisabled=false 时不返回禁用脚本；当 includeDisabled=true 时返回禁用脚本", async () => {
      // Arrange
      // 启用脚本
      const enabledScript = createMockScript({
        metadata: {
          match: ["https://www.example.com/*"],
        },
        status: SCRIPT_STATUS_ENABLE,
      });

      // 禁用脚本
      const disabledScript = createMockScript({
        metadata: {
          match: ["https://www.example.com/*"],
        },
        status: SCRIPT_STATUS_DISABLE,
      });

      const enabledRunResource = createScriptRunResource(enabledScript);
      const disabledRunResource = createScriptRunResource(disabledScript);

      mockScriptService.buildScriptRunResource
        .mockReturnValueOnce(enabledRunResource)
        .mockReturnValueOnce(disabledRunResource);

      // Act
      // 先应用匹配信息（内部应分别记录到 enable/disable 的匹配器中）
      const enabledMatchInfo = await runtime.applyScriptMatchInfo(enabledRunResource);
      const disabledMatchInfo = await runtime.applyScriptMatchInfo(disabledRunResource);

      expect(enabledMatchInfo).toBeDefined();
      expect(disabledMatchInfo).toBeDefined();

      // 默认查询（不包含禁用）
      const defaultResult = runtime.getPageScriptMatchingResultByUrl("https://www.example.com/path");
      // 包含禁用脚本的查询
      const withDisabledResult = runtime.getPageScriptMatchingResultByUrl("https://www.example.com/path", true);

      // Assert
      // 默认不包含禁用脚本
      expect(defaultResult.has(enabledScript.uuid)).toBe(true);
      expect(defaultResult.get(enabledScript.uuid)?.effective).toBe(true);
      expect(defaultResult.has(disabledScript.uuid)).toBe(false);

      // includeDisabled=true 时应包含禁用脚本
      expect(withDisabledResult.has(enabledScript.uuid)).toBe(true);
      expect(withDisabledResult.get(enabledScript.uuid)?.effective).toBe(true);

      expect(withDisabledResult.has(disabledScript.uuid)).toBe(true);
      // 禁用脚本在匹配器中同样是“命中”的，故 effective=true
      expect(withDisabledResult.get(disabledScript.uuid)?.effective).toBe(true);
    });
  });

  describe.concurrent("黑名單測試", async () => {
    it.concurrent("黑名單測試 A", async () => {
      // Arrange
      const blacklistString = "*://www.blacklisted.com/*";
      mockSystemConfig.getBlacklist.mockReturnValue(blacklistString);
      runtime.blacklist = obtainBlackList(blacklistString); //  this.systemConfig.addListener("blacklist", ... ) 裡自動更新 blacklist
      runtime.loadBlacklist();
      expect(runtime.blackMatch?.rulesMap?.size || 0).toBe(1);
      expect(runtime.blackMatch?.rulesMap.get("BK")?.length || 0).toBe(1);
      expect(runtime.blacklistExcludeMatches?.length || 0).toBe(1);
      expect(runtime.blacklistExcludeGlobs?.length || 0).toBe(0);

      // 测试正常URL
      const normalResult = runtime.isUrlBlacklist("https://www.example.com/page");
      // 测试黑名单URL
      const blacklistResult = runtime.isUrlBlacklist("https://www.blacklisted.com/page");

      // Assert
      expect(normalResult).toBe(false);

      expect(blacklistResult).toBe(true);
    });

    it.concurrent("黑名單測試 B", async () => {
      // Arrange
      const blacklistString = "*://www.blacklisted.com/*\nhttps://*.google.com/*";
      mockSystemConfig.getBlacklist.mockReturnValue(blacklistString);
      runtime.blacklist = obtainBlackList(blacklistString); //  this.systemConfig.addListener("blacklist", ... ) 裡自動更新 blacklist
      runtime.loadBlacklist();
      expect(runtime.blackMatch?.rulesMap?.size || 0).toBe(1);
      expect(runtime.blackMatch?.rulesMap.get("BK")?.length || 0).toBe(2);
      expect(runtime.blacklistExcludeMatches?.length || 0).toBe(1);
      expect(runtime.blacklistExcludeGlobs?.length || 0).toBe(1);

      // 测试正常URL
      const normalResult1 = runtime.isUrlBlacklist("https://www.example.com/page");
      // 测试黑名单URL
      const blacklistResult1 = runtime.isUrlBlacklist("https://www.blacklisted.com/page");
      // 测试黑名单URL
      const blacklistResult2 = runtime.isUrlBlacklist("https://www.google.com/page");
      // 测试正常URL
      const normalResult2 = runtime.isUrlBlacklist("https://www.google.cn/page");

      // Assert
      expect(normalResult1).toBe(false);
      expect(blacklistResult1).toBe(true);
      expect(blacklistResult2).toBe(true);
      expect(normalResult2).toBe(false);
    });
  });
});

// scripting 后备只注册引导脚本，不运行任何用户脚本：不能让图标与徽标看起来正常，也不能跳过启用引导和开关轮询
describe("userScripts 不可用时的启用引导", () => {
  let runtime: RuntimeService;
  const action = {
    setIcon: vi.fn(),
    setBadgeText: vi.fn(),
    setBadgeBackgroundColor: vi.fn(),
    setBadgeTextColor: vi.fn(),
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.assign(chrome.action, action);
    const group = { use: vi.fn().mockReturnThis() } as unknown as Group;
    const mq = { group: vi.fn().mockReturnValue(group) } as unknown as IMessageQueue;
    runtime = new RuntimeService(
      {} as SystemConfig,
      group,
      {} as ServiceWorkerMessageSend,
      mq,
      {} as ValueService,
      {} as ScriptService,
      {} as ResourceService,
      {} as ScriptDAO,
      new LocalStorageDAO()
    );
    vi.spyOn(runtime, "showUserscriptActivationGuide").mockResolvedValue(undefined);
    runtime.isLoadScripts = true;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const name of Object.keys(action)) delete (chrome.action as unknown as Record<string, unknown>)[name];
  });

  const icon = () => action.setIcon.mock.calls.at(-1)?.[0].path["32"] as string;

  it("只有 scripting 后备时显示灰色图标与启用引导，开关打开后自动重载扩展", async () => {
    runtime.isUserScriptsAvailable = false;
    runtime.isScriptingFallbackAvailable = true;
    const register = vi.spyOn(chrome.userScripts, "register").mockRejectedValue(new Error("not enabled"));
    const reload = vi.fn();
    Object.assign(chrome.runtime, { reload });

    runtime.applyPageScriptRunner();
    expect(icon()).toContain("logo-gray-32.png");
    expect(runtime.showUserscriptActivationGuide).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(register).toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    // 用户打开 Allow User Scripts：探测注册成功后重载，脚本随之开始运行
    register.mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(reload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reload).toHaveBeenCalledTimes(1);
    delete (chrome.runtime as unknown as { reload?: unknown }).reload;
  });

  it.each([
    ["两次探测之间", 0],
    ["探测进行中", 1],
  ])("权限在%s经 permissions.onAdded 授予时停止探测且不重载扩展", async (_name, duringProbe) => {
    runtime.isUserScriptsAvailable = false;
    const register = vi.spyOn(chrome.userScripts, "register").mockRejectedValue(new Error("not enabled"));
    const reload = vi.fn();
    Object.assign(chrome.runtime, { reload });

    runtime.applyPageScriptRunner();
    await vi.advanceTimersByTimeAsync(500);
    expect(register).toHaveBeenCalledTimes(1);

    // Firefox 授权后由 onAdded 直接注册脚本；重载会关闭用户正在看的安装页
    if (duringProbe) {
      register.mockImplementation(async () => {
        runtime.isUserScriptsAvailable = true;
      });
    } else {
      runtime.isUserScriptsAvailable = true;
    }
    await vi.advanceTimersByTimeAsync(2_000);
    expect(register).toHaveBeenCalledTimes(1 + duringProbe);
    expect(reload).not.toHaveBeenCalled();
    delete (chrome.runtime as unknown as { reload?: unknown }).reload;
  });

  it("userScripts 可用时显示正常图标，清除警告且不轮询", async () => {
    runtime.isUserScriptsAvailable = true;
    runtime.isScriptingFallbackAvailable = false;
    const register = vi.spyOn(chrome.userScripts, "register");

    runtime.applyPageScriptRunner();
    expect(icon()).toContain("logo-32.png");
    expect(icon()).not.toContain("gray");
    expect(runtime.showUserscriptActivationGuide).not.toHaveBeenCalled();
    expect(action.setBadgeText).toHaveBeenCalledWith({ text: "" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(register).not.toHaveBeenCalled();
  });
});

// 正则 @include 收不窄的脚本不预注册，注入代码随 pageLoad 下发（#1803）
describe("正则 @include 收不窄的脚本随 pageLoad 下发", () => {
  const UNBOUNDED_INCLUDE = "/live\\.bilibili\\.com/";
  const pageUrl = "https://live.bilibili.com/123";

  const createContext = (deliverOnPageLoad: boolean) => {
    const script = {
      uuid: randomUUID(),
      name: "deliver-script",
      namespace: "test-namespace",
      type: SCRIPT_TYPE_NORMAL,
      status: SCRIPT_STATUS_ENABLE,
      sort: 0,
      runStatus: "running" as const,
      createtime: Date.now(),
      checktime: Date.now(),
      metadata: { include: [UNBOUNDED_INCLUDE] },
    } as Script;
    const scriptRes: ScriptRunResource = {
      ...script,
      code: "// test",
      flag: "deliver-flag",
      value: {},
      resource: {},
      originalMetadata: { include: [UNBOUNDED_INCLUDE] },
    };
    const mockScriptService = { buildScriptRunResource: vi.fn().mockResolvedValue(scriptRes) };
    const mockScriptDAO = {
      all: vi.fn().mockResolvedValue([script]),
      gets: vi.fn().mockResolvedValue([script]),
      scriptCodeDAO: { get: vi.fn().mockResolvedValue({ uuid: script.uuid, code: "// test" }) },
    } as unknown as ScriptDAO;
    const runtime = new RuntimeService(
      { getBlacklist: vi.fn().mockReturnValue("") } as unknown as SystemConfig,
      { use: vi.fn().mockReturnThis() } as unknown as Group,
      {} as ServiceWorkerMessageSend,
      { group: vi.fn() } as unknown as IMessageQueue,
      { getScriptValue: vi.fn().mockResolvedValue({}) } as unknown as ValueService,
      mockScriptService as unknown as ScriptService,
      { getScriptResourceValue: vi.fn().mockResolvedValue({}) } as unknown as ResourceService,
      mockScriptDAO,
      new LocalStorageDAO()
    );
    runtime.isUserScriptsAvailable = true;
    const compiledResource = {
      flag: scriptRes.flag,
      name: script.name,
      require: [],
      uuid: script.uuid,
      matches: ["*://*/*"],
      includeGlobs: [],
      excludeMatches: [],
      excludeGlobs: [],
      allFrames: true,
      world: "MAIN",
      runAt: "document_idle",
      scriptUrlPatterns: [] as CompiledResource["scriptUrlPatterns"],
      originalUrlPatterns: null,
      deliverOnPageLoad,
    } satisfies CompiledResource;
    return { runtime, script, scriptRes, compiledResource, mockScriptService };
  };

  it("记入 CompiledResource 并注销旧注册，不再注册", async () => {
    const { runtime, script } = createContext(true);
    const saveSpy = vi.spyOn(runtime.compiledResourceDAO, "save").mockResolvedValue(undefined as never);
    const unregisterSpy = vi.spyOn(runtime, "unregistryPageScripts").mockResolvedValue(undefined);
    const loadSpy = vi.spyOn(runtime, "loadPageScript").mockResolvedValue(undefined);

    await runtime.updateResourceOnScriptChange(script);

    expect(saveSpy).toHaveBeenCalledWith(expect.objectContaining({ uuid: script.uuid, deliverOnPageLoad: true }));
    expect(unregisterSpy).toHaveBeenCalledWith([script.uuid]);
    expect(loadSpy).not.toHaveBeenCalled();
  });

  const loadForTab = async (deliverOnPageLoad: boolean, userScriptsAvailable = true) => {
    const { runtime, scriptRes, compiledResource } = createContext(deliverOnPageLoad);
    runtime.isUserScriptsAvailable = userScriptsAvailable;
    const scriptMatchInfo = await runtime.applyScriptMatchInfo(scriptRes);
    compiledResource.scriptUrlPatterns = scriptMatchInfo!.scriptUrlPatterns;
    vi.spyOn(runtime.compiledResourceDAO, "gets").mockResolvedValue([compiledResource]);
    vi.spyOn(runtime, "updateSites").mockResolvedValue(undefined);
    return await runtime.getScriptsForTab({ url: pageUrl, tabId: undefined, frameId: undefined });
  };

  it("未预注册的脚本随 pageLoad 下发挂载 window[flag] 的注入代码", async () => {
    const result = await loadForTab(true);

    const [info] = result!.injectScriptList;
    expect(info.code.startsWith(`window['${info.flag}'] = function(){`)).toBe(true);
    expect(info.code).toContain("// test");
  });

  it("已预注册的脚本 pageLoad 不携带代码", async () => {
    const result = await loadForTab(false);

    expect(result!.injectScriptList[0].code).toBe("");
  });

  it("scripting 兜底模式（userScripts 不可用）不下发代码", async () => {
    const result = await loadForTab(true, false);

    expect(result!.injectScriptList[0].code).toBe("");
  });

  it.each([
    [false, 1],
    [true, 0],
  ])("批量注册时 deliverOnPageLoad=%s 的脚本注册条数为 %i", async (deliverOnPageLoad, count) => {
    const { runtime, compiledResource } = createContext(deliverOnPageLoad);
    vi.spyOn(runtime.compiledResourceDAO, "get").mockResolvedValue({
      ...compiledResource,
      scriptUrlPatterns: extractUrlPatterns([`@include ${UNBOUNDED_INCLUDE}`]),
    });
    vi.spyOn(runtime, "restoreJSCodeFromCompiledResource").mockResolvedValue("window['flag'] = function(){}");

    const list = await runtime.getParticularScriptList({ excludeMatches: [], excludeGlobs: [] });

    expect(list).toHaveLength(count);
  });
});

describe("设置面板覆写运行时机", () => {
  beforeEach(async () => {
    await chrome.storage.local.clear();
  });

  const createContext = (metadata: Script["metadata"], selfMetadata: Script["selfMetadata"]) => {
    const script: Script = {
      uuid: randomUUID(),
      name: "run-at-override",
      namespace: "test-namespace",
      type: SCRIPT_TYPE_NORMAL,
      status: SCRIPT_STATUS_ENABLE,
      sort: 0,
      runStatus: "running",
      createtime: Date.now(),
      checktime: Date.now(),
      metadata: { match: ["https://example.com/*"], ...metadata },
      selfMetadata,
    };
    const scriptService = {
      buildScriptRunResource: vi.fn(async (s: Script) => ({ ...buildScriptRunResourceBasic(s), code: "// body" })),
      scriptCodeDAO: { get: vi.fn().mockResolvedValue({ uuid: script.uuid, code: "// body" }) },
    };
    const runtime = new RuntimeService(
      { getBlacklist: vi.fn().mockReturnValue("") } as unknown as SystemConfig,
      { use: vi.fn().mockReturnThis() } as unknown as Group,
      {} as ServiceWorkerMessageSend,
      { group: vi.fn() } as unknown as IMessageQueue,
      {} as ValueService,
      scriptService as unknown as ScriptService,
      { getScriptResourceValue: vi.fn().mockResolvedValue({}) } as unknown as ResourceService,
      { all: vi.fn().mockResolvedValue([script]) } as unknown as ScriptDAO,
      new LocalStorageDAO()
    );
    return { runtime, script };
  };

  it.each([
    ["改为 early-start", {}, { "early-start": [""], "run-at": ["document-start"] }],
    ["context-menu 改为 document-end", { "run-at": ["context-menu"] }, { "run-at": ["document-end"] }],
  ])("%s 后，重新注册的代码应与保存设置时一致", async (_name, metadata, selfMetadata) => {
    const { runtime, script } = createContext(metadata, selfMetadata);
    const saved = await runtime.buildAndSaveCompiledResourceFromScript(script, true);

    const [registered] = await runtime.getParticularScriptList({ excludeMatches: [], excludeGlobs: [] });

    expect(registered.js).toEqual([{ code: saved!.jsCode }]);
  });

  it("覆写为 early-start 的脚本在值更新后应重新编译注册", async () => {
    const { runtime, script } = createContext({}, { "early-start": [""], "run-at": ["document-start"] });
    const update = vi.spyOn(runtime, "updateResourceOnScriptChange").mockResolvedValue(undefined);

    await runtime.pushValueUpdate(script, { storageName: script.uuid, valueUpdated: true } as ValueUpdateDataEncoded);

    expect(update).toHaveBeenCalledWith(script);
  });
});
