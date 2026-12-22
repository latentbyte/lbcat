import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initLanguage } from "@App/locales/locales";
import type { Script } from "@App/app/repo/scripts";
import { ScriptDAO, SCRIPT_STATUS_ENABLE, SCRIPT_TYPE_NORMAL } from "@App/app/repo/scripts";
import { getCombinedMeta, selfMetadataUpdate } from "@App/app/service/service_worker/utils";
import { isEarlyStartScript } from "@App/app/service/content/utils";
import { scriptClient } from "@App/pages/store/features/script";
import ScriptSetting from "./index";

vi.mock("./Match", () => ({ default: () => null }));
vi.mock("./Permission", () => ({ default: () => null }));

const pickRunAt = async (current: string, next: string) => {
  fireEvent.click(await screen.findByText(current, { selector: ".arco-select-view-value" }));
  fireEvent.click(await screen.findByText(next, { selector: ".arco-select-option" }));
};

describe("脚本设置的运行时机", () => {
  const dao = new ScriptDAO();
  let updates: Promise<unknown>[];

  const open = async (metadata: Script["metadata"]) => {
    const script = {
      uuid: "setting-test",
      name: "setting-test",
      namespace: "tests",
      type: SCRIPT_TYPE_NORMAL,
      status: SCRIPT_STATUS_ENABLE,
      metadata,
    } as Script;
    await dao.save(script);
    render(<ScriptSetting script={script} visible onOk={() => {}} onCancel={() => {}} />);
  };
  const effective = async () => {
    await waitFor(() => expect(updates).toHaveLength(2));
    await Promise.all(updates);
    const saved = (await dao.get("setting-test"))!;
    return getCombinedMeta(saved.metadata, saved.selfMetadata || {});
  };

  beforeAll(() => {
    initLanguage("en-US");
    // Descriptions 的响应式栅格依赖 matchMedia，jsdom 没有
    window.matchMedia ??= ((media: string) => ({
      media,
      matches: false,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
  });
  beforeEach(async () => {
    await chrome.storage.local.clear();
    updates = [];
    // 与后台 updateMetadata 相同：先读整份脚本，再写回整份 selfMetadata
    vi.spyOn(scriptClient, "updateMetadata").mockImplementation((uuid, key, value) => {
      const update = (async () => {
        const script = (await dao.get(uuid))!;
        await dao.update(uuid, selfMetadataUpdate(script, key, value && new Set(value)));
      })();
      updates.push(update);
      return update;
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("选择 early-start 应同时保存 early-start 与 run-at", { timeout: 10_000 }, async () => {
    await open({ name: ["t"], "run-at": ["document-end"] });
    await pickRunAt("document-end", "early-start");
    expect(isEarlyStartScript(await effective())).toBe(true);
  });

  it("自带 early-start 的脚本应能改为 document-start，并可恢复默认", { timeout: 10_000 }, async () => {
    await open({ name: ["t"], "run-at": ["document-start"], "early-start": [""] });
    await pickRunAt("early-start", "document-start");
    const metadata = await effective();
    expect(metadata["run-at"]).toEqual(["document-start"]);
    expect(isEarlyStartScript(metadata)).toBe(false);

    updates = [];
    await pickRunAt("document-start", "default");
    expect(isEarlyStartScript(await effective())).toBe(true);
  });
});
