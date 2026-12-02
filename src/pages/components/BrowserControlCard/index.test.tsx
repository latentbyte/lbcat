import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Identity from "@App/pkg/browser-control/identity";
import BrowserControlCard from "./index";

vi.mock("@App/pkg/browser-control/identity", async (importOriginal) => ({
  ...(await importOriginal<typeof Identity>()),
  getBrowserControlIdentityOverride: vi.fn(async () => ({})),
  detectBrowserControlIdentity: vi.fn(async () => ({ browserName: "zen", appName: "Zen" })),
}));

describe("弹出页浏览器控制卡片", () => {
  afterEach(() => {
    cleanup();
  });

  it("显示 shim 报告的浏览器而非 UA 猜测", async () => {
    const { findByText } = render(<BrowserControlCard />);
    expect(await findByText("Browser: zen (Zen)")).toBeInTheDocument();
  });
});
