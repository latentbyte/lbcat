import { afterEach, describe, expect, it, vi } from "vitest";
import LoggerCore from "@App/app/logger/core";
import { GM_xmlhttpRequest } from "./gm_xhr";

describe("GM_xmlhttpRequest", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("失败日志应带上脚本名称和 uuid", async () => {
    const write = vi.spyOn(LoggerCore.getInstance().writer, "write");
    let onMessage: ((msg: any) => void) | undefined;
    const connect = vi.fn(async () => ({
      onMessage(callback: (msg: any) => void) {
        onMessage = callback;
      },
      onDisconnect() {},
      sendMessage() {},
      disconnect() {},
    }));
    const onerror = vi.fn();
    GM_xmlhttpRequest(
      {
        isInvalidContext: () => false,
        scriptRes: { uuid: "u1", name: "Bad Rule Script" },
        connect,
      } as never,
      { url: "https://example.com/data", onerror },
      false
    );
    await vi.waitFor(() => expect(onMessage).toBeDefined());
    onMessage!({ code: -1, message: "updateSessionRules: regex too large" });
    await vi.waitFor(() => expect(onerror).toHaveBeenCalled());
    expect(write).toHaveBeenCalledWith(
      "error",
      "GM_xmlhttpRequest error",
      expect.objectContaining({ uuid: "u1", name: "Bad Rule Script", code: -1 })
    );
  });
});
