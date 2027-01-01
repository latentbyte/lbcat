import { afterEach, describe, expect, it, vi } from "vitest";
import { formatUrl } from "./MainLayout";

describe("formatUrl", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("scriptcat.org 脚本页网络失败时应返回失败原因而不是抛出错误", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(formatUrl("https://scriptcat.org/script-show-page/123")).resolves.toEqual({
      success: false,
      msg: "Failed to fetch",
    });
  });

  it("scriptcat.org 脚本页接口返回错误状态时应返回 HTTP 状态", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("error", { status: 502 })));
    await expect(formatUrl("https://scriptcat.org/script-show-page/123")).resolves.toEqual({
      success: false,
      msg: "HTTP 502",
    });
  });

  it("scriptcat.org 脚本页接口返回错误状态且带有原因时应返回站点的原因", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 1, msg: "script not found" }), { status: 404 }))
    );
    await expect(formatUrl("https://scriptcat.org/script-show-page/123")).resolves.toEqual({
      success: false,
      msg: "script not found",
    });
  });
});
