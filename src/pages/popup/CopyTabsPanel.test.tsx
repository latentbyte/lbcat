import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initLanguage } from "@App/locales/locales";
import CopyTabsPanel from "./CopyTabsPanel";
import { systemConfig } from "@App/pages/store/global";

const tab = (id: number, url: string, title: string, highlighted = false) =>
  ({ id, url, title, highlighted }) as chrome.tabs.Tab;

const setup = (tabs: chrome.tabs.Tab[]) => {
  vi.spyOn(chrome.tabs, "query").mockResolvedValue(tabs as never);
  const write = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { write }, configurable: true });
  Object.defineProperty(globalThis, "ClipboardItem", {
    value: class {
      constructor(public items: Record<string, Blob>) {}
    },
    configurable: true,
  });
  const onDone = vi.fn();
  render(<CopyTabsPanel onDone={onDone} />);
  const copied = async () => {
    const item = write.mock.calls[0][0][0] as { items: Record<string, Blob> };
    return item.items["text/plain"].text();
  };
  return { write, onDone, copied };
};

describe("复制标签页选择面板", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("列出网页标签并默认全选，复制清理后的链接", async () => {
    const { write, onDone, copied } = setup([
      tab(1, "https://a.com/?utm_source=x", "Alpha"),
      tab(2, "chrome://newtab/", "New Tab"),
      tab(3, "https://b.com/", "Beta"),
    ]);
    expect(await screen.findByText("Alpha")).toBeInTheDocument();
    expect(screen.queryByText("New Tab")).not.toBeInTheDocument();
    expect(screen.getByText("https://a.com/")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Copy 2/ }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(await copied()).toBe("- [Alpha](https://a.com/)\n- [Beta](https://b.com/)");
    expect(onDone).toHaveBeenCalled();
  });

  it("多选标签时默认只勾选选中的，可取消勾选后再复制", async () => {
    const { write, copied } = setup([
      tab(1, "https://a.com/", "Alpha", true),
      tab(2, "https://b.com/", "Beta"),
      tab(3, "https://c.com/", "Gamma", true),
    ]);
    await screen.findByText("Alpha");
    expect(screen.getByRole("button", { name: /Copy 2/ })).toBeInTheDocument();

    fireEvent.click(screen.getByText("Gamma"));
    fireEvent.click(screen.getByRole("button", { name: /Copy 1/ }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(await copied()).toBe("- [Alpha](https://a.com/)");
  });

  it("全选开关可清空选择，未选择时无法复制", async () => {
    setup([tab(1, "https://a.com/", "Alpha"), tab(2, "https://b.com/", "Beta")]);
    await screen.findByText("Alpha");
    fireEvent.click(screen.getByText("Select All"));
    expect(screen.getByRole("button", { name: /Copy 0/ })).toBeDisabled();
    fireEvent.click(screen.getByText("Select All"));
    expect(screen.getByRole("button", { name: /Copy 2/ })).toBeEnabled();
  });

  it("切换排序后列表与复制结果按新顺序排列，并记住选择", async () => {
    const setSort = vi.spyOn(systemConfig, "setCopyTabsSort");
    const { write, copied } = setup([tab(1, "https://b.com/", "Beta"), tab(2, "https://a.com/", "Alpha")]);
    await screen.findByText("Alpha");
    const titles = () =>
      Array.from(document.querySelectorAll("label .tw-truncate:first-child"), (el) => el.textContent);
    expect(titles()).toEqual(["Beta", "Alpha"]);

    fireEvent.click(screen.getByText("Title"));
    expect(titles()).toEqual(["Alpha", "Beta"]);
    expect(setSort).toHaveBeenCalledWith("title");

    fireEvent.click(screen.getByRole("button", { name: /Copy 2/ }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(await copied()).toBe("- [Alpha](https://a.com/)\n- [Beta](https://b.com/)");
  });
});
