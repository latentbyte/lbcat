import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Message } from "@arco-design/web-react";
import { initLanguage } from "@App/locales/locales";
import { cacheInstance } from "@App/app/cache";
import { createJSZip, loadAsyncJSZip, type JSZipFile } from "@App/pkg/utils/jszip-x";
import { parseBackupZipFile } from "@App/pkg/backup/utils";
import { prepareScriptByCode, prepareSubscribeByCode } from "@App/pkg/utils/script";
import { SCRIPT_STATUS_DISABLE, type Script, ScriptDAO } from "@App/app/repo/scripts";
import { SubscribeDAO, SubscribeStatusType } from "@App/app/repo/subscribe";
import { SynchronizeService } from "@App/app/service/service_worker/synchronize";
import ZipFileSystem from "@Packages/filesystem/zip/zip";
import { scriptClient, subscribeClient } from "../store/features/script";
import App from "./App";

vi.mock("@App/pkg/utils/jszip-x", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadAsyncJSZip: vi.fn(),
}));

const subUrl = "https://a.test/s.user.sub.js";
const code = (name: string) =>
  `// ==UserScript==\n// @name ${name}\n// @namespace t\n// @version 1\n// @match https://a.test/*\n// ==/UserScript==`;
const subCode = (...names: string[]) =>
  `// ==UserSubscribe==\n// @name MySub\n// @namespace t\n// @version 1\n${names
    .map((name) => `// @scriptUrl https://a.test/${name}.user.js`)
    .join("\n")}\n// ==/UserSubscribe==`;

// 导入页使用缓存读取，需写入同一缓存
const scriptDAO = new ScriptDAO();
scriptDAO.enableCache();

const newProfile = async () => {
  await Promise.all((await scriptDAO.all()).map(({ uuid }) => scriptDAO.delete(uuid)));
  await chrome.storage.local.clear();
};

const installScript = async (name: string, override: Partial<Script> = {}) => {
  const { script } = await prepareScriptByCode(code(name), `https://a.test/${name}.user.js`, override.uuid);
  await scriptDAO.save({ ...script, ...override });
  await scriptDAO.scriptCodeDAO.save({ uuid: script.uuid, code: code(name) });
};

const installSubscribe = async (
  scripts: Record<string, string>,
  status: SubscribeStatusType = SubscribeStatusType.enable
) => {
  const { subscribe } = await prepareSubscribeByCode(subCode(...Object.keys(scripts)), subUrl);
  for (const [name, uuid] of Object.entries(scripts)) {
    const url = `https://a.test/${name}.user.js`;
    subscribe.scripts[url] = { url, uuid };
  }
  await new SubscribeDAO().save({ ...subscribe, status });
};

// 用真实的导出代码生成备份文件
const backup = async (uuids?: string[]) => {
  const zip = createJSZip();
  const service = new SynchronizeService(
    {} as never,
    {} as never,
    {} as never,
    { getScriptValueDetails: async () => [{}, undefined] } as never,
    { getResourceByTypes: async () => [{}, {}, {}] } as never,
    {} as never,
    {} as never,
    scriptDAO
  );
  await service.backup(new ZipFileSystem(zip), uuids);
  return zip;
};

const editOptions = async (zip: JSZipFile, name: string, edit: (options: any) => void) => {
  const options = JSON.parse(await zip.file(`${name}.options.json`)!.async("string"));
  edit(options);
  zip.file(`${name}.options.json`, JSON.stringify(options));
};

const openImport = async (zip: JSZipFile) => {
  const order: string[] = [];
  vi.mocked(loadAsyncJSZip).mockResolvedValue(zip);
  vi.spyOn(cacheInstance, "get").mockResolvedValue({ filename: "backup.zip", url: "blob:backup" });
  vi.spyOn(globalThis, "fetch").mockResolvedValue({ blob: async () => new Blob() } as Response);
  const scripts = vi.spyOn(scriptClient, "install").mockImplementation(async ({ script }) => {
    order.push(script.name);
    await scriptDAO.save(script as Script);
    return {} as never;
  });
  const subscribes = vi.spyOn(subscribeClient, "install").mockImplementation(async ({ name }) => {
    order.push(name);
  });
  render(<App />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).not.toHaveClass("arco-btn-loading"));
  return { order, scripts, subscribes };
};

const importBackup = async (zip: JSZipFile) => {
  const done = vi.spyOn(Message, "success");
  const failed = vi.spyOn(Message, "error");
  const result = await openImport(zip);
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  await waitFor(() => expect(done.mock.calls.length + failed.mock.calls.length).toBeGreaterThan(0));
  return { ...result, done, failed };
};

