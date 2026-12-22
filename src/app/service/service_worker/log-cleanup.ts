import type { SystemConfig } from "@App/pkg/config/config";
import { LoggerDAO } from "@App/app/repo/logger";

const DAY_MS = 24 * 60 * 60 * 1000;

// 按日志页设置的保留天数删除旧日志；未设置有效天数时不清理
export async function cleanupExpiredLogs(
  systemConfig: Pick<SystemConfig, "getLogCleanCycle">,
  dao: Pick<LoggerDAO, "deleteBefore"> = new LoggerDAO()
) {
  const days = await systemConfig.getLogCleanCycle();
  if (!(days > 0)) return;
  await dao.deleteBefore(Date.now() - days * DAY_MS);
}

export function scheduleLogCleanup() {
  // 先 get 再 create，避免 service worker 每次启动都重置倒计时
  chrome.alarms.get("cleanupLogs", (alarm) => {
    const lastError = chrome.runtime.lastError;
    if (lastError) {
      console.error("chrome.runtime.lastError in chrome.alarms.get:", lastError);
    }
    if (alarm) return;
    chrome.alarms.create("cleanupLogs", { delayInMinutes: 1, periodInMinutes: 12 * 60 }, () => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        console.error("chrome.runtime.lastError in chrome.alarms.create:", lastError);
      }
    });
  });
}
