import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { initLanguage } from "@App/locales/locales";
import { scriptClient, subscribeClient } from "@App/pages/store/features/script";
import { parseMetadata, prepareScriptByCode } from "@App/pkg/utils/script";
import { ScriptCodeDAO, ScriptDAO } from "@App/app/repo/scripts";
import type * as Utils from "@App/pkg/utils/utils";
import App from "./App";

const mocks = vi.hoisted(() => ({
  code: "",
  userScriptsAvailable: true,
  firefox: false,
  closeWindow: vi.fn(),
}));

vi.mock("../components/CodeEditor", () => ({ default: () => null }));
vi.mock("./utils", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  closeWindow: mocks.closeWindow,
  startKeepAlive: vi.fn(),
}));
vi.mock("@App/pkg/utils/scriptInstall", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getTempCode: async () => mocks.code,
}));
vi.mock("@App/pkg/utils/utils", async (importOriginal) => {
  const original = await importOriginal<typeof Utils>();
  return {
    ...original,
    checkUserScriptsAvailable: async () => mocks.userScriptsAvailable,
    isPermissionOk: async () => !mocks.firefox || mocks.userScriptsAvailable,
    getBrowserType: () => ({
      firefox: mocks.firefox ? 1 : 0,
      webkit: 0,
      chrome: mocks.firefox ? 0 : original.BrowserType.Chrome | original.BrowserType.guardedByAllowScript,
      unknown: 0,
      chromeVersion: 150,
      device: 0,
    }),
  };
});

const UUID = "7d1c5b0e-6a55-4a8e-9f43-3a1f0f6f2b11";
const URL = "https://example.com/hello.user.js";

const scriptCode = (extraMeta: string[] = []) =>
  [
    "// ==UserScript==",
    "// @name         Hello Banner",
    "// @namespace    install-page-test",
    "// @version      1.0",
    "// @match        https://example.com/*",
    ...extraMeta,
    "// ==/UserScript==",
  ].join("\n");

const openInstallPage = (extraMeta: string[] = []) => openPage(scriptCode(extraMeta), false);

const openSubscribePage = () =>
  openPage(
    [
      "// ==UserSubscribe==",
      "// @name         Hello Subscribe",
      "// @namespace    install-page-test",
      "// @version      1.0",
      "// @scriptUrl    https://example.com/hello.user.js",
      "// ==/UserSubscribe==",
    ].join("\n"),
    true
  );

const openPage = (code: string, userSubscribe: boolean) => {
  mocks.code = code;
  const metadata = parseMetadata(mocks.code)!;
  vi.spyOn(scriptClient, "getInstallInfo").mockResolvedValue([
    false,
    { url: URL, code: "", uuid: UUID, userSubscribe, metadata, source: "user" },
    {},
  ] as never);
  render(
    <MemoryRouter initialEntries={[`/?uuid=${UUID}`]}>
      <App />
    </MemoryRouter>
  );
};

const clickInstall = async () => fireEvent.click(await screen.findByRole("button", { name: "Install Script" }));

