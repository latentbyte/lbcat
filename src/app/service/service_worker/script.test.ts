import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EventEmitter from "eventemitter3";
import { randomUUID } from "crypto";
import {
  ScriptDAO,
  SCRIPT_STATUS_DISABLE,
  SCRIPT_STATUS_ENABLE,
  SCRIPT_TYPE_BACKGROUND,
  SCRIPT_TYPE_NORMAL,
  type Script,
} from "@App/app/repo/scripts";
import { LocalStorageDAO } from "@App/app/repo/localStorage";
import { SystemConfig } from "@App/pkg/config/config";
import { MessageQueue } from "@Packages/message/message_queue";
import { MockMessage } from "@Packages/message/mock_message";
import { Server } from "@Packages/message/server";
import chromeMock from "@Packages/chrome-extension-mock";
import { saveDomainRules } from "@App/pkg/browser-control/domain-policy";
import { ScriptService } from "./script";
import { BatchUpdateListActionCode } from "./types";
import { getCombinedMeta } from "./utils";
import { RuntimeService } from "./runtime";
import { ResourceService } from "./resource";
import { ValueService } from "./value";
import PermissionVerify from "./permission_verify";
import GMApi from "./gm_api/gm_api";

vi.mock("@App/pkg/utils/scriptInstall", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // 确认页的临时代码靠 OPFS 保存，测试环境没有
  createTempCodeEntry: vi.fn(async () => [true, { uuid: "temp" }] as never),
}));

let messageListenerCount = 0;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flushMicrotasks() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function createServices(startup = Promise.resolve()) {
  const message = new MockMessage(new EventEmitter());
  const server = new Server("serviceWorker", message);
  const mq = new MessageQueue();
  const config = new SystemConfig(mq);
  const dao = new ScriptDAO();
  const value = new ValueService(server.group("value"), mq);
  const resource = new ResourceService(server.group("resource"), mq);
  const service = new ScriptService(config, server.group("script"), mq, value, resource, dao, (script) =>
    runtime.prepareInstalledScript(script)
  );
  const runtime: RuntimeService = new RuntimeService(
    config,
    server.group("runtime"),
    message,
    mq,
    value,
    service,
    resource,
    dao,
    new LocalStorageDAO()
  );
  vi.spyOn(PermissionVerify.prototype, "init").mockImplementation(() => {});
  vi.spyOn(GMApi.prototype, "start").mockImplementation(() => {});
  vi.spyOn(runtime, "waitInit").mockResolvedValue(undefined);
  vi.spyOn(runtime, "registerUserscripts").mockReturnValue(startup);
  vi.spyOn(runtime, "initUserAgentData").mockResolvedValue(undefined);
  vi.spyOn(runtime, "updateIcon").mockImplementation(() => {});
  vi.spyOn(runtime, "clearNoDeveloperModeWarning").mockImplementation(() => {});
  Object.defineProperties(chrome.permissions, {
    onAdded: { value: { addListener: vi.fn() }, configurable: true },
    onRemoved: { value: { addListener: vi.fn() }, configurable: true },
  });
  runtime.init();
  const publish = vi.spyOn(mq, "publish");
  const script: Script = {
    uuid: randomUUID(),
    name: "install-readiness",
    namespace: "tests",
    type: SCRIPT_TYPE_NORMAL,
    status: SCRIPT_STATUS_ENABLE,
    sort: 0,
    runStatus: "running",
    createtime: Date.now(),
    checktime: Date.now(),
    metadata: { match: ["https://example.com/*"], grant: ["none"] },
  };
  return { service, runtime, publish, script, dao, config };
}

