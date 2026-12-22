import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Message } from "@arco-design/web-react";
import FileSystemFactory from "@Packages/filesystem/factory";
import { initLanguage } from "@App/locales/locales";
import { synchronizeClient } from "@App/pages/store/features/script";
import * as utils from "@App/pkg/utils/utils";
import Tools from "./Tools";

vi.mock("@App/pkg/utils/utils", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  makeBlobURL: () => "blob:backup",
  openInCurrentTab: vi.fn(),
}));

describe("工具页的备份", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });
  beforeEach(() => {
    const fs = {
      openDir: async () => fs,
      list: async () => [{ name: "backup.zip", updatetime: 1 }],
      open: async () => ({ read: async () => new Blob(["zip"]) }),
    };
    vi.spyOn(FileSystemFactory, "create").mockResolvedValue(fs as never);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const restore = async () => {
    render(<Tools />);
    fireEvent.click(await screen.findByText("Backup List"));
    fireEvent.click(await screen.findByText("Restore"));
  };

  it("从云端恢复成功时不应提示导入错误", { timeout: 10_000 }, async () => {
    vi.mocked(utils.openInCurrentTab).mockResolvedValue(undefined as never);
    const success = vi.spyOn(Message, "success");
    const error = vi.spyOn(Message, "error");
    await restore();
    await waitFor(() => expect(success).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(error).not.toHaveBeenCalled();
  });

  it("从云端恢复时打不开导入页，应提示原因", { timeout: 10_000 }, async () => {
    vi.mocked(utils.openInCurrentTab).mockRejectedValue(new Error("no tab"));
    const error = vi.spyOn(Message, "error");
    await restore();
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("no tab")));
  });

  it("导出失败时应提示原因并恢复按钮", { timeout: 10_000 }, async () => {
    vi.spyOn(synchronizeClient, "export").mockRejectedValue(new Error("disk full"));
    const error = vi.spyOn(Message, "error");
    render(<Tools />);
    const button = screen.getByText("Export File").closest("button")!;
    fireEvent.click(button);
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("disk full")));
    await waitFor(() => expect(button.className).not.toContain("loading"));
  });
});
