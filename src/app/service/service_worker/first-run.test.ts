import { afterEach, describe, expect, it, vi } from "vitest";
import { FIRST_RUN_PAGE, openFirstRunPageOnInstall } from "./first-run";

function stubChrome() {
  const create = vi.fn((_props: chrome.tabs.CreateProperties, callback?: () => void) => callback?.());
  const getURL = vi.fn((path: string) => `chrome-extension://lbcat${path}`);
  vi.stubGlobal("chrome", { tabs: { create }, runtime: { getURL, lastError: undefined } });
  return { create, getURL };
}

describe("首次安装打开的页面", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("全新安装时在新标签页打开选项页，由其首次引导先介绍 Agent 设置", () => {
    const { create, getURL } = stubChrome();
    openFirstRunPageOnInstall({ reason: "install" } as chrome.runtime.InstalledDetails);

    expect(getURL).toHaveBeenCalledWith(FIRST_RUN_PAGE);
    expect(create).toHaveBeenCalledWith({ url: "chrome-extension://lbcat/src/options.html" }, expect.any(Function));
  });

  it.each(["update", "chrome_update", "shared_module_update"])("%s 时不打开页面", (reason) => {
    const { create } = stubChrome();
    openFirstRunPageOnInstall({ reason } as chrome.runtime.InstalledDetails);

    expect(create).not.toHaveBeenCalled();
  });
});