describe("脚本安装就绪", () => {
  beforeEach(async () => {
    messageListenerCount = chromeMock.runtime.messageListener.length;
    await chrome.storage.local.clear();
    await chrome.userScripts.unregister();
  });

  afterEach(() => {
    chromeMock.runtime.messageListener.splice(messageListenerCount);
    vi.restoreAllMocks();
  });

  it.each([false, true])("%s 更新状态下安装和广播应等待注册完成且只注册一次", async (update) => {
    const { service, runtime, publish, script, dao } = createServices();
    await runtime.initReady;
    runtime.isUserScriptsAvailable = true;
    if (update) {
      await dao.save(script);
      await chrome.userScripts.register([
        { id: script.uuid, js: [{ code: "old" }], matches: ["https://example.com/*"] },
      ]);
      await service.scriptCodeDAO.save({ uuid: script.uuid, code: "old" });
    }
    const gate = deferred<void>();
    const started = deferred<void>();
    const operation = vi.spyOn(chrome.userScripts, update ? "update" : "register").mockImplementation(async () => {
      started.resolve();
      await gate.promise;
    });
    let completed = false;
    const installation = service.installScript({ script, code: "console.log('ready')" }).then(() => {
      completed = true;
    });
    await started.promise;
    await flushMicrotasks();
    try {
      expect(completed).toBe(false);
      expect(publish).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      await installation;
    }
    await flushMicrotasks();
    expect(completed).toBe(true);
    expect(publish).toHaveBeenCalledWith(
      "installScript",
      expect.objectContaining({ script: expect.objectContaining({ uuid: script.uuid }) })
    );
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("%s 更新状态下注册失败应拒绝安装且不广播成功", async (update) => {
    const { service, runtime, publish, script, dao } = createServices();
    await runtime.initReady;
    runtime.isUserScriptsAvailable = true;
    if (update) {
      await dao.save(script);
      await chrome.userScripts.register([
        { id: script.uuid, js: [{ code: "old" }], matches: ["https://example.com/*"] },
      ]);
    }
    const error = new Error("registration failed");
    vi.spyOn(chrome.userScripts, update ? "update" : "register").mockRejectedValue(error);
    await expect(service.installScript({ script, code: "console.log('ready')" })).rejects.toBe(error);
    expect(publish).not.toHaveBeenCalled();
  });

  it.each([SCRIPT_STATUS_ENABLE, SCRIPT_STATUS_DISABLE])("%s 状态下回退注入应等待编译资源保存完成", async (status) => {
    const { service, runtime, publish, script } = createServices();
    await runtime.initReady;
    runtime.isUserScriptsAvailable = false;
    runtime.isScriptingFallbackAvailable = true;
    script.status = status;
    const gate = deferred<void>();
    const started = deferred<void>();
    const save = runtime.compiledResourceDAO.save.bind(runtime.compiledResourceDAO);
    vi.spyOn(runtime.compiledResourceDAO, "save").mockImplementation(async (resource) => {
      started.resolve();
      await gate.promise;
      return save(resource);
    });
    const register = vi.spyOn(chrome.userScripts, "register");
    let completed = false;
    const installation = service.installScript({ script, code: "console.log('ready')" }).then(() => {
      completed = true;
    });
    await started.promise;
    await flushMicrotasks();
    try {
      expect(completed).toBe(false);
      expect(publish).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      await installation;
    }
    expect(await runtime.compiledResourceDAO.get(script.uuid)).toBeDefined();
    expect(runtime.getPageScriptMatchingResultByUrl("https://example.com/").has(script.uuid)).toBe(
      status === SCRIPT_STATUS_ENABLE
    );
    expect(register).not.toHaveBeenCalled();
  });

  it("运行时初始化完成前不应发布安装成功", async () => {
    const startup = deferred<void>();
    const { service, runtime, publish, script } = createServices(startup.promise);
    let completed = false;
    const installation = service.installScript({ script, code: "console.log('ready')" }).then(() => {
      completed = true;
    });
    await vi.waitFor(() => expect(runtime.registerUserscripts).toHaveBeenCalled());
    await flushMicrotasks();
    try {
      expect(completed).toBe(false);
      expect(publish).not.toHaveBeenCalled();
    } finally {
      startup.resolve();
      await installation;
    }
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("匹配规则含浏览器不支持的 scheme 时仍应安装，并注册其余规则", async () => {
    const { service, runtime, script } = createServices();
    await runtime.initReady;
    runtime.isUserScriptsAvailable = true;
    // 与 Chromium 一致：任一 pattern 的 scheme 不受支持，整个 register 抛错
    const register = vi.spyOn(chrome.userScripts, "register").mockImplementation(async (scripts) => {
      for (const pattern of scripts.flatMap((s) => [...(s.matches || []), ...(s.excludeMatches || [])])) {
        if (!/^(\*|https?|file|ftp):/.test(pattern)) throw new Error(`Invalid scheme: ${pattern}`);
      }
    });
    script.metadata = {
      match: ["https://example.com/*", "chrome://extensions/*"],
      exclude: ["edge://settings/*"],
      grant: ["none"],
    };
    await service.installScript({ script, code: "console.log('ready')" });
    expect(register).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[0][0][0]).toMatchObject({ matches: ["https://example.com/*"], excludeMatches: [] });
  });

  it.each([
    { name: "删光 @match", metadata: { grant: ["none"] } },
    { name: "只剩浏览器不支持的 @match", metadata: { match: ["chrome://extensions/*"], grant: ["none"] } },
  ])("编辑脚本$name后应撤掉原来的注册与编译结果", async ({ metadata }) => {
    const { service, runtime, script } = createServices();
    await runtime.initReady;
    runtime.isUserScriptsAvailable = true;
    const url = "https://example.com/page";
    await service.installScript({ script, code: "console.log('v1')" });
    expect(await chrome.userScripts.getScripts({ ids: [script.uuid] })).toHaveLength(1);
    expect(runtime.getPageScriptMatchingResultByUrl(url, true, true).has(script.uuid)).toBe(true);

    await service.installScript({ script: { ...script, metadata }, code: "console.log('v2')" });
    expect(await chrome.userScripts.getScripts({ ids: [script.uuid] })).toHaveLength(0);
    expect(runtime.getPageScriptMatchingResultByUrl(url, true, true).has(script.uuid)).toBe(false);
    expect(await runtime.compiledResourceDAO.get(script.uuid)).toBeUndefined();
  });

  it("恢复备份时应以备份的自定义元数据取代已安装脚本的，普通更新则保留", async () => {
    const { service, script } = createServices();
    const selfMetadata = async () => (await new ScriptDAO().get(script.uuid))?.selfMetadata;
    await service.installScript({ script: { ...script, selfMetadata: { tag: ["local"] } }, code: "1" });
    await service.installScript({ script: { ...script, selfMetadata: {} }, code: "2" });
    expect(await selfMetadata()).toEqual({ tag: ["local"] });
    await service.installScript({ script: { ...script }, code: "3", selfMetadata: { exclude: ["https://b.test/*"] } });
    expect(await selfMetadata()).toEqual({ exclude: ["https://b.test/*"] });
  });

  it("后台脚本安装无需注册页面脚本", async () => {
    const { service, runtime, publish, script } = createServices();
    await runtime.initReady;
    script.type = SCRIPT_TYPE_BACKGROUND;
    const compile = vi.spyOn(runtime, "buildAndSaveCompiledResourceFromScript");
    const register = vi.spyOn(chrome.userScripts, "register");
    await service.installScript({ script, code: "console.log('background')" });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(compile).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it("清空脚本自带的排除与标签后不应复活，重置后应恢复", async () => {
    const { service, dao, script } = createServices();
    const exclude = "https://example.com/admin/*";
    script.metadata = { ...script.metadata, exclude: [exclude], tag: ["own"] };
    await dao.save(script);
    await service.scriptCodeDAO.save({ uuid: script.uuid, code: "console.log('own')" });
    const effective = async () => {
      const saved = (await dao.get(script.uuid))!;
      const { exclude, tag } = getCombinedMeta(saved.metadata, saved.selfMetadata || {});
      return { exclude, tag };
    };

    await service.excludeUrl({ uuid: script.uuid, excludePattern: exclude, remove: true });
    await service.updateMetadata({ uuid: script.uuid, key: "tag", value: [] });
    expect(await effective()).toEqual({ exclude: [], tag: [] });

    await service.resetExclude({ uuid: script.uuid, exclude: undefined });
    expect((await effective()).exclude).toEqual([exclude]);
    await service.resetExclude({ uuid: script.uuid, exclude: [] });
    expect((await effective()).exclude).toEqual([]);
    await service.updateMetadata({ uuid: script.uuid, key: "tag", value: undefined });
    expect((await effective()).tag).toEqual(["own"]);
  });

  it.each([
    {
      name: "excludeUrl",
      change: (service: ScriptService, uuid: string) =>
        service.excludeUrl({ uuid, excludePattern: "https://example.com/blocked", remove: false }),
    },
    {
      name: "resetExclude",
      change: (service: ScriptService, uuid: string) =>
        service.resetExclude({ uuid, exclude: ["https://example.com/blocked"] }),
    },
    {
      name: "resetMatch",
      change: (service: ScriptService, uuid: string) => service.resetMatch({ uuid, match: ["https://example.net/*"] }),
    },
    {
      name: "updateMetadata",
      change: (service: ScriptService, uuid: string) =>
        service.updateMetadata({ uuid, key: "match", value: ["https://example.net/*"] }),
    },
  ])("$name 应在重新注册完成后才广播元数据更新", async ({ change }) => {
    const { service, runtime, publish, script } = createServices();
    await runtime.initReady;
    runtime.isUserScriptsAvailable = true;
    await service.installScript({ script, code: "console.log('ready')" });
    publish.mockClear();
    const gate = deferred<void>();
    const started = deferred<void>();
    const update = vi.spyOn(chrome.userScripts, "update").mockImplementation(async () => {
      started.resolve();
      await gate.promise;
    });
    let completed = false;
    const changed = change(service, script.uuid).then(() => {
      completed = true;
    });
    await started.promise;
    await flushMicrotasks();
    try {
      expect(completed).toBe(false);
      expect(publish).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      await changed;
    }
    expect(publish).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe("静默更新的域名规则检查", () => {
  const userscript = (match: string, name = "silent-update") =>
    `// ==UserScript==\n// @name ${name}\n// @namespace tests\n// @version 2.0.0\n// @match ${match}\n// @grant none\n// ==/UserScript==\nconsole.log(1);`;

  async function setup(subscribeUrl?: string) {
    const { service, script, dao, config } = createServices();
    await dao.save({ ...script, name: "silent-update", subscribeUrl });
    await service.scriptCodeDAO.save({ uuid: script.uuid, code: userscript("https://example.com/*") });
    config.setSilenceUpdateScript(true);
    const install = vi.spyOn(service, "installScript").mockResolvedValue({ update: true } as never);
    const update = (code: string) => {
      vi.spyOn(globalThis, "fetch").mockImplementation(
        async () => new Response(code, { headers: { "content-type": "text/javascript" } })
      );
      return service.openUpdateOrInstallPage(script.uuid, "https://scripts.test/a.user.js", { source: "system" }, true);
    };
    return { install, update };
  }

  beforeEach(async () => {
    messageListenerCount = chromeMock.runtime.messageListener.length;
    await chrome.storage.local.clear();
    await saveDomainRules({ mode: "blocklist", rules: ["blocked.test"] });
  });

  afterEach(() => {
    chromeMock.runtime.messageListener.splice(messageListenerCount);
    vi.restoreAllMocks();
  });

  it("新 @match 落在被拦截主机时应打开确认页而不是静默安装", async () => {
    const { install, update } = await setup();
    expect(await update(userscript("https://blocked.test/*"))).toBe(1);
    expect(install).not.toHaveBeenCalled();
  });

  it("新 @match 仍在允许的主机上时应静默安装", async () => {
    const { install, update } = await setup();
    expect(await update(userscript("https://other.test/*"))).toBe(2);
    expect(install).toHaveBeenCalledTimes(1);
  });

  it("订阅脚本的新 @match 落在被拦截主机时也应打开确认页", async () => {
    const { install, update } = await setup("https://sub.test/s.user.js");
    expect(await update(userscript("https://blocked.test/*"))).toBe(1);
    expect(install).not.toHaveBeenCalled();
  });

  it("订阅脚本留在允许的主机上时仍静默更新", async () => {
    const { install, update } = await setup("https://sub.test/s.user.js");
    expect(await update(userscript("https://other.test/*"))).toBe(2);
    expect(install).toHaveBeenCalledTimes(1);
  });
});

describe("检查更新", () => {
  const code = (version: string, name = "update-check") =>
    `// ==UserScript==\n// @name ${name}\n// @namespace tests\n// @version ${version}\n// @match https://example.com/*\n// ==/UserScript==`;

  // 未列出的地址一律 404
  const serve = (files: Record<string, string>) =>
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const body = files[String(input)];
      return new Response(body ?? "Not Found", {
        status: body === undefined ? 404 : 200,
        headers: { "content-type": "text/plain" },
      });
    });

  async function setup(urls: { checkUpdateUrl: string; downloadUrl: string }) {
    const { service, script, dao } = createServices();
    await dao.save({ ...script, ...urls, metadata: { ...script.metadata, version: ["1.0"] } });
    const openPage = vi.spyOn(service, "openUpdatePage").mockResolvedValue(undefined as never);
    return { check: () => service.requestCheckUpdate(script.uuid), openPage };
  }

  const derived = {
    checkUpdateUrl: "https://raw.test/a.meta.js",
    downloadUrl: "https://raw.test/a.user.js",
  };

  beforeEach(async () => {
    messageListenerCount = chromeMock.runtime.messageListener.length;
    await chrome.storage.local.clear();
  });

  afterEach(() => {
    chromeMock.runtime.messageListener.splice(messageListenerCount);
    vi.restoreAllMocks();
  });

  it("推算的 meta.js 不存在时应改查安装地址并发现新版本", async () => {
    const { check, openPage } = await setup(derived);
    serve({ [derived.downloadUrl]: code("2.0") });
    expect(await check()).toBe(true);
    expect(openPage).toHaveBeenCalledTimes(1);
  });

  it("安装地址的版本未变时应报告没有更新", async () => {
    const { check } = await setup(derived);
    serve({ [derived.downloadUrl]: code("1.0") });
    expect(await check()).toBe(false);
  });

  it("检查地址无法访问时应报错，而不是当作已是最新", async () => {
    const { check } = await setup(derived);
    serve({});
    await expect(check()).rejects.toThrow("fetch script info failed");
  });

  it("作者声明的检查地址失败时不应改查其他地址", async () => {
    const { check } = await setup({ ...derived, checkUpdateUrl: "https://author.test/version.js" });
    const fetch = serve({ [derived.downloadUrl]: code("2.0") });
    fetch.mockClear();
    await expect(check()).rejects.toThrow("fetch script info failed");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["https://author.test/version.js"]);
  });

  it("旧版 bctl 写入的来源标记不是更新地址，应报告没有更新", async () => {
    const { check } = await setup({ checkUpdateUrl: "browser-control", downloadUrl: "browser-control" });
    const fetch = serve({});
    fetch.mockClear();
    expect(await check()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("再次安装时不应回填旧版 bctl 写入的来源标记", async () => {
    const { service, script, dao } = createServices();
    const marker = "browser-control";
    await dao.save({ ...script, origin: marker, downloadUrl: marker, checkUpdateUrl: marker });
    await service.installScript({
      script: { ...script, origin: "", downloadUrl: "", checkUpdateUrl: "" },
      code: code("1.1"),
    });
    expect(await dao.get(script.uuid)).toMatchObject({ origin: "", downloadUrl: "", checkUpdateUrl: "" });
  });

  it("发现新版本但下载失败时应报错，而不是什么都不打开", async () => {
    const { service, script, dao } = createServices();
    await dao.save({ ...script, ...derived, metadata: { ...script.metadata, version: ["1.0"] } });
    serve({ [derived.checkUpdateUrl]: code("2.0") });
    await expect(service.requestCheckUpdate(script.uuid)).rejects.toThrow("fetch script info failed");
    await expect(service.openUpdatePageByUUID(script.uuid)).rejects.toThrow("fetch script info failed");
  });

  it("新版本下载失败后点更新应报告失败，不安装任何内容", { timeout: 10_000 }, async () => {
    const { service, script, dao, config } = createServices();
    config.setCheckScriptUpdateCycle(3600);
    await dao.save({ ...script, ...derived, metadata: { ...script.metadata, version: ["1.0"] } });
    await service.scriptCodeDAO.save({ uuid: script.uuid, code: code("1.0") });
    serve({ [derived.checkUpdateUrl]: code("2.0") });
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if ((ms ?? 0) < 10_000) queueMicrotask(fn);
      return 0;
    }) as never);
    const install = vi.spyOn(service, "installByCode");
    await service.checkScriptUpdate({ checkType: "user" });
    const res = await service.batchUpdateListAction({
      actionCode: BatchUpdateListActionCode.UPDATE,
      actionPayload: [{ uuid: script.uuid }],
    });
    expect(res).toEqual([{ uuid: script.uuid, success: false }]);
    expect(install).not.toHaveBeenCalled();
  });

  it("检查失败的脚本应按名称列出，而不是算作已是最新", { timeout: 10_000 }, async () => {
    const { service, script, dao, config } = createServices();
    config.setCheckScriptUpdateCycle(3600);
    for (const [sort, uuid] of ["broken", "current"].entries()) {
      await dao.save({
        ...script,
        uuid,
        name: uuid,
        sort,
        checkUpdateUrl: `https://${uuid}.test/a.meta.js`,
        downloadUrl: `https://${uuid}.test/a.user.js`,
        metadata: { ...script.metadata, version: ["1.0"] },
      });
    }
    serve({ "https://current.test/a.meta.js": code("1.0") });
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if ((ms ?? 0) < 10_000) queueMicrotask(fn);
      return 0;
    }) as never);
    await service.checkScriptUpdate({ checkType: "user" });
    const { chunk } = await service.getBatchUpdateRecordLite(0);
    expect(JSON.parse(chunk)).toMatchObject({ list: [], failed: ["broken"] });
  });

  it("批量检查时单个脚本失败不影响其他脚本的结果", async () => {
    const { service, script, dao } = createServices();
    const save = (uuid: string, host: string) =>
      dao.save({
        ...script,
        uuid,
        checkUpdateUrl: `https://${host}/a.meta.js`,
        downloadUrl: `https://${host}/a.user.js`,
        metadata: { ...script.metadata, version: ["1.0"] },
      });
    await save("broken", "broken.test");
    await save("good", "good.test");
    serve({ "https://good.test/a.meta.js": code("2.0") });
    const results = await service.checkUpdatesAvailable(["broken", "good"], { MIN_DELAY: 0, MAX_DELAY: 0 });
    expect(results).toEqual([false, expect.objectContaining({ updateAvailable: true })]);
  });

  it("自动静默更新时单个脚本下载失败不应中断其他脚本的更新", { timeout: 10_000 }, async () => {
    const { service, script, dao, config } = createServices();
    config.setSilenceUpdateScript(true);
    config.setCheckScriptUpdateCycle(3600);
    const files: Record<string, string> = {};
    for (const [sort, uuid] of ["broken", "good"].entries()) {
      await dao.save({
        ...script,
        uuid,
        name: uuid,
        sort,
        checkUpdateUrl: `https://${uuid}.test/a.meta.js`,
        downloadUrl: `https://${uuid}.test/a.user.js`,
        metadata: { ...script.metadata, version: ["1.0"] },
      });
      await service.scriptCodeDAO.save({ uuid, code: code("1.0", uuid) });
      files[`https://${uuid}.test/a.meta.js`] = code("2.0", uuid);
    }
    files["https://good.test/a.user.js"] = code("2.0", "good");
    serve(files);
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if ((ms ?? 0) < 10_000) queueMicrotask(fn);
      return 0;
    }) as never);
    const install = vi.spyOn(service, "installScript").mockResolvedValue({ update: true } as never);
    const res = await service.checkScriptUpdate({ checkType: "system" });
    expect(install.mock.calls.map(([param]) => param.script.name)).toEqual(["good"]);
    expect(res).toMatchObject({ ok: true });
  });

  describe("批量更新的域名规则检查", { timeout: 10_000 }, () => {
    const newCode = (uuid: string, host: string) =>
      `// ==UserScript==\n// @name ${uuid}\n// @namespace tests\n// @version 2.0\n// @match https://${host}/*\n// ==/UserScript==`;
    const hosts = { blocked: "blocked.test", allowed: "other.test" };

    async function setupBatch(silent: boolean) {
      const { service, script, dao, config } = createServices();
      config.setSilenceUpdateScript(silent);
      config.setCheckScriptUpdateCycle(3600);
      await saveDomainRules({ mode: "blocklist", rules: ["blocked.test"] });
      const files: Record<string, string> = {};
      for (const [sort, [uuid, host]] of Object.entries(hosts).entries()) {
        const url = `https://${uuid}.scripts.test/a.user.js`;
        await dao.save({
          ...script,
          uuid,
          name: uuid,
          sort,
          checkUpdateUrl: url,
          downloadUrl: url,
          metadata: { ...script.metadata, version: ["1.0"] },
        });
        await service.scriptCodeDAO.save({ uuid, code: code("1.0", uuid) });
        files[url] = newCode(uuid, host);
      }
      serve(files);
      vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
        if ((ms ?? 0) < 10_000) queueMicrotask(fn);
        return 0;
      }) as never);
      const install = vi.spyOn(service, "installScript").mockResolvedValue({ update: true } as never);
      const listed = async () => {
        const { chunk } = await service.getBatchUpdateRecordLite(0);
        return JSON.parse(chunk).list.map((entry: { uuid: string; hitsDomainRules: boolean }) => [
          entry.uuid,
          entry.hitsDomainRules,
        ]);
      };
      return { service, install, listed, installed: () => install.mock.calls.map(([param]) => param.script.name) };
    }

    it("自动静默更新应跳过新版本越过规则的脚本，并留在更新列表中", async () => {
      const { service, installed, listed } = await setupBatch(true);
      await service.checkScriptUpdate({ checkType: "system" });
      expect(installed()).toEqual(["allowed"]);
      expect(await listed()).toEqual([["blocked", true]]);
    });

    it("静默更新下载或安装失败时，脚本应留在更新列表中而不是从报告里消失", async () => {
      const { service, install, listed } = await setupBatch(true);
      install.mockRejectedValue(new Error("install failed"));
      await service.checkScriptUpdate({ checkType: "system" });
      expect((await listed()).map(([uuid]: unknown[]) => uuid).sort()).toEqual(["allowed", "blocked"]);
    });

    it("后台重启丢失检查结果后点更新应报告失败，而不是没有反应", async () => {
      const { service, installed } = await setupBatch(false);
      const res = await service.batchUpdateListAction({
        actionCode: BatchUpdateListActionCode.UPDATE,
        actionPayload: [{ uuid: "allowed" }],
      });
      expect(res).toEqual([{ uuid: "allowed", success: false }]);
      expect(installed()).toEqual([]);
    });

    it("全部更新应跳过越过规则的脚本并报告原因", async () => {
      const { service, installed, listed } = await setupBatch(false);
      await service.checkScriptUpdate({ checkType: "user" });
      expect(await listed()).toEqual([
        ["blocked", true],
        ["allowed", false],
      ]);
      const res = await service.batchUpdateListAction({
        actionCode: BatchUpdateListActionCode.UPDATE,
        actionPayload: [{ uuid: "blocked" }, { uuid: "allowed" }],
      });
      expect(res).toEqual([
        { uuid: "blocked", success: false, hitsDomainRules: true },
        { uuid: "allowed", success: true },
      ]);
      expect(installed()).toEqual(["allowed"]);
      expect(await listed()).toEqual([["blocked", true]]);
    });

    it("检查更新后才加入的规则也应生效", async () => {
      const { service, installed } = await setupBatch(false);
      await service.checkScriptUpdate({ checkType: "user" });
      await saveDomainRules({ mode: "blocklist", rules: ["other.test"] });
      await service.batchUpdateListAction({
        actionCode: BatchUpdateListActionCode.UPDATE,
        actionPayload: [{ uuid: "blocked" }, { uuid: "allowed" }],
      });
      expect(installed()).toEqual(["blocked"]);
    });
  });
});