describe("备份恢复脚本设置与订阅", { timeout: 10_000 }, () => {
  beforeAll(() => {
    initLanguage("en-US");
  });
  beforeEach(async () => {
    // 不渲染真实提示：其动画定时器可能在测试环境销毁后才触发
    vi.spyOn(Message, "success").mockReturnValue(() => {});
    vi.spyOn(Message, "error").mockReturnValue(() => {});
    await newProfile();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const selfMetadata = {
    match: ["https://b.test/*"],
    exclude: [],
    "run-at": ["document-start"],
    "early-start": [""],
    tag: ["mine"],
  };

  it("应恢复自定义匹配、排除、运行时机与更新设置", async () => {
    const updateUrl = "https://b.test/custom.user.js";
    await installScript("one", {
      uuid: "u1",
      selfMetadata,
      checkUpdate: false,
      downloadUrl: updateUrl,
      checkUpdateUrl: updateUrl,
    });
    const zip = await backup();
    await newProfile();

    const { scripts } = await importBackup(zip);
    expect(scripts.mock.calls[0][0]).toMatchObject({
      selfMetadata,
      script: { checkUpdate: false, downloadUrl: updateUrl, checkUpdateUrl: updateUrl },
    });
  });

  it("备份应以 Tampermonkey 的覆盖字段写入自定义设置", async () => {
    await installScript("one", { uuid: "u1", selfMetadata, checkUpdate: false });
    await installScript("two", { uuid: "u2" });
    const { script } = await parseBackupZipFile(await backup());
    const options = (name: string) => script.find((item) => item.options!.meta.name === name)!.options!.options;
    expect(options("one")).toMatchObject({
      check_for_updates: false,
      run_at: "document-start",
      override: {
        merge_matches: false,
        use_matches: ["https://b.test/*"],
        orig_matches: ["https://a.test/*"],
        merge_excludes: false,
        use_excludes: [],
        merge_includes: true,
        use_includes: [],
      },
    });
    expect(options("two")).toMatchObject({
      check_for_updates: true,
      run_at: null,
      override: { merge_matches: true, use_matches: [], merge_excludes: true },
    });
  });

  it("旧备份没有自定义设置，其中的更新检查值不可信，应保持原有行为", async () => {
    await installScript("one", { uuid: "u1" });
    const zip = await backup();
    await editOptions(zip, "one", ({ options, meta }) => {
      options.check_for_updates = false;
      delete meta.self_metadata;
      delete meta.check_update_url;
    });
    await newProfile();

    const { scripts } = await importBackup(zip);
    const param = scripts.mock.calls[0][0];
    expect(param.selfMetadata).toBeUndefined();
    expect(param.script).toMatchObject({
      checkUpdate: true,
      downloadUrl: "https://a.test/one.user.js",
      checkUpdateUrl: "https://a.test/one.meta.js",
    });
  });

  it("应在脚本之后恢复订阅、启用状态与脚本关联", async () => {
    await installScript("one", { uuid: "u1", subscribeUrl: subUrl });
    // gone 是用户已删除的订阅脚本，关联要保留，否则恢复后会重新安装
    await installSubscribe({ one: "u1", gone: "u-gone" }, SubscribeStatusType.disable);
    const zip = await backup();
    await newProfile();

    const { order, scripts, subscribes, done } = await importBackup(zip);
    expect(done).toHaveBeenCalledWith("Import Successful");
    expect(order).toEqual(["one", "MySub"]);
    expect(scripts.mock.calls[0][0].script.subscribeUrl).toBe(subUrl);
    expect(subscribes.mock.calls[0][0]).toMatchObject({
      url: subUrl,
      name: "MySub",
      code: subCode("one", "gone"),
      status: SubscribeStatusType.disable,
      scripts: {
        "https://a.test/one.user.js": { uuid: "u1" },
        "https://a.test/gone.user.js": { uuid: "u-gone" },
      },
    });
  });

  it("脚本恢复到已安装的脚本时，订阅应关联到实际写入的脚本", async () => {
    await installScript("one", { uuid: "u1", subscribeUrl: subUrl });
    await installSubscribe({ one: "u1" });
    const zip = await backup();
    await newProfile();
    await installScript("one", { uuid: "local" });

    const { scripts, subscribes } = await importBackup(zip);
    // 用户直接安装的脚本不应变成订阅脚本，否则删除订阅时会一并删除
    expect(scripts.mock.calls[0][0].script).toMatchObject({ uuid: "local", subscribeUrl: undefined });
    expect(subscribes.mock.calls[0][0].scripts["https://a.test/one.user.js"].uuid).toBe("local");
  });

  it("取消选中的订阅不应恢复，脚本也不应关联到不存在的订阅", async () => {
    await installScript("one", { uuid: "u1", subscribeUrl: subUrl });
    await installSubscribe({ one: "u1" });
    const zip = await backup();
    await newProfile();

    const { scripts, subscribes } = await openImport(zip);
    fireEvent.click(screen.getByText("MySub"));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(scripts).toHaveBeenCalledTimes(1));
    await screen.findByText(/Import Progress for Scripts: 1\/1/);
    expect(subscribes).not.toHaveBeenCalled();
    expect(scripts.mock.calls[0][0].script.subscribeUrl).toBeUndefined();
  });

  it("订阅恢复失败时应显示原因，而不是提示导入成功", async () => {
    await installSubscribe({});
    const zip = await backup();
    await newProfile();
    await openImport(zip);
    vi.mocked(subscribeClient.install).mockRejectedValue(new Error("storage is full"));
    const success = vi.spyOn(Message, "success");
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await screen.findByText(/storage is full/);
    expect(success).not.toHaveBeenCalled();
  });

  it("未恢复的脚本不应留下关联，订阅才会重新安装它", async () => {
    await installScript("one", { uuid: "u1", subscribeUrl: subUrl });
    await installScript("two", { uuid: "u2", subscribeUrl: subUrl });
    await installSubscribe({ one: "u1", two: "u2", gone: "u-gone" });
    const zip = await backup();
    await newProfile();

    const { subscribes } = await openImport(zip);
    fireEvent.click(screen.getByText("one"));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(subscribes).toHaveBeenCalledTimes(1));
    expect(subscribes.mock.calls[0][0].scripts).toEqual({
      "https://a.test/two.user.js": { url: "https://a.test/two.user.js", uuid: "u2" },
      "https://a.test/gone.user.js": { url: "https://a.test/gone.user.js", uuid: "u-gone" },
    });
  });

  it("未恢复的脚本不应改变已安装订阅的原有关联", async () => {
    await installScript("one", { uuid: "u1", name: "renamed", subscribeUrl: subUrl });
    await installSubscribe({ one: "u1" });
    const zip = await backup();
    await newProfile();
    await installSubscribe({ one: "local" });

    const { subscribes } = await openImport(zip);
    fireEvent.click(screen.getByText("one"));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(subscribes).toHaveBeenCalledTimes(1));
    expect(subscribes.mock.calls[0][0].scripts["https://a.test/one.user.js"].uuid).toBe("local");
  });

  it("订阅已下载未恢复的脚本后再次导入，应写入该脚本而不是再装一份", async () => {
    await installScript("one", { uuid: "u1", subscribeUrl: subUrl, selfMetadata });
    await installSubscribe({ one: "u1" });
    const zip = await backup();
    await newProfile();

    const { scripts, subscribes } = await openImport(zip);
    fireEvent.click(screen.getByText("one"));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await screen.findByText(/Import Progress for Subscribes: 1\/1/);
    await installScript("one", { uuid: "downloaded", subscribeUrl: subUrl });

    fireEvent.click(screen.getByText("one"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).not.toHaveClass("arco-btn-loading"));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(subscribes).toHaveBeenCalledTimes(2));
    expect(scripts).toHaveBeenCalledTimes(1);
    expect(scripts.mock.calls[0][0]).toMatchObject({
      script: { uuid: "downloaded", subscribeUrl: subUrl },
      selfMetadata,
    });
    expect(subscribes.mock.calls[1][0].scripts["https://a.test/one.user.js"].uuid).toBe("downloaded");
  });

  it("订阅选项损坏时应在该条目显示错误", async () => {
    await installSubscribe({});
    const zip = await backup();
    await editOptions(zip, "MySub.user.sub", (options) => delete options.scripts);
    await openImport(zip);
    expect(screen.getByText(/subscribe options not found/)).toBeInTheDocument();
  });

  it("切换启用状态不应取消选中该条目", async () => {
    await installScript("one", { uuid: "u1", subscribeUrl: subUrl });
    await installSubscribe({ one: "u1" });
    const zip = await backup();
    await newProfile();

    const { scripts, subscribes } = await openImport(zip);
    for (const toggle of screen.getAllByRole("switch")) fireEvent.click(toggle);
    for (const toggle of screen.getAllByRole("switch")) expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(subscribes).toHaveBeenCalledTimes(1));
    expect(scripts.mock.calls[0][0].script.status).toBe(SCRIPT_STATUS_DISABLE);
    expect(subscribes.mock.calls[0][0].status).toBe(SubscribeStatusType.disable);
  });

  it("只导出所选脚本时不应包含订阅", async () => {
    await installScript("one", { uuid: "u1", subscribeUrl: subUrl });
    await installSubscribe({ one: "u1" });
    expect((await parseBackupZipFile(await backup(["u1"]))).subscribe).toEqual([]);
  });
});