describe("安装页首次安装脚本", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });
  beforeEach(() => {
    mocks.userScriptsAvailable = true;
    mocks.firefox = false;
    mocks.closeWindow.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("点击一次安装只应安装一次，并在成功后关闭页面", { timeout: 10_000 }, async () => {
    const install = vi.spyOn(scriptClient, "install").mockResolvedValue({} as never);
    openInstallPage();
    await clickInstall();
    await waitFor(() => expect(mocks.closeWindow).toHaveBeenCalled(), { timeout: 3_000 });
    expect(install).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Allow User Scripts/)).toBeNull();
  });

  it("选择不再检查更新时，应以关闭更新检查的状态安装一次", { timeout: 10_000 }, async () => {
    const install = vi.spyOn(scriptClient, "install").mockResolvedValue({} as never);
    openInstallPage();
    const main = await screen.findByRole("button", { name: "Install Script" });
    fireEvent.mouseEnter(main.nextElementSibling!);
    fireEvent.click(await screen.findByText(/no more update|not update|disable update/i));
    // 等页面关闭后再结束，避免关闭定时器落到后面的用例
    await waitFor(() => expect(mocks.closeWindow).toHaveBeenCalled(), { timeout: 3_000 });
    expect(install).toHaveBeenCalledTimes(1);
    expect(install.mock.calls[0][0].script.checkUpdate).toBe(false);
  });

  it("脚本没有作者时不应显示作者行", { timeout: 10_000 }, async () => {
    openInstallPage();
    await screen.findByText(/^Source: /);
    expect(screen.queryByText(/^Author/)).toBeNull();
  });

  it("脚本有作者时应显示作者", { timeout: 10_000 }, async () => {
    openInstallPage(["// @author       Ada"]);
    expect(await screen.findByText("Author: Ada")).toBeInTheDocument();
  });

  it("浏览器未允许用户脚本时，安装后应保留页面并说明如何启用", { timeout: 10_000 }, async () => {
    mocks.userScriptsAvailable = false;
    vi.spyOn(scriptClient, "install").mockResolvedValue({} as never);
    openInstallPage();
    await clickInstall();
    expect(await screen.findByText(/'Allow User Scripts' is currently not enabled/)).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(mocks.closeWindow).not.toHaveBeenCalled();
  });

  it("浏览器未允许用户脚本时，再次安装已有脚本也应保留页面并说明如何启用", { timeout: 10_000 }, async () => {
    mocks.userScriptsAvailable = false;
    vi.spyOn(scriptClient, "install").mockResolvedValue({} as never);
    mocks.code = scriptCode();
    const { script } = await prepareScriptByCode(mocks.code, URL, UUID);
    await new ScriptDAO().save(script);
    await new ScriptCodeDAO().save({ uuid: UUID, code: mocks.code });
    openInstallPage();
    fireEvent.click(await screen.findByRole("button", { name: /^(Update|Reinstall) Script$/ }));
    expect(await screen.findByText(/'Allow User Scripts' is currently not enabled/)).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(mocks.closeWindow).not.toHaveBeenCalled();
    await new ScriptDAO().delete(UUID);
  });

  it("Firefox 未授予用户脚本权限时，应说明并可直接请求权限，授予后提示消失", { timeout: 10_000 }, async () => {
    mocks.userScriptsAvailable = false;
    mocks.firefox = true;
    vi.spyOn(scriptClient, "install").mockResolvedValue({} as never);
    const request = vi.fn((_: unknown, callback: (granted: boolean) => void) => {
      mocks.userScriptsAvailable = true;
      callback(true);
    });
    const original = chrome;
    onTestFinished(() => void vi.stubGlobal("chrome", original));
    vi.stubGlobal("chrome", {
      ...chrome,
      permissions: { request },
      runtime: { ...chrome.runtime, sendMessage: (_: unknown, callback: (resp: boolean) => void) => callback(true) },
    });
    openInstallPage();
    await clickInstall();
    expect(await screen.findByText(/does not have permission to run userscripts/)).toBeInTheDocument();
    expect(screen.queryByText(/Developer mode/)).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /Request Permission/ }));
    await waitFor(() => expect(screen.queryByText(/does not have permission to run userscripts/)).toBeNull());
    expect(request).toHaveBeenCalledWith({ permissions: ["userScripts"] }, expect.any(Function));
    expect(mocks.closeWindow).not.toHaveBeenCalled();
  });

  it("浏览器未允许用户脚本时，安装订阅后也应保留页面并说明如何启用", { timeout: 10_000 }, async () => {
    mocks.userScriptsAvailable = false;
    const install = vi.spyOn(subscribeClient, "install").mockResolvedValue({} as never);
    openSubscribePage();
    fireEvent.click(await screen.findByRole("button", { name: "Install Subscribe" }));
    expect(await screen.findByText(/'Allow User Scripts' is currently not enabled/)).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(install).toHaveBeenCalledTimes(1);
    expect(mocks.closeWindow).not.toHaveBeenCalled();
  });

  it("浏览器已允许用户脚本时，安装订阅后应照常关闭", { timeout: 10_000 }, async () => {
    vi.spyOn(subscribeClient, "install").mockResolvedValue({} as never);
    openSubscribePage();
    fireEvent.click(await screen.findByRole("button", { name: "Install Subscribe" }));
    await waitFor(() => expect(mocks.closeWindow).toHaveBeenCalled(), { timeout: 3_000 });
  });

  it("后台脚本不依赖用户脚本权限，安装后应照常关闭", { timeout: 10_000 }, async () => {
    mocks.userScriptsAvailable = false;
    vi.spyOn(scriptClient, "install").mockResolvedValue({} as never);
    openInstallPage(["// @background"]);
    await clickInstall();
    await waitFor(() => expect(mocks.closeWindow).toHaveBeenCalled(), { timeout: 3_000 });
  });
});
