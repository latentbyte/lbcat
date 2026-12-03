import { describe, expect, it, vi } from "vitest";
import { FIRST_RUN_PAGE, openFirstRunPage } from "./first-run";

describe("首次安装打开的页面", () => {
  it("在新标签页打开选项页，由其首次引导先介绍 Agent 设置", () => {
    const create = vi.fn((_props: chrome.tabs.CreateProperties, callback?: () => void) => callback?.());
    const getURL = vi.fn((path: string) => `chrome-extension://lbcat${path}`);
    vi.stubGlobal("chrome", { tabs: { create }, runtime: { getURL, lastError: undefined } });
    try {
      openFirstRunPage();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(getURL).toHaveBeenCalledWith(FIRST_RUN_PAGE);
    expect(create).toHaveBeenCalledWith({ url: "chrome-extension://lbcat/src/options.html" }, expect.any(Function));
  });
});
