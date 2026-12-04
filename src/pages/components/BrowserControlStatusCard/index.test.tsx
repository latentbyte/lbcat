import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { initLanguage } from "@App/locales/locales";
import BrowserControlStatusCard, {
  CLI_UPGRADE_COMMAND,
  INSTALL_COMMAND,
  MIN_CLI_VERSION,
  cliNeedsUpdate,
} from "./index";
import type { NativeMessagingStatusResponse } from "../BrowserControlSetupHint";

const hostName = "com.latentbyte.browser_control";

function stubStatus(replies: Record<string, NativeMessagingStatusResponse[]>) {
  const sendMessage = vi.fn((message: { type: string }, callback: (resp: NativeMessagingStatusResponse) => void) => {
    const queue = replies[message.type];
    callback(queue.length > 1 ? queue.shift()! : queue[0]);
  });
  vi.stubGlobal("chrome", { runtime: { sendMessage, lastError: undefined } });
  return sendMessage;
}

describe("设置页浏览器控制状态卡片", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });

  afterEach(async () => {
    await i18n.changeLanguage("en-US");
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("未安装时显示状态、安装命令和重试按钮", async () => {
    stubStatus({ "nativeMessaging.GET_STATUS": [{ status: "not_installed", hostName }] });
    render(<BrowserControlStatusCard />);

    expect(await screen.findByText("Not installed")).toBeInTheDocument();
    expect(screen.getByText(INSTALL_COMMAND)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /set up agent control/i })).toHaveAttribute(
      "href",
      "https://github.com/latentbyte/lbcat#install"
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("连接中时显示连接中状态，不显示安装命令", async () => {
    stubStatus({ "nativeMessaging.GET_STATUS": [{ status: "connecting", hostName }] });
    render(<BrowserControlStatusCard />);

    expect(await screen.findByText("Connecting")).toBeInTheDocument();
    expect(screen.queryByText(INSTALL_COMMAND)).not.toBeInTheDocument();
  });

  it("已连接时显示主机名且不提供重试", async () => {
    stubStatus({ "nativeMessaging.GET_STATUS": [{ status: "connected", hostName }] });
    render(<BrowserControlStatusCard />);

    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(screen.getByText(hostName)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("已连接的守护进程低于最低版本时提示升级 CLI 并给出可复制命令", async () => {
    stubStatus({ "nativeMessaging.GET_STATUS": [{ status: "connected", hostName, daemon: { version: "4.35.6" } }] });
    render(<BrowserControlStatusCard />);

    expect(
      await screen.findByText("LBcat CLI 4.35.6 is older than this extension needs. Run this to update it:")
    ).toBeInTheDocument();
    expect(screen.getByText(CLI_UPGRADE_COMMAND)).toBeInTheDocument();
  });

  it("旧守护进程没有报告版本时按未知版本提示升级", async () => {
    stubStatus({ "nativeMessaging.GET_STATUS": [{ status: "connected", hostName, daemon: {} }] });
    render(<BrowserControlStatusCard />);

    expect(await screen.findByText(/did not report its version/)).toBeInTheDocument();
    expect(screen.getByText(CLI_UPGRADE_COMMAND)).toBeInTheDocument();
  });

  it("守护进程版本够新或尚未握手时不显示升级提示", async () => {
    stubStatus({
      "nativeMessaging.GET_STATUS": [{ status: "connected", hostName, daemon: { version: MIN_CLI_VERSION } }],
    });
    render(<BrowserControlStatusCard />);
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(screen.queryByText(CLI_UPGRADE_COMMAND)).not.toBeInTheDocument();
    cleanup();

    stubStatus({ "nativeMessaging.GET_STATUS": [{ status: "connected", hostName }] });
    render(<BrowserControlStatusCard />);
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(screen.queryByText(CLI_UPGRADE_COMMAND)).not.toBeInTheDocument();
  });

  it("按 x.y.z 比较 CLI 版本", () => {
    expect(cliNeedsUpdate("4.35.65")).toBe(true);
    expect(cliNeedsUpdate("4.35.66")).toBe(false);
    expect(cliNeedsUpdate("4.36.0")).toBe(false);
    expect(cliNeedsUpdate("10.0.0")).toBe(false);
    expect(cliNeedsUpdate(undefined)).toBe(true);
    expect(cliNeedsUpdate("dev")).toBe(true);
  });

  it("出错时显示错误详情", async () => {
    stubStatus({ "nativeMessaging.GET_STATUS": [{ status: "error", hostName, lastError: "Native host has exited." }] });
    render(<BrowserControlStatusCard />);

    expect(await screen.findByText("Error")).toBeInTheDocument();
    expect(screen.getByText(/Native host has exited/)).toBeInTheDocument();
  });

  it("点击重试会请求重连并在稍后刷新状态", async () => {
    const sendMessage = stubStatus({
      "nativeMessaging.GET_STATUS": [
        { status: "error", hostName, lastError: "Native host has exited." },
        { status: "connected", hostName },
      ],
      // 服务端先乐观地报告 connected，真正的结果稍后才到
      "nativeMessaging.RECONNECT": [{ status: "connected", hostName }],
    });
    render(<BrowserControlStatusCard />);
    const button = await screen.findByRole("button", { name: "Retry" });

    vi.useFakeTimers();
    fireEvent.click(button);
    expect(sendMessage).toHaveBeenCalledWith({ type: "nativeMessaging.RECONNECT" }, expect.any(Function));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(screen.getByText("Connecting")).toBeInTheDocument();
    expect(screen.queryByText("Connected")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    vi.useRealTimers();

    await waitFor(() => expect(screen.getByText("Connected")).toBeInTheDocument());
  });

  it("按界面语言显示状态、提示与按钮", async () => {
    await i18n.changeLanguage("zh-CN");
    stubStatus({ "nativeMessaging.GET_STATUS": [{ status: "not_installed", hostName }] });
    render(<BrowserControlStatusCard />);

    expect(await screen.findByText("未安装")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "设置 Agent 控制" })).toBeInTheDocument();
    expect(screen.getByText("在 macOS 上运行以下命令，然后重启浏览器：")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });
});
