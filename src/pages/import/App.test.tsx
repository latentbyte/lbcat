import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Message } from "@arco-design/web-react";
import { initLanguage } from "@App/locales/locales";
import { cacheInstance } from "@App/app/cache";
import { parseBackupZipFile } from "@App/pkg/backup/utils";
import type { ScriptData } from "@App/pkg/backup/struct";
import { scriptClient, synchronizeClient } from "../store/features/script";
import { prepareScriptByCode } from "@App/pkg/utils/script";
import { ScriptCodeDAO, ScriptDAO } from "@App/app/repo/scripts";
import App from "./App";

vi.mock("@App/pkg/utils/jszip-x", () => ({ loadAsyncJSZip: vi.fn() }));
vi.mock("@App/pkg/backup/utils", () => ({ parseBackupZipFile: vi.fn() }));

const validCode =
  "// ==UserScript==\n// @name restored\n// @namespace t\n// @version 1\n// @match https://a.test/*\n// @require https://gone.test/lib.js\n// ==/UserScript==";

const importBackup = async (...codes: string[]) =>
  importEntries((codes.length ? codes : [validCode]).map((code) => ({ code })));

const importEntries = async (entries: { code: string; uuid?: string }[]) => {
  const script = entries.map(({ code, uuid }) => ({
    code,
    requires: [
      {
        meta: { name: "lib.js", url: "https://gone.test/lib.js", ts: 1, mimetype: "text/javascript" },
        source: "window.lib = 1;",
        base64: "",
      },
    ],
    requiresCss: [],
    resources: [],
    storage: { ts: 1, data: {} },
    options: {
      options: {},
      settings: { enabled: true, position: 1 },
      meta: { name: "restored", modified: 1, sc_uuid: uuid },
    },
  })) as unknown as ScriptData[];
  vi.mocked(parseBackupZipFile).mockResolvedValue({ script, subscribe: [] });
  vi.spyOn(cacheInstance, "get").mockResolvedValue({ filename: "backup.zip", url: "blob:backup" });
  vi.spyOn(globalThis, "fetch").mockResolvedValue({ blob: async () => new Blob() } as Response);
  render(<App />);
  await screen.findAllByText(/restored/);
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
};

