import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Message } from "@arco-design/web-react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initLanguage } from "@App/locales/locales";
import { synchronizeClient } from "@App/pages/store/features/script";
import SyncConflictsCard from "./index";

vi.mock("@App/pages/components/CodeEditor", () => ({
  default: ({ diffCode, code }: { diffCode: string; code: string }) => <pre>{`${diffCode} -> ${code}`}</pre>,
}));

const conflict = { uuid: "u1", name: "Demo", localCode: "local code", cloudCode: "cloud code", cloudUpdatetime: 0 };

describe("设置页同步冲突卡片", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });

  beforeEach(() => {
    vi.spyOn(synchronizeClient, "getConflicts").mockResolvedValue([conflict]);
    vi.spyOn(synchronizeClient, "resolveConflict").mockResolvedValue("resolved");
    // 全局提示的自动关闭计时器不随组件卸载清除，会留到测试环境销毁之后
    vi.spyOn(Message, "success").mockImplementation(() => () => {});
    vi.spyOn(Message, "warning").mockImplementation(() => () => {});
    vi.spyOn(Message, "error").mockImplementation(() => () => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("没有冲突时不显示", async () => {
    vi.mocked(synchronizeClient.getConflicts).mockResolvedValue([]);
    const { container } = render(<SyncConflictsCard />);
    await waitFor(() => expect(synchronizeClient.getConflicts).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("可以比较两份代码", async () => {
    const { findByRole, getByText } = render(<SyncConflictsCard />);
    fireEvent.click(await findByRole("button", { name: "Compare" }));
    expect(getByText("cloud code -> local code")).toBeInTheDocument();
    expect(synchronizeClient.resolveConflict).not.toHaveBeenCalled();
  });

  it.each([
    ["local", "Keep this device's copy"],
    ["cloud", "Keep the cloud copy"],
  ])("确认后才按选择保留 %s，并刷新列表", async (keep, label) => {
    const { findByRole, queryByText } = render(<SyncConflictsCard />);
    fireEvent.click(await findByRole("button", { name: label }));
    expect(synchronizeClient.resolveConflict).not.toHaveBeenCalled();
    vi.mocked(synchronizeClient.getConflicts).mockResolvedValue([]);
    fireEvent.click(await findByRole("button", { name: "确定" }));
    await waitFor(() => expect(queryByText("Demo")).toBeNull());
    expect(synchronizeClient.resolveConflict).toHaveBeenCalledWith({
      uuid: "u1",
      keep,
      localCode: "local code",
      cloudCode: "cloud code",
    });
  });

  it("云端已删除时可以选择删除本机脚本", async () => {
    vi.mocked(synchronizeClient.getConflicts).mockResolvedValue([
      { uuid: "u1", name: "Demo", localCode: "local code" },
    ]);
    const { findByRole, queryByRole } = render(<SyncConflictsCard />);
    fireEvent.click(await findByRole("button", { name: "Delete it here too" }));
    expect(queryByRole("button", { name: "Compare" })).toBeNull();
    fireEvent.click(await findByRole("button", { name: "确定" }));
    await waitFor(() =>
      expect(synchronizeClient.resolveConflict).toHaveBeenCalledWith({
        uuid: "u1",
        keep: "cloud",
        localCode: "local code",
      })
    );
  });

  it("读取失败的冲突不提供选择", async () => {
    vi.mocked(synchronizeClient.getConflicts).mockResolvedValue([
      { uuid: "u1", name: "Demo", localCode: "local code", error: "network" },
    ]);
    const { findByText, queryByRole } = render(<SyncConflictsCard />);
    expect(await findByText(/network/)).toBeInTheDocument();
    expect(queryByRole("button")).toBeNull();
  });

  it("查看后又有变化时提示并重新读取两份代码", async () => {
    vi.mocked(synchronizeClient.resolveConflict).mockResolvedValue("changed");
    const warning = vi.mocked(Message.warning);
    const { findByRole } = render(<SyncConflictsCard />);
    fireEvent.click(await findByRole("button", { name: "Keep the cloud copy" }));
    fireEvent.click(await findByRole("button", { name: "确定" }));
    await waitFor(() => expect(warning).toHaveBeenCalledWith(expect.stringMatching(/Nothing was replaced/)));
    await waitFor(() => expect(synchronizeClient.getConflicts).toHaveBeenCalledTimes(2));
  });
});
