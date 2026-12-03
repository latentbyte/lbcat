import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { initLanguage } from "@App/locales/locales";
import type * as Identity from "@App/pkg/browser-control/identity";
import BrowserControlCard from "./index";

vi.mock("@App/pkg/browser-control/identity", async (importOriginal) => ({
  ...(await importOriginal<typeof Identity>()),
  getBrowserControlIdentityOverride: vi.fn(async () => ({})),
  detectBrowserControlIdentity: vi.fn(async () => ({ browserName: "zen", appName: "Zen" })),
}));

describe("弹出页浏览器控制卡片", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage("en-US");
  });

  it("显示 shim 报告的浏览器而非 UA 猜测", async () => {
    const { findByText } = render(<BrowserControlCard />);
    expect(await findByText("Browser: zen (Zen)")).toBeInTheDocument();
  });

  it("按界面语言显示浏览器与编辑按钮", async () => {
    await i18n.changeLanguage("de-DE");
    const { findByText, getByRole } = render(<BrowserControlCard />);
    expect(await findByText("Browser: zen (Zen)")).toBeInTheDocument();
    expect(getByRole("button", { name: "Bearbeiten" })).toBeInTheDocument();
  });
});
