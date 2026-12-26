import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { initLanguage } from "@App/locales/locales";
import { scriptClient } from "@App/pages/store/features/script";
import { parseMetadata } from "@App/pkg/utils/script";
import App from "./App";

const mocks = vi.hoisted(() => ({
  code: "",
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
const UUID = "7d1c5b0e-6a55-4a8e-9f43-3a1f0f6f2b11";
const URL = "https://example.com/hello.user.js";

const openInstallPage = (extraMeta: string[] = []) => {
  mocks.code = [
    "// ==UserScript==",
    "// @name         Hello Banner",
    "// @namespace    install-page-test",
    "// @version      1.0",
    "// @match        https://example.com/*",
    ...extraMeta,
    "// ==/UserScript==",
  ].join("\n");
  const metadata = parseMetadata(mocks.code)!;
  vi.spyOn(scriptClient, "getInstallInfo").mockResolvedValue([
    false,
    { url: URL, code: "", uuid: UUID, userSubscribe: false, metadata, source: "user" },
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
  });

  it("选择不再检查更新时，应以关闭更新检查的状态安装一次", { timeout: 10_000 }, async () => {
    const install = vi.spyOn(scriptClient, "install").mockResolvedValue({} as never);
    openInstallPage();
    const main = await screen.findByRole("button", { name: "Install Script" });
    fireEvent.mouseEnter(main.nextElementSibling!);
    fireEvent.click(await screen.findByText(/no more update|not update|disable update/i));
    await waitFor(() => expect(install).toHaveBeenCalledTimes(1));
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
});
