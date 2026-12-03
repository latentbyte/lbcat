import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import BrowserControlStatusCard, { INSTALL_COMMAND } from "./index";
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
  afterEach(() => {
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
});
