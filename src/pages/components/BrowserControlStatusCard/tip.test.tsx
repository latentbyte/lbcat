import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initLanguage } from "@App/locales/locales";
import chromeMock from "@Packages/chrome-extension-mock";
import { ProductTipPage } from "@App/app/const";
import { AppContext, type AppContextType } from "@App/pages/store/AppContext";
import type { NativeMessagingStatusResponse } from "../BrowserControlSetupHint";
import BrowserControlStatusCard from "./index";
import { TIP_STATE_KEY, type TipState, localDay, tipVisible, withConnectedDay } from "./tip";

const hostName = "com.latentbyte.browser_control";
const DAY1 = new Date(2026, 11, 1, 10);
const DAY1_LATER = new Date(2026, 11, 1, 22);
const DAY2 = new Date(2026, 11, 2, 9);
const DAY3 = new Date(2026, 11, 3, 9);

function stubStatus(status: NativeMessagingStatusResponse["status"]) {
  const sendMessage = vi.fn((_message: unknown, callback: (resp: NativeMessagingStatusResponse) => void) =>
    callback({ status, hostName })
  );
  vi.stubGlobal("chrome", { storage: chromeMock.storage, runtime: { sendMessage, lastError: undefined } });
}

async function storedState(): Promise<TipState | undefined> {
  return (await chromeMock.storage.local.get(TIP_STATE_KEY))[TIP_STATE_KEY] as TipState | undefined;
}

// render the card on a given day and wait until the tip state for that visit is stored
async function visit(day: Date, status: NativeMessagingStatusResponse["status"] = "connected", guideMode = false) {
  vi.setSystemTime(day);
  stubStatus(status);
  const context = { guideMode } as AppContextType;
  render(
    <AppContext.Provider value={context}>
      <BrowserControlStatusCard />
    </AppContext.Provider>
  );
  await screen.findByText(status === "connected" ? "Connected" : "Not installed");
  if (status === "connected") {
    // a third day is not recorded: only two are kept
    await waitFor(async () => {
      const days = (await storedState())?.connectedDays ?? [];
      expect(days.includes(localDay(day)) || days.length === 2).toBe(true);
    });
    await act(async () => {});
  }
}

const tipLink = () => screen.queryByRole("link", { name: "Leave a tip" });

describe("浏览器控制打赏提示", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await chromeMock.storage.local.remove(TIP_STATE_KEY);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("只记录两个不同的连接日，第二个连接日后才可见", () => {
    const empty = { connectedDays: [], done: false };
    const one = withConnectedDay(empty, "2026-12-01");
    expect(tipVisible(one)).toBe(false);
    expect(withConnectedDay(one, "2026-12-01")).toBe(one);
    const two = withConnectedDay(one, "2026-12-02");
    expect(tipVisible(two)).toBe(true);
    expect(withConnectedDay(two, "2026-12-03")).toBe(two);
    expect(tipVisible({ ...two, done: true })).toBe(false);
  });

  it("第一个连接日不显示，同一天再次打开也不显示", async () => {
    await visit(DAY1);
    expect(tipLink()).not.toBeInTheDocument();
    cleanup();

    await visit(DAY1_LATER);
    expect(tipLink()).not.toBeInTheDocument();
  });

  it("第二个连接日显示提示并链接到产品页打赏区块", async () => {
    await visit(DAY1);
    cleanup();

    await visit(DAY2);
    const link = await screen.findByRole("link", { name: "Leave a tip" });
    expect(link).toHaveAttribute("href", ProductTipPage);
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("关闭后永久隐藏", async () => {
    await visit(DAY1);
    cleanup();
    await visit(DAY2);
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(tipLink()).not.toBeInTheDocument();
    await waitFor(async () => expect((await storedState())?.done).toBe(true));
    cleanup();

    await visit(DAY3);
    expect(tipLink()).not.toBeInTheDocument();
  });

  it("点击链接后永久隐藏", async () => {
    await visit(DAY1);
    cleanup();
    await visit(DAY2);
    fireEvent.click(await screen.findByRole("link", { name: "Leave a tip" }));
    expect(tipLink()).not.toBeInTheDocument();
    await waitFor(async () => expect((await storedState())?.done).toBe(true));
    cleanup();

    await visit(DAY3);
    expect(tipLink()).not.toBeInTheDocument();
  });

  it("未安装时不显示也不记录连接日", async () => {
    await chromeMock.storage.local.set({
      [TIP_STATE_KEY]: { connectedDays: ["2026-11-01", "2026-11-02"], done: false },
    });
    await visit(DAY2, "not_installed");
    expect(tipLink()).not.toBeInTheDocument();
    expect((await storedState())?.connectedDays).toEqual(["2026-11-01", "2026-11-02"]);
  });

  it("首次使用引导进行中不显示", async () => {
    await visit(DAY1);
    cleanup();

    await visit(DAY2, "connected", true);
    expect(tipLink()).not.toBeInTheDocument();
  });
});
