import { initTestEnv } from "@Tests/utils";
import { ResourceService } from "./resource";
import { vi, describe, it, expect, beforeEach } from "vitest";
import type { Group } from "@Packages/message/server";
import type { IMessageQueue } from "@Packages/message/message_queue";
import { parseUrlSRI } from "./utils";
import type { Script } from "@App/app/repo/scripts";
import { SCRIPT_RUN_STATUS_COMPLETE, SCRIPT_STATUS_ENABLE, SCRIPT_TYPE_NORMAL } from "@App/app/repo/scripts";
import type { Resource } from "@App/app/repo/resource";
import type { ResourceBackup } from "@App/pkg/backup/struct";

initTestEnv();

// mock fetch
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

// 创建文本 blob 和二进制 blob 的辅助函数
function textBlob(content: string, contentType = "text/plain") {
  return new Blob([content], { type: contentType });
}

function binaryBlob(bytes: number[]) {
  return new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" });
}

function mockResponse(blob: Blob, status = 200, contentType?: string) {
  return {
    status,
    blob: () => Promise.resolve(blob),
    headers: new Headers(contentType ? { "content-type": contentType } : {}),
  } as unknown as Response;
}

function normalScript(uuid: string, metadata: Script["metadata"]): Script {
  return {
    uuid,
    name: uuid,
    namespace: "test",
    metadata,
    type: SCRIPT_TYPE_NORMAL,
    status: SCRIPT_STATUS_ENABLE,
    sort: 0,
    runStatus: SCRIPT_RUN_STATUS_COMPLETE,
    createtime: Date.now(),
    checktime: 0,
  } as Script;
}

function resourceModel(url: string, content: string, updatetime = Date.now()): Resource {
  return {
    url,
    content,
    contentType: "text/plain",
    hash: {
      md5: "mock-md5",
      sha1: "",
      sha256: "",
      sha384: "",
      sha512: "",
    },
    base64: btoa(content),
    link: { "old-script": true },
    type: "resource",
    createtime: updatetime,
    updatetime,
  };
}

