import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { Message } from "@arco-design/web-react";
import { initLanguage } from "@App/locales/locales";
import { SCRIPT_STATUS_ENABLE, SCRIPT_TYPE_NORMAL } from "@App/app/repo/scripts";
import { scriptClient, synchronizeClient, type ScriptLoading } from "@App/pages/store/features/script";
import ScriptTable from "./ScriptTable";

const script = (uuid: string, sort: number, checkUpdateUrl?: string) =>
  ({
    uuid,
    name: uuid,
    namespace: "test",
    sort,
    type: SCRIPT_TYPE_NORMAL,
    status: SCRIPT_STATUS_ENABLE,
    metadata: {},
    createtime: 1,
    updatetime: 1,
    checkUpdateUrl,
  }) as unknown as ScriptLoading;

const runBatch = async (list: ScriptLoading[], action: string) => {
  const noop = vi.fn();
  const { container } = render(
    <MemoryRouter>
      <ScriptTable
        loadingList={false}
        scriptList={list}
        scriptListSortOrderMove={noop}
        scriptListSortOrderSwap={noop}
        sidebarOpen={false}
        setSidebarOpen={noop}
        setViewMode={noop}
        updateScripts={noop}
        setUserConfig={noop}
        setCloudScript={noop}
        handleDelete={noop}
        handleConfig={noop}
        handleRunStop={noop}
      />
    </MemoryRouter>
  );
  fireEvent.click(container.querySelector('thead input[type="checkbox"]')!);
  const bar = (await screen.findByText("Batch Operations:")).closest(".arco-card")!;
  fireEvent.click(bar.querySelector(".arco-select")!);
  fireEvent.click(await screen.findByText(action, { selector: ".arco-select-option" }));
  fireEvent.click(screen.getByText("Confirm"));
};

describe("脚本列表的批量操作", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });
  beforeEach(() => {
    vi.stubGlobal("confirm", () => true);
    // jsdom 没有实现 getBBox，表格行内的 SVG 图标会用到
    (SVGElement.prototype as any).getBBox = () => ({ x: 0, y: 0, width: 0, height: 0 });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    delete (SVGElement.prototype as any).getBBox;
    vi.restoreAllMocks();
  });

  it("最后一个脚本不支持更新时，仍应在全部检查后提示完成", { timeout: 10_000 }, async () => {
    const check = vi.spyOn(scriptClient, "requestCheckUpdate").mockResolvedValue(false as never);
    const success = vi.spyOn(Message, "success");
    await runBatch([script("a", 0, "https://example.com/a.user.js"), script("b", 1)], "Check Update");
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
  });

  it("检查更新失败时应提示后台返回的原因", { timeout: 10_000 }, async () => {
    // 消息层抛出的是字符串，不是 Error
    vi.spyOn(scriptClient, "requestCheckUpdate").mockRejectedValue("404 not found");
    const error = vi.spyOn(Message, "error");
    await runBatch([script("a", 0, "https://example.com/a.user.js")], "Check Update");
    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("404 not found") }))
    );
  });

  it("批量导出失败时应提示原因", { timeout: 10_000 }, async () => {
    vi.spyOn(synchronizeClient, "export").mockRejectedValue(new Error("disk full"));
    const error = vi.spyOn(Message, "error");
    await runBatch([script("a", 0)], "Export");
    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("disk full") }))
    );
  });
});