describe("导入备份", { timeout: 10_000 }, () => {
  beforeAll(() => {
    initLanguage("en-US");
  });
  beforeEach(async () => {
    await chrome.storage.local.clear();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("应先恢复依赖资源再安装脚本，让注册的代码包含备份中的依赖", async () => {
    const order: string[] = [];
    vi.spyOn(synchronizeClient, "importResources").mockImplementation(async () => {
      await Promise.resolve();
      order.push("resources");
    });
    vi.spyOn(scriptClient, "install").mockImplementation(async () => {
      order.push("install");
      return {} as never;
    });
    await importBackup();
    await waitFor(() => expect(order).toHaveLength(2));
    expect(order).toEqual(["resources", "install"]);
  });

  it("依赖资源恢复失败时仍应安装脚本", async () => {
    vi.spyOn(synchronizeClient, "importResources").mockRejectedValue(new Error("bad resource"));
    const install = vi.spyOn(scriptClient, "install").mockResolvedValue({} as never);
    await importBackup();
    await waitFor(() => expect(install).toHaveBeenCalledTimes(1));
  });

  it("脚本导入失败时应显示原因，而不是提示导入成功", async () => {
    vi.spyOn(synchronizeClient, "importResources").mockResolvedValue(undefined as never);
    vi.spyOn(scriptClient, "install").mockRejectedValue(new Error("storage is full"));
    const success = vi.spyOn(Message, "success");
    const error = vi.spyOn(Message, "error");
    await importBackup();
    await screen.findByText(/storage is full/);
    expect(error).toHaveBeenCalledWith("Script Import Failed");
    expect(success).not.toHaveBeenCalled();
  });

  it("重新选中失败的脚本后应能重试", async () => {
    vi.spyOn(synchronizeClient, "importResources").mockResolvedValue(undefined as never);
    const install = vi.spyOn(scriptClient, "install").mockRejectedValueOnce(new Error("storage is full"));
    install.mockResolvedValue({} as never);
    const success = vi.spyOn(Message, "success");
    await importBackup();
    fireEvent.click(await screen.findByText(/storage is full/));
    await waitFor(() => expect(screen.queryByText(/storage is full/)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(success).toHaveBeenCalledWith("Import Successful"));
    expect(install).toHaveBeenCalledTimes(2);
  });

  it("脚本无法解析时不应提示导入成功，状态开关也不可用", async () => {
    const success = vi.spyOn(Message, "success");
    const error = vi.spyOn(Message, "error");
    await importBackup("broken");
    await waitFor(() => expect(error).toHaveBeenCalledWith("Script Import Failed"));
    expect(success).not.toHaveBeenCalled();
    expect(screen.getByRole("switch")).toBeDisabled();
  });

  it("部分脚本无法解析时应导入其余脚本，并提示失败", async () => {
    vi.spyOn(synchronizeClient, "importResources").mockResolvedValue(undefined as never);
    const install = vi.spyOn(scriptClient, "install").mockResolvedValue({} as never);
    const success = vi.spyOn(Message, "success");
    const error = vi.spyOn(Message, "error");
    await importBackup(validCode, "broken");
    await waitFor(() => expect(error).toHaveBeenCalledWith("Script Import Failed"));
    expect(install).toHaveBeenCalledTimes(1);
    expect(success).not.toHaveBeenCalled();
    expect(screen.getByText(/Error: restored/)).toBeInTheDocument();
  });

  it("全部脚本导入成功时应提示导入成功", async () => {
    vi.spyOn(synchronizeClient, "importResources").mockResolvedValue(undefined as never);
    vi.spyOn(scriptClient, "install").mockResolvedValue({} as never);
    const success = vi.spyOn(Message, "success");
    const error = vi.spyOn(Message, "error");
    await importBackup();
    await waitFor(() => expect(success).toHaveBeenCalledWith("Import Successful"));
    expect(error).not.toHaveBeenCalled();
  });

  describe("匹配已安装的脚本", () => {
    // 导入页使用缓存读取，需写入同一缓存
    const dao = new ScriptDAO();
    dao.enableCache();
    const install = async (uuid: string) => {
      const { script } = await prepareScriptByCode(validCode, "", uuid);
      await dao.save(script);
      await new ScriptCodeDAO().save({ uuid, code: validCode });
    };
    afterEach(() => dao.delete("a"));
    const restore = async (...uuids: (string | undefined)[]) => {
      vi.spyOn(synchronizeClient, "importResources").mockResolvedValue(undefined as never);
      const install = vi.spyOn(scriptClient, "install").mockResolvedValue({} as never);
      await importEntries(uuids.map((uuid) => ({ code: validCode, uuid })));
      await waitFor(() => expect(install).toHaveBeenCalledTimes(uuids.length));
      return install.mock.calls.map(([param]) => param.script.uuid);
    };

    it("备份中的同名脚本应各自按备份 ID 匹配，未安装的不应覆盖已安装的", async () => {
      await install("a");
      expect((await restore("a", "b")).sort()).toEqual(["a", "b"]);
    });

    it("备份 ID 未安装的脚本排在前面时，也不应占用其他脚本的 ID", async () => {
      await install("a");
      expect((await restore("b", "a")).sort()).toEqual(["a", "b"]);
    });

    it("备份 ID 未安装时，应按名称更新已安装的脚本", async () => {
      await install("a");
      expect(await restore("b")).toEqual(["a"]);
    });

    it("备份中 ID 重复的脚本不应写入同一个脚本", async () => {
      const uuids = await restore("b", "b");
      expect(uuids).toContain("b");
      expect(new Set(uuids).size).toBe(2);
    });

    it("没有备份 ID 的同名脚本不应写入同一个已安装的脚本", async () => {
      await install("a");
      const uuids = await restore(undefined, undefined);
      expect(uuids).toContain("a");
      expect(new Set(uuids).size).toBe(2);
    });
  });
});