describe("脚本链接导入错误", () => {
  let messageListenerCount = 0;

  beforeEach(async () => {
    messageListenerCount = chromeMock.runtime.messageListener.length;
    await chrome.storage.local.clear();
  });

  afterEach(() => {
    chromeMock.runtime.messageListener.splice(messageListenerCount);
    vi.restoreAllMocks();
  });

  it("下载返回 404 时提示 HTTP 状态而不是内部函数名", async () => {
    const { service } = createServices();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("Not Found", { status: 404, headers: { "content-type": "text/plain" } })
    );
    const res = await service.openInstallPageByUrl("https://example.com/missing.user.js", { source: "user" });
    expect(res.success).toBe(false);
    expect(res.msg).toContain("HTTP 404");
    expect(res.msg).not.toContain("getInstallPageUrl");
  });

  it("链接返回 HTML 页面时提示原因而不是内部函数名", async () => {
    const { service } = createServices();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html><body>login</body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      })
    );
    const res = await service.openInstallPageByUrl("https://example.com/login", { source: "user" });
    expect(res).toEqual({ success: false, msg: "url is html" });
  });
});

describe("脚本安装链接规则", () => {
  let messageListenerCount = 0;

  beforeEach(async () => {
    messageListenerCount = chromeMock.runtime.messageListener.length;
    await chrome.storage.local.clear();
  });

  afterEach(() => {
    chromeMock.runtime.messageListener.splice(messageListenerCount);
    vi.restoreAllMocks();
  });

  it("单个链接规则被浏览器拒绝时其他规则仍应生效", async () => {
    (chrome.action as any).setIcon = vi.fn();
    (chrome.declarativeNetRequest as any).updateDynamicRules = vi.fn((_options: any, callback?: () => void) =>
      callback?.()
    );
    const { service } = createServices();
    const original = chrome.declarativeNetRequest.updateSessionRules.bind(chrome.declarativeNetRequest);
    const existing = await chrome.declarativeNetRequest.getSessionRules();
    await original({ removeRuleIds: existing.map((rule) => rule.id), addRules: [] });
    (chrome as any).webNavigation = { onBeforeNavigate: { addListener: vi.fn(), removeListener: vi.fn() } };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let expectedIds: number[] = [];
    let badId = 0;
    vi.spyOn(chrome.declarativeNetRequest, "updateSessionRules").mockImplementation(((
      options: any,
      callback?: () => void
    ) => {
      if (badId === 0 && options.addRules?.length > 1) {
        expectedIds = options.addRules.map((rule: any) => rule.id);
        badId = expectedIds[1];
      }
      if (badId && options.addRules?.some((rule: any) => rule.id === badId)) {
        (chrome.runtime as any).lastError = { message: `Rule ${badId}: regex too large` };
        try {
          callback?.();
        } finally {
          delete (chrome.runtime as any).lastError;
        }
        return undefined;
      }
      return (original as any)(options, callback);
    }) as never);
    try {
      service.listenerScriptInstall();
      await vi.waitFor(async () => {
        const rules = await chrome.declarativeNetRequest.getSessionRules();
        expect(rules.length).toBe(expectedIds.length - 1);
      });
      const rules = await chrome.declarativeNetRequest.getSessionRules();
      expect(rules.map((rule) => rule.id)).toEqual(expectedIds.filter((id) => id !== badId));
      expect(error.mock.calls.some(([msg]) => String(msg).includes("updateSessionRules"))).toBe(true);
    } finally {
      delete (chrome as any).webNavigation;
      delete (chrome.declarativeNetRequest as any).updateDynamicRules;
      delete (chrome.action as any).setIcon;
      vi.restoreAllMocks();
      const rules = await chrome.declarativeNetRequest.getSessionRules();
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: rules.map((rule) => rule.id),
        addRules: [],
      });
    }
  });
});
