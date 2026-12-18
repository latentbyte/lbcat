import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import i18n from "i18next";
import { initLanguage } from "@App/locales/locales";
import { USAGE_OPT_IN_KEY } from "@Packages/native-usage";
import UsageCard from "./index";

describe("选项页使用计数卡片", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });

  beforeEach(async () => {
    await chrome.storage.local.remove(USAGE_OPT_IN_KEY);
  });

  afterEach(async () => {
    cleanup();
    await chrome.storage.local.remove(USAGE_OPT_IN_KEY);
    await i18n.changeLanguage("en-US");
  });

  it("开关打开和关闭使用计数 opt-in", async () => {
    render(<UsageCard />);
    const toggle = await screen.findByRole("switch", { name: "Share anonymous usage counts" });
    expect(toggle).toHaveAttribute("aria-checked", "false");

    fireEvent.click(toggle);
    await waitFor(async () => {
      expect((await chrome.storage.local.get(USAGE_OPT_IN_KEY))[USAGE_OPT_IN_KEY]).toBe(true);
      expect(toggle).toHaveAttribute("aria-checked", "true");
      expect(toggle).not.toHaveClass("arco-switch-loading");
    });

    fireEvent.click(toggle);
    await waitFor(async () => {
      expect((await chrome.storage.local.get(USAGE_OPT_IN_KEY))[USAGE_OPT_IN_KEY]).toBe(false);
      expect(toggle).toHaveAttribute("aria-checked", "false");
      expect(toggle).not.toHaveClass("arco-switch-loading");
    });
  });
});
