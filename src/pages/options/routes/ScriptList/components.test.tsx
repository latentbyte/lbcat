import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { initLanguage, t } from "@App/locales/locales";
import type { ScriptLoading } from "@App/pages/store/features/script";
import { SourceCell } from "./components";

describe("脚本列表的来源标签", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });
  afterEach(cleanup);

  it.each([
    ["地址含单独的百分号", { origin: "https://example.com/100%.user.js" }],
    ["地址使用非 UTF-8 编码", { origin: "https://example.com/%C4%E3.user.js" }],
    ["订阅地址含单独的百分号", { subscribeUrl: "https://example.com/100%.user.sub.js" }],
  ])("%s时仍应正常显示", (_, source) => {
    render(<SourceCell item={source as ScriptLoading} t={t as any} />);
    expect(screen.getByText(/link|subscri/i)).toBeInTheDocument();
  });
});
