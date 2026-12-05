import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { initLanguage } from "@App/locales/locales";
import type { TabAccessView } from "@App/pkg/browser-control/agent-window";
import AgentAccessCard from "./index";

vi.mock("@App/pkg/utils/utils", () => ({
  getCurrentTab: vi.fn(async () => ({ id: 116, title: "Create app", url: "https://example.com/apps/new" })),
}));
vi.mock("@App/pkg/browser-control/identity", () => ({
  resolveBrowserControlIdentity: vi.fn(async () => ({ browserName: "zen", appName: "Zen" })),
}));

describe("弹出页代理访问卡片的复制按钮", () => {
  let view: TabAccessView;
  let domainBlock: { host: string; at: number } | undefined;
  const sent: Array<Record<string, unknown>> = [];
  const writeText = vi.fn(async (_text: string) => {});

  beforeAll(() => {
    initLanguage("en-US");
  });

  beforeEach(() => {
    sent.length = 0;
    writeText.mockClear();
    view = { tabId: 116, inAgentWindow: false, sessions: [] };
    domainBlock = undefined;
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    vi.spyOn(chrome.runtime, "sendMessage").mockImplementation(((message: Record<string, unknown>, callback: any) => {
      sent.push(message);
      if (message.action === "handoff") {
        view = { ...view, grant: view.grant ?? { mode: "all" } };
        return callback({ ok: true, data: view, sessionId: "ab12cd34" });
      }
      if (message.action === "domainGrant" || message.action === "domainAllowOnce") domainBlock = undefined;
      callback({ ok: true, data: view, domainBlock });
    }) as any);
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    await i18n.changeLanguage("en-US");
  });

  it("未授权的标签点击后应授权并复制说明", async () => {
    const { findByText } = render(<AgentAccessCard />);
    fireEvent.click(await findByText("Allow and copy for agent"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(sent.find((message) => message.action === "handoff")).toMatchObject({ tabId: 116 });
    expect(writeText.mock.calls[0][0]).toContain("Tab ID: 116");
    expect(writeText.mock.calls[0][0]).toContain("bctl --session zen:ab12cd34 page content 116");
    await findByText("Copied");
    await findByText("Copy for agent");
  });

  it("已授权的标签显示复制按钮并复制任务句柄", async () => {
    view = { ...view, grant: { mode: "all" } };
    const { findByText } = render(<AgentAccessCard />);
    fireEvent.click(await findByText("Copy for agent"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain("zen:ab12cd34");
  });

  it("标签被域名规则拦截时显示放行提示，授予后提示消失", async () => {
    domainBlock = { host: "mail.google.com", at: 1 };
    const { findByText, queryByText } = render(<AgentAccessCard />);
    expect(await findByText("Blocked: mail.google.com")).toBeInTheDocument();
    await findByText("Allow once");
    fireEvent.click(await findByText("Grant this tab"));

    await waitFor(() => expect(queryByText("Blocked: mail.google.com")).not.toBeInTheDocument());
    expect(sent.at(-1)).toEqual({ type: "browserControl.TAB_ACCESS", action: "domainGrant", tabId: 116, at: 1 });
  });

  it("没有拦截记录时不显示放行提示", async () => {
    const { findByText, queryByText } = render(<AgentAccessCard />);
    await findByText("Allow and copy for agent");
    expect(queryByText("Allow once")).not.toBeInTheDocument();
  });

  it("按界面语言显示代理访问卡片", async () => {
    await i18n.changeLanguage("ja-JP");
    const { findByText, getByText } = render(<AgentAccessCard />);
    expect(await findByText("許可してエージェント用にコピー")).toBeInTheDocument();
    expect(getByText("このタブを使用しているエージェントはありません")).toBeInTheDocument();
  });
});
