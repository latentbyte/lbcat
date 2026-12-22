import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupExpiredLogs, scheduleLogCleanup } from "./log-cleanup";

describe("日志定时清理", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("应删除超过保留天数的日志", async () => {
    vi.useFakeTimers({ now: new Date("2026-01-10T00:00:00Z") });
    const deleteBefore = vi.fn(async () => 1);
    await cleanupExpiredLogs({ getLogCleanCycle: async () => 7 }, { deleteBefore } as never);
    expect(deleteBefore).toHaveBeenCalledExactlyOnceWith(Date.parse("2026-01-03T00:00:00Z"));
  });

  it.each([0, -1, NaN, null])("保留天数为 %s 时不应删除日志", async (days) => {
    const deleteBefore = vi.fn(async () => 1);
    await cleanupExpiredLogs({ getLogCleanCycle: async () => days as number }, { deleteBefore } as never);
    expect(deleteBefore).not.toHaveBeenCalled();
  });

  it.each([
    { name: "没有定时器时应创建", alarm: undefined, times: 1 },
    { name: "已有定时器时不应重置", alarm: { name: "cleanupLogs" }, times: 0 },
  ])("$name", ({ alarm, times }) => {
    const create = vi.fn();
    vi.stubGlobal("chrome", {
      runtime: {},
      alarms: { get: (_: string, callback: (alarm: unknown) => void) => callback(alarm), create },
    });
    scheduleLogCleanup();
    expect(create).toHaveBeenCalledTimes(times);
  });
});
