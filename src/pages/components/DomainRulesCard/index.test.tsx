import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import i18n from "i18next";
import { initLanguage } from "@App/locales/locales";
import { DOMAIN_RULES_KEY } from "@App/pkg/browser-control/domain-policy";
import DomainRulesCard from "./index";

describe("选项页域名规则卡片", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });

  beforeEach(async () => {
    await chrome.storage.local.remove(DOMAIN_RULES_KEY);
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage("en-US");
  });

  it("保存模式与规则后重新打开仍显示", async () => {
    const first = render(<DomainRulesCard />);
    const box = await first.findByLabelText("Sites");
    await waitFor(() => expect(box).not.toBeDisabled());
    fireEvent.click(first.getByText("Allowlist"));
    fireEvent.change(box, { target: { value: "localhost" } });
    fireEvent.click(first.getByRole("button", { name: "Save rules" }));
    await waitFor(async () =>
      expect((await chrome.storage.local.get(DOMAIN_RULES_KEY))[DOMAIN_RULES_KEY]).toEqual({
        mode: "allowlist",
        rules: ["localhost"],
      })
    );
    cleanup();

    const second = render(<DomainRulesCard />);
    await waitFor(() => expect(second.getByLabelText("Sites")).toHaveValue("localhost"));
    expect(second.getByRole("radio", { name: /Allowlist/ })).toBeChecked();
  });

  it("无效行列出并禁止保存，注释与空行不算错误", async () => {
    const { findByLabelText, getByRole, findByText, getByText } = render(<DomainRulesCard />);
    const box = await findByLabelText("Sites");
    await waitFor(() => expect(box).not.toBeDisabled());
    fireEvent.change(box, { target: { value: "# work\n\nmail.google.com\nnot a host" } });
    await findByText("Fix these lines before saving:");
    expect(getByText("not a host", { selector: "code" })).toBeInTheDocument();
    expect(getByRole("button", { name: "Save rules" })).toBeDisabled();

    fireEvent.change(box, { target: { value: "# work\n\nmail.google.com\n*.stripe.com" } });
    await waitFor(() => expect(getByRole("button", { name: "Save rules" })).not.toBeDisabled());
  });

  it("按界面语言显示卡片", async () => {
    await i18n.changeLanguage("ja-JP");
    const { findByText } = render(<DomainRulesCard />);
    expect(await findByText("ドメインルール")).toBeInTheDocument();
  });
});
