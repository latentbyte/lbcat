import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initLanguage } from "@App/locales/locales";
import { subscribeClient } from "@App/pages/store/features/script";
import { SubscribeStatusType } from "@App/app/repo/subscribe";
import SubscribeList from "./SubscribeList";

const { subscribes } = vi.hoisted(() => ({ subscribes: { value: [] as unknown[] } }));
vi.mock("@App/app/repo/subscribe", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  SubscribeDAO: class {
    all = async () => subscribes.value;
  },
}));

const subscribe = (name: string, url: string) => ({
  name,
  url,
  metadata: {},
  status: SubscribeStatusType.disable,
  createtime: 1,
  updatetime: 1,
});

describe("订阅列表", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });
  beforeEach(() => {
    subscribes.value = [
      subscribe("Zebra", "https://example.com/z.user.sub.js"),
      subscribe("Apple", "https://example.com/a.user.sub.js"),
    ];
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const rowOf = (name: string) => screen.getByText(name).closest("tr")!;
  const switchOf = (name: string) => rowOf(name).querySelector('[role="switch"]')!;

  it("排序后切换开关，应更新被点击的订阅", { timeout: 10_000 }, async () => {
    const enable = vi.spyOn(subscribeClient, "enable").mockResolvedValue(undefined as never);
    render(<SubscribeList />);
    await waitFor(() => rowOf("Zebra"));
    fireEvent.click(screen.getByText("Name"));
    await waitFor(() =>
      expect(rowOf("Apple").compareDocumentPosition(rowOf("Zebra"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    );
    fireEvent.click(switchOf("Apple"));
    expect(enable).toHaveBeenCalledWith("https://example.com/a.user.sub.js", true);
    await waitFor(() => expect(switchOf("Apple")).toHaveAttribute("aria-checked", "true"));
    expect(switchOf("Zebra")).toHaveAttribute("aria-checked", "false");
  });

  it("订阅地址含单独的百分号时仍应显示列表", { timeout: 10_000 }, async () => {
    subscribes.value = [subscribe("Percent", "https://example.com/100%.user.sub.js")];
    render(<SubscribeList />);
    await waitFor(() => rowOf("Percent"));
  });
});
