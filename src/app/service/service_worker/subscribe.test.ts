import { initTestEnv } from "@Tests/utils";
import type { Group } from "@Packages/message/server";
import type { IMessageQueue } from "@Packages/message/message_queue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubscribeDAO, SubscribeStatusType, type Subscribe } from "@App/app/repo/subscribe";
import type { ScriptService } from "./script";
import { SubscribeService } from "./subscribe";

initTestEnv();

describe("订阅检查更新", () => {
  const url = "https://sub.test/a.user.sub.js";
  let service: SubscribeService;

  beforeEach(async () => {
    await chrome.storage.local.clear();
    const dao = new SubscribeDAO();
    await dao.save({
      url,
      name: "sub",
      code: "",
      author: "",
      scripts: {},
      metadata: { version: ["1.0"] },
      status: SubscribeStatusType.enable,
      createtime: 1,
      checktime: 1,
    } as Subscribe);
    service = new SubscribeService({} as Group, {} as IMessageQueue, {} as ScriptService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("手动检查无法访问订阅地址时应报错，而不是当作已是最新", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("Not Found", { status: 404 }));
    await expect(service.requestCheckUpdate(url)).rejects.toThrow("fetch script info failed");
  });

  it("版本未变时应报告没有更新", async () => {
    const code = "// ==UserSubscribe==\n// @name sub\n// @namespace tests\n// @version 1.0\n// ==/UserSubscribe==";
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(code, { headers: { "content-type": "text/plain" } })
    );
    expect(await service.requestCheckUpdate(url)).toBeFalsy();
  });
});
