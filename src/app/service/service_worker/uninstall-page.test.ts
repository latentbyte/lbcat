import { describe, expect, it, vi } from "vitest";
import { setUninstallPage, UNINSTALL_PAGE } from "./uninstall-page";

describe("卸载后打开的页面", () => {
  it("指向 LBcat 产品页并标记来源为卸载", () => {
    const url = new URL(UNINSTALL_PAGE);
    expect(url.origin + url.pathname).toBe("https://latentbyte.com/products/lbcat");
    expect(url.searchParams.get("from")).toBe("uninstall");
  });

  it("设置为扩展的卸载网址", () => {
    const setUninstallURL = vi.fn((_url: string, callback?: () => void) => callback?.());
    const runtime = chrome.runtime as unknown as Record<string, unknown>;
    runtime.setUninstallURL = setUninstallURL;
    try {
      setUninstallPage();
    } finally {
      delete runtime.setUninstallURL;
    }
    expect(setUninstallURL).toHaveBeenCalledWith(UNINSTALL_PAGE, expect.any(Function));
  });
});
