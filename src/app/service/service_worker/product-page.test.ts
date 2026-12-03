import { beforeEach, describe, expect, it, vi } from "vitest";
import { cacheInstance } from "@App/app/cache";
import { notifyExtensionUpdated, RELEASE_NOTES_PAGE } from "./product-page";
import { UNINSTALL_PAGE } from "./uninstall-page";

describe("LBcat 产品页链接", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("更新日志指向 LBcat 产品页的 What's new 并标记来源为更新", () => {
    const url = new URL(RELEASE_NOTES_PAGE);
    expect(url.origin + url.pathname).toBe("https://latentbyte.com/products/lbcat");
    expect(url.searchParams.get("from")).toBe("update");
    expect(url.hash).toBe("#whats-new");
  });

  it("更新通知点击后打开 LBcat 更新日志而非 GitHub releases", async () => {
    vi.spyOn(chrome.notifications, "create").mockImplementation((() => Promise.resolve("n1")) as never);
    const set = vi.spyOn(cacheInstance, "set").mockResolvedValue(undefined as never);
    await notifyExtensionUpdated();
    expect(set).toHaveBeenCalledWith("notification:n1:options", { url: RELEASE_NOTES_PAGE });
  });

  it("卸载页与更新日志共用同一产品页", () => {
    expect(UNINSTALL_PAGE.startsWith("https://latentbyte.com/products/lbcat?")).toBe(true);
  });
});
