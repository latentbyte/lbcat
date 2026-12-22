import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initLanguage } from "@App/locales/locales";
import { cacheInstance } from "@App/app/cache";
import { parseBackupZipFile } from "@App/pkg/backup/utils";
import type { ScriptData } from "@App/pkg/backup/struct";
import { scriptClient, synchronizeClient } from "../store/features/script";
import App from "./App";

vi.mock("@App/pkg/utils/jszip-x", () => ({ loadAsyncJSZip: vi.fn() }));
vi.mock("@App/pkg/backup/utils", () => ({ parseBackupZipFile: vi.fn() }));

const importBackup = async () => {
  const script = {
    code: "// ==UserScript==\n// @name restored\n// @namespace t\n// @version 1\n// @match https://a.test/*\n// @require https://gone.test/lib.js\n// ==/UserScript==",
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
    options: { options: {}, settings: { enabled: true, position: 1 }, meta: { name: "restored", modified: 1 } },
  } as unknown as ScriptData;
  vi.mocked(parseBackupZipFile).mockResolvedValue({ script: [script], subscribe: [] });
  vi.spyOn(cacheInstance, "get").mockResolvedValue({ filename: "backup.zip", url: "blob:backup" });
  vi.spyOn(globalThis, "fetch").mockResolvedValue({ blob: async () => new Blob() } as Response);
  render(<App />);
  await screen.findByText(/restored/);
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
};

describe("导入备份", () => {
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
});