describe("ResourceService - createResourceByUrlFetch", () => {
  let service: ResourceService;

  beforeEach(() => {
    vi.clearAllMocks();
    const mockGroup = {} as Group;
    const mockMQ = {} as IMessageQueue;
    service = new ResourceService(mockGroup, mockMQ);
    // calculateHash 不影响核心逻辑，直接 mock
    vi.spyOn(service, "calculateHash").mockResolvedValue({
      md5: "mock-md5",
      sha1: "",
      sha256: "",
      sha384: "",
      sha512: "",
    });
  });

  it("加载文本资源(require)时应设置 content", async () => {
    const jsCode = "console.log('hello');";
    mockFetch.mockResolvedValue(mockResponse(textBlob(jsCode), 200, "application/javascript; charset=utf-8"));

    const res = await service.createResourceByUrlFetch(parseUrlSRI("https://example.com/lib.js"), "require");

    expect(res.url).toBe("https://example.com/lib.js");
    expect(res.content).toBeTruthy();
    expect(res.contentType).toBe("application/javascript");
    expect(res.base64).toBeTruthy();
    expect(res.type).toBe("require");
    expect(res.updatetime).toEqual(expect.any(Number));
  });

  it("加载文本资源(resource)时应通过 blob.text() 设置 content", async () => {
    const text = "plain text content";
    mockFetch.mockResolvedValue(mockResponse(textBlob(text), 200, "text/plain"));

    const res = await service.createResourceByUrlFetch(parseUrlSRI("https://example.com/data.txt"), "resource");

    expect(res.content).toBe(text);
    expect(res.type).toBe("resource");
  });

  it("加载二进制资源时 content 应为空", async () => {
    // 包含 null 字节的二进制数据，isText 会返回 false
    const bytes = [0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x00];
    mockFetch.mockResolvedValue(mockResponse(binaryBlob(bytes), 200, "image/png"));

    const res = await service.createResourceByUrlFetch(parseUrlSRI("https://example.com/img.png"), "resource");

    expect(res.content).toBe("");
    expect(res.base64).toBeTruthy();
    expect(res.contentType).toBe("image/png");
  });

  it("响应非200时应抛出异常", async () => {
    mockFetch.mockResolvedValue(mockResponse(textBlob(""), 404));

    await expect(service.createResourceByUrlFetch(parseUrlSRI("https://example.com/404"), "require")).rejects.toThrow(
      "resource response status not 200: 404"
    );
  });

  it("没有 content-type 时应默认为 application/octet-stream", async () => {
    mockFetch.mockResolvedValue(mockResponse(textBlob("data"), 200));

    const res = await service.createResourceByUrlFetch(parseUrlSRI("https://example.com/noct"), "resource");

    expect(res.contentType).toBe("application/octet-stream");
  });

  it("已下载成功的远程资源在24小时内不应重复 fetch", async () => {
    const url = "https://example.com/cache-ttl.js";
    const script = normalScript("resource-cache-ttl-test", { require: [url] });

    mockFetch.mockResolvedValue(mockResponse(textBlob("console.log('cache');"), 200, "application/javascript"));

    await service.updateResourceByTypes(script, ["require"]);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    mockFetch.mockClear();
    await service.updateResourceByTypes(script, ["require"]);

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("多个脚本复用同一 URL 时, TTL 命中也应登记当前脚本的 link", async () => {
    const url = "https://example.com/shared-lib.js";
    const scriptA = normalScript("shared-script-a", { require: [url] });
    const scriptB = normalScript("shared-script-b", { require: [url] });

    mockFetch.mockResolvedValue(mockResponse(textBlob("console.log('shared');"), 200, "application/javascript"));

    // A 安装：实际下载并登记 link
    await service.updateResourceByTypes(scriptA, ["require"]);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // B 安装：24 小时内 TTL 命中，不应重新 fetch
    mockFetch.mockClear();
    await service.updateResourceByTypes(scriptB, ["require"]);
    expect(mockFetch).not.toHaveBeenCalled();

    // 但 B 仍应被登记到该资源的 link，否则删除 A 时会误删仍被 B 使用的资源
    const stored = await service.resourceDAO.get(url);
    expect(stored?.link).toMatchObject({
      "shared-script-a": true,
      "shared-script-b": true,
    });
  });

  it("已过期的远程资源应重新 fetch 并更新内容", async () => {
    const url = "https://example.com/expired.css";
    const script = normalScript("resource-expired-test", { resource: [`expired ${url}`] });
    const oldResource = resourceModel(url, "old", Date.now() - 86_400_000 - 1000);
    vi.spyOn(service, "getResourceModel").mockResolvedValue(oldResource);
    const updateResource = vi.spyOn(service, "updateResource").mockResolvedValue({
      ...oldResource,
      content: "new",
      updatetime: Date.now(),
    });

    await service.updateResourceByTypes(script, ["resource"]);

    expect(updateResource).toHaveBeenCalledWith(script.uuid, expect.objectContaining({ url }), "resource", oldResource);
  });

  it("file 协议资源即使未过期也应尝试更新", async () => {
    const url = "file:///tmp/scriptcat-resource.txt";
    const script = normalScript("resource-file-test", { resource: [`localFile ${url}`] });
    const oldResource = resourceModel(url, "old");
    vi.spyOn(service, "getResourceModel").mockResolvedValue(oldResource);
    const updateResource = vi.spyOn(service, "updateResource").mockResolvedValue({
      ...oldResource,
      content: "new",
      updatetime: Date.now(),
    });

    await service.updateResourceByTypes(script, ["resource"]);

    expect(updateResource).toHaveBeenCalledWith(script.uuid, expect.objectContaining({ url }), "resource", oldResource);
  });

  it("已有旧资源时下载失败应返回旧资源", async () => {
    const url = "https://example.com/fallback.css";
    const oldResource = resourceModel(url, "old-content");
    vi.spyOn(service, "createResourceByUrlFetch").mockRejectedValue(new Error("network failed"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const loggerError = vi.spyOn(service.logger, "error").mockImplementation(() => {});

    try {
      const res = await service.updateResource("resource-fallback-test", parseUrlSRI(url), "resource", oldResource);

      expect(res).toBe(oldResource);
    } finally {
      loggerError.mockRestore();
      consoleError.mockRestore();
    }
  });
});

describe("ResourceService - getResource", () => {
  let service: ResourceService;

  beforeEach(() => {
    vi.clearAllMocks();
    const mockGroup = {} as Group;
    const mockMQ = {} as IMessageQueue;
    service = new ResourceService(mockGroup, mockMQ);
  });

  it("缓存命中且未过期时应返回旧资源并不触发更新", async () => {
    const url = "https://example.com/cached.js";
    const oldResource = resourceModel(url, "cached");
    vi.spyOn(service, "getResourceModel").mockResolvedValue(oldResource);
    const updateResource = vi.spyOn(service, "updateResource");
    const resourceDAOUpdate = vi.spyOn(service.resourceDAO, "update").mockResolvedValue({
      ...oldResource,
      link: { ...oldResource.link, "new-script": true },
    });

    const res = await service.getResource("old-script", url, "require");

    expect(res).toBe(oldResource);
    expect(updateResource).not.toHaveBeenCalled();
    expect(resourceDAOUpdate).not.toHaveBeenCalled();
  });

  it("缓存命中且未过期时应补登记当前 uuid 的 link", async () => {
    const url = "https://example.com/shared.js";
    const oldResource = resourceModel(url, "shared");
    const updatedResource = {
      ...oldResource,
      link: { ...oldResource.link, "new-script": true },
    };
    await service.resourceDAO.save(oldResource);
    const resourceDAOUpdate = vi.spyOn(service.resourceDAO, "update").mockResolvedValue(updatedResource);

    const res = await service.getResource("new-script", url, "require");

    expect(resourceDAOUpdate).toHaveBeenCalledWith(url, { link: updatedResource.link });
    expect(res).toBe(updatedResource);
  });

  it("缓存中为空资源记录时应返回 undefined 且不重复更新", async () => {
    const url = "https://example.com/failed.js";
    const oldResource = {
      ...resourceModel(url, ""),
      contentType: "",
    };
    vi.spyOn(service, "getResourceModel").mockResolvedValue(oldResource);
    const updateResource = vi.spyOn(service, "updateResource");

    const res = await service.getResource("new-script", url, "require");

    expect(res).toBeUndefined();
    expect(updateResource).not.toHaveBeenCalled();
  });

  it("forceUpdate 为 true 时应复用 updateResource 更新资源", async () => {
    const url = "https://example.com/force.js";
    const oldResource = resourceModel(url, "old");
    const updatedResource = {
      ...oldResource,
      content: "new",
      link: { ...oldResource.link, "new-script": true },
    };
    vi.spyOn(service, "getResourceModel").mockResolvedValue(oldResource);
    const updateResource = vi.spyOn(service, "updateResource").mockResolvedValue(updatedResource);

    const res = await service.getResource("new-script", url, "require", true);

    expect(updateResource).toHaveBeenCalledWith("new-script", expect.objectContaining({ url }), "require", oldResource);
    expect(res).toBe(updatedResource);
  });

  it("缓存缺失且非 forceUpdate 时应返回 undefined", async () => {
    const url = "https://example.com/missing.js";
    vi.spyOn(service, "getResourceModel").mockResolvedValue(undefined);
    const updateResource = vi.spyOn(service, "updateResource");

    const res = await service.getResource("new-script", url, "require");

    expect(res).toBeUndefined();
    expect(updateResource).not.toHaveBeenCalled();
  });

  it("缓存已过期时应复用 updateResource 更新资源", async () => {
    const url = "https://example.com/expired.js";
    const oldResource = resourceModel(url, "old", Date.now() - 86_400_000 - 1000);
    const updatedResource = {
      ...oldResource,
      content: "new",
      updatetime: Date.now(),
    };
    vi.spyOn(service, "getResourceModel").mockResolvedValue(oldResource);
    const updateResource = vi.spyOn(service, "updateResource").mockResolvedValue(updatedResource);

    const res = await service.getResource("new-script", url, "require");

    expect(updateResource).toHaveBeenCalledWith("new-script", expect.objectContaining({ url }), "require", oldResource);
    expect(res).toBe(updatedResource);
  });

  it("file 协议资源即使未过期也应复用 updateResource 更新资源", async () => {
    const url = "file:///tmp/require.js";
    const oldResource = resourceModel(url, "old");
    const updatedResource = {
      ...oldResource,
      content: "new",
      updatetime: Date.now(),
    };
    vi.spyOn(service, "getResourceModel").mockResolvedValue(oldResource);
    const updateResource = vi.spyOn(service, "updateResource").mockResolvedValue(updatedResource);

    const res = await service.getResource("new-script", url, "require");

    expect(updateResource).toHaveBeenCalledWith("new-script", expect.objectContaining({ url }), "require", oldResource);
    expect(res).toBe(updatedResource);
  });
});

describe("ResourceService - importResource", () => {
  let service: ResourceService;
  const url = "https://gone.test/lib.js";

  const backup = (overrides: Partial<ResourceBackup> = {}): ResourceBackup => ({
    meta: { name: "lib.js", url, ts: 1000, mimetype: "text/javascript" },
    source: "window.lib = 1;",
    base64: "data:text/javascript;base64,d2luZG93LmxpYiA9IDE7",
    ...overrides,
  });

  beforeEach(async () => {
    await chrome.storage.local.clear();
    service = new ResourceService({} as Group, {} as IMessageQueue);
  });

  it("本地没有该资源时应写入备份内容", async () => {
    await service.importResource("import-1", backup({ meta: { ...backup().meta, url: `${url}?1` } }), "require");
    const saved = await service.resourceDAO.get(`${url}?1`);
    expect(saved?.content).toBe("window.lib = 1;");
    expect(saved?.link).toEqual({ "import-1": true });
  });

  it("本地只有下载失败的空记录时应以备份内容替换，并保留其他脚本的引用", async () => {
    const failedUrl = `${url}?2`;
    mockFetch.mockRejectedValue(new Error("offline"));
    vi.useFakeTimers();
    const failed = service.updateResource("other", parseUrlSRI(failedUrl), "require", undefined);
    await vi.runAllTimersAsync();
    await failed;
    vi.useRealTimers();
    await service.importResource("import-2", backup({ meta: { ...backup().meta, url: failedUrl } }), "require");
    const saved = await service.resourceDAO.get(failedUrl);
    expect(saved?.contentType).toBe("text/javascript");
    expect(saved?.content).toBe("window.lib = 1;");
    expect(saved?.link).toEqual({ other: true, "import-2": true });
  });

  it("图片等二进制资源只有 base64 时也应恢复", async () => {
    const imageUrl = "https://gone.test/a.png";
    const base64 = "data:image/png;base64,iVBORw==";
    await service.importResource(
      "import-3",
      { meta: { name: "a.png", url: imageUrl, ts: 1000, mimetype: "image/png" }, base64 },
      "resource"
    );
    const saved = await service.resourceDAO.get(imageUrl);
    expect(saved).toMatchObject({ contentType: "image/png", content: "" });
    expect(saved?.base64).toMatch(/;base64,iVBORw==$/);
  });

  it("文本资源应保留备份中的类型，让 SVG 等 data URL 仍可显示", async () => {
    const svgUrl = "https://gone.test/a.svg";
    const meta = { name: "a.svg", url: svgUrl, ts: 1000, mimetype: "image/svg+xml" };
    await service.importResource("import-5", backup({ meta, source: "<svg/>" }), "resource");
    expect((await service.resourceDAO.get(svgUrl))?.base64).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it("备份没有记录类型时，恢复的资源不应被当成下载失败", async () => {
    const plainUrl = `${url}?6`;
    await service.importResource("import-6", backup({ meta: { name: "lib.js", url: plainUrl, ts: 1000 } }), "require");
    expect((await service.resourceDAO.get(plainUrl))?.contentType).toBeTruthy();
  });

  it("多个脚本同时导入同一依赖时应保留所有引用", async () => {
    const sharedUrl = `${url}?7`;
    const shared = () => backup({ meta: { ...backup().meta, url: sharedUrl } });
    await Promise.all(["a", "b", "c"].map((uuid) => service.importResource(uuid, shared(), "require")));
    expect((await service.resourceDAO.get(sharedUrl))?.link).toEqual({ a: true, b: true, c: true });
  });

  it.each(["成功", "失败"])("重新下载%s时不应丢失期间新增的引用", async (outcome) => {
    const sharedUrl = `${url}?8${outcome}`;
    const old = resourceModel(sharedUrl, "old", 1);
    await service.resourceDAO.save(old);
    vi.spyOn(service, "createResourceByUrlFetch").mockImplementation(async () => {
      await service.importResource("b", backup({ meta: { ...backup().meta, url: sharedUrl } }), "require");
      if (outcome === "失败") throw new Error("offline");
      return resourceModel(sharedUrl, "new");
    });
    await service.updateResource("a", parseUrlSRI(sharedUrl), "require", { ...old, link: { ...old.link } });
    expect((await service.resourceDAO.get(sharedUrl))?.link).toEqual({ "old-script": true, a: true, b: true });
  });

  it("下载失败时不应覆盖期间由其他脚本保存的内容", async () => {
    const sharedUrl = `${url}?9`;
    vi.spyOn(service, "createResourceByUrlFetch").mockImplementation(async () => {
      await service.importResource("b", backup({ meta: { ...backup().meta, url: sharedUrl } }), "require");
      throw new Error("offline");
    });
    const result = await service.updateResource("a", parseUrlSRI(sharedUrl), "require", undefined);
    const saved = await service.resourceDAO.get(sharedUrl);
    expect(saved?.contentType).toBeTruthy();
    expect(saved?.link).toEqual({ a: true, b: true });
    expect(result?.contentType).toBe(saved?.contentType);
  });

  it("已成功下载的资源不应被备份内容覆盖", async () => {
    const okUrl = `${url}?4`;
    await service.resourceDAO.save(resourceModel(okUrl, "current"));
    await service.importResource("import-4", backup({ meta: { ...backup().meta, url: okUrl } }), "require");
    const saved = await service.resourceDAO.get(okUrl);
    expect(saved?.content).toBe("current");
    expect(saved?.link).toEqual({ "old-script": true, "import-4": true });
  });
});
