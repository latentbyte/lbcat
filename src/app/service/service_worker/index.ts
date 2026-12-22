import { type Server } from "@Packages/message/server";
import { type IMessageQueue } from "@Packages/message/message_queue";
import { ScriptService } from "./script";
import { ResourceService } from "./resource";
import { ValueService } from "./value";
import { RuntimeService } from "./runtime";
import type { ExtensionMessage } from "@Packages/message/extension_message";
import { type IOffscreenSend } from "@Packages/message/types";
import { PopupService } from "./popup";
import { SystemConfig } from "@App/pkg/config/config";
import { SynchronizeService } from "./synchronize";
import { SubscribeService } from "./subscribe";
import { ScriptDAO } from "@App/app/repo/scripts";
import { SystemService } from "./system";
import { type Logger, LoggerDAO } from "@App/app/repo/logger";
import { initLocales, initLocalesPromise } from "@App/locales/locales";
import { onTabRemoved, onUrlNavigated, setOnUserActionDomainChanged } from "./url_monitor";
import { LocalStorageDAO } from "@App/app/repo/localStorage";
import { FaviconDAO } from "@App/app/repo/favicon";
import { onRegularUpdateCheckAlarm } from "./regular_updatecheck";
import { cacheInstance } from "@App/app/cache";
import { initNativeMessaging } from "./native-messaging";
import { initAgentTabAccess } from "./agent-tab-access";
import { initAgentGuide } from "./agent-guide";
import { AgentService } from "@App/app/service/agent/service_worker/agent";
import { extensionEnv, getExtensionUserAgentData } from "../extension/extension_env";
import { cleanupStaleTempStorageEntries } from "./temp";
import { setUninstallPage } from "./uninstall-page";
import { notifyExtensionUpdated } from "./product-page";
import { openFirstRunPageOnInstall } from "./first-run";
import { initUsage } from "./usage";
import { cleanupExpiredLogs, scheduleLogCleanup } from "./log-cleanup";

// service worker的管理器
export default class ServiceWorkerManager {
  constructor(
    private api: Server,
    private mq: IMessageQueue,
    private offscreenSend: IOffscreenSend,
    private extMessage: Pick<ExtensionMessage, "userScriptListenersAttached">
  ) {}

  logger(data: Logger) {
    // 发送日志消息
    const dao = new LoggerDAO();
    dao.save(data);
  }

  async getExtensionEnv(data: { requireUAD: boolean }) {
    const result = { ...extensionEnv };
    if (data.requireUAD) {
      result.userAgentData = await getExtensionUserAgentData();
    }
    return result;
  }

  initManager() {
    this.api.on("logger", this.logger.bind(this));
    this.api.on("getExtensionEnv", this.getExtensionEnv.bind(this));
    this.api.on("preparationOffscreen", async () => {
      // 准备好环境
      await this.offscreenSend.init();
      this.mq.emit("preparationOffscreen", {});
    });
    this.offscreenSend.init();

    const faviconDAO = new FaviconDAO();

    const scriptDAO = new ScriptDAO();
    scriptDAO.enableCache();

    const localStorageDAO = new LocalStorageDAO();

    const systemConfig = new SystemConfig(this.mq);

    initLocales(systemConfig);

    let pendingOpen = 0;
    let targetSites: string[] = [];

    const resource = new ResourceService(this.api.group("resource"), this.mq);
    resource.init();
    const value = new ValueService(this.api.group("value"), this.mq);
    const script = new ScriptService(
      systemConfig,
      this.api.group("script"),
      this.mq,
      value,
      resource,
      scriptDAO,
      (script) => runtime.prepareInstalledScript(script)
    );
    script.init();
    const runtime: RuntimeService = new RuntimeService(
      systemConfig,
      this.api.group("runtime"),
      this.offscreenSend,
      this.mq,
      value,
      script,
      resource,
      scriptDAO,
      localStorageDAO
    );
    runtime.init();
    const popup = new PopupService(this.api.group("popup"), this.mq, runtime, scriptDAO, systemConfig);
    popup.init();
    value.init(runtime, popup);
    const synchronize = new SynchronizeService(
      this.offscreenSend,
      this.api.group("synchronize"),
      script,
      value,
      resource,
      this.mq,
      systemConfig,
      scriptDAO
    );
    synchronize.init();
    const subscribe = new SubscribeService(this.api.group("subscribe"), this.mq, script);
    subscribe.init();
    const system = new SystemService(
      systemConfig,
      this.api.group("system"),
      this.offscreenSend,
      this.mq,
      scriptDAO,
      faviconDAO
    );
    system.init();
    initUsage(this.mq);
    initAgentTabAccess();
    initAgentGuide();
    initNativeMessaging(script, async () => ({
      ...(await runtime.getPageScriptStatus()),
      listeners: this.extMessage.userScriptListenersAttached(),
    }));
    const agent = new AgentService(this.api.group("agent"), this.offscreenSend, resource);
    agent.init();

    // 注入 AgentService 到 GMApi，使 Agent API 走权限验证通道
    const gmApi = runtime.getGMApi();
    if (gmApi) {
      gmApi.setAgentService(agent);
    }

    const regularScriptUpdateCheck = async () => {
      const res = await onRegularUpdateCheckAlarm(systemConfig, script, subscribe);
      if (!res?.ok) return;
      targetSites = res.targetSites;
      pendingOpen = res.checktime;
    };

    this.mq.subscribe<any>("msgUpdatePageOpened", () => {
      pendingOpen = 0;
    });

    const initTime = Date.now();
    // 定时器处理
    chrome.alarms.onAlarm.addListener((alarm) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        console.error("chrome.runtime.lastError in chrome.alarms.onAlarm:", lastError);
        // 非预期的异常API错误，停止处理
      }
      const now = Date.now();
      const isJustInit = now - initTime < 30_000; // 浏览器刚开
      const isCarryoverAlarm = alarm.scheduledTime < initTime; // Alarm排程早于SW初始化
      const needsWarmupDelay = isJustInit || isCarryoverAlarm;
      switch (alarm.name) {
        case "checkScriptUpdate":
          regularScriptUpdateCheck();
          break;
        case "cloudSync":
          // 进行一次云同步
          systemConfig.getCloudSync().then((config) => {
            synchronize.buildFileSystem(config).then((fs) => {
              synchronize.syncOnce(config, fs);
            });
          });
          break;
        case "agentTaskScheduler":
          agent.onSchedulerTick();
          break;
        case "cleanupTempStorage":
          // 避免浏览器打开时立即清除。先等tabs载入一下
          setTimeout(cleanupStaleTempStorageEntries, needsWarmupDelay ? 45_000 : 100);
          break;
        case "cleanupLogs":
          cleanupExpiredLogs(systemConfig).catch((e) => console.error("cleanup expired logs failed", e));
          break;
      }
    });
    // 清除旧版本遗留的扩展更新检查定时器
    chrome.alarms.clear("checkUpdate", () => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        console.error("chrome.runtime.lastError in chrome.alarms.clear:", lastError);
      }
    });

    // Agent 定时任务调度器 alarm（每分钟触发一次）
    chrome.alarms.get("agentTaskScheduler", (alarm) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        console.error("chrome.runtime.lastError in chrome.alarms.get:", lastError);
      }
      if (!alarm) {
        chrome.alarms.create(
          "agentTaskScheduler",
          {
            delayInMinutes: 1,
            periodInMinutes: 1,
          },
          () => {
            const lastError = chrome.runtime.lastError;
            if (lastError) {
              console.error("chrome.runtime.lastError in chrome.alarms.create:", lastError);
            }
          }
        );
      }
    });

    // 云同步
    systemConfig.watch("cloud_sync", (value) => {
      synchronize.cloudSyncConfigChange(value);
    });

    // 定期清理过期的临时安装信息
    chrome.alarms.create("cleanupTempStorage", { periodInMinutes: 30 });
    scheduleLogCleanup();

    // 一些只需启动时运行一次的任务
    cacheInstance.getOrSet("extension_initialized", () => {
      // 启动一次云同步
      systemConfig.getCloudSync().then((config) => {
        synchronize.cloudSyncConfigChange(config);
      });
      return true;
    });

    if (process.env.NODE_ENV === "production") {
      chrome.runtime.onInstalled.addListener((details) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          console.error("chrome.runtime.lastError in chrome.runtime.onInstalled:", lastError);
          // chrome.runtime.onInstalled API出错不进行后续处理
        }
        // 安装时打开一次选项页（首次引导从 Agent 设置开始），更新只弹出通知
        openFirstRunPageOnInstall(details);
        initLocalesPromise.then(() => {
          if (details.reason === "update") {
            notifyExtensionUpdated();
          }
        });

        // 同时替换旧版本设置的上游 ScriptCat 卸载页
        setUninstallPage();
      });
    }

    setOnUserActionDomainChanged(
      async (
        oldDomain: string,
        newDomain: string,
        _previousUrl: string | undefined,
        _navUrl: string,
        _tab: chrome.tabs.Tab
      ) => {
        // 已忽略后台换页
        // 在非私隐模式，正常Tab的操作下，用户的打开新Tab，或在当时Tab转至新网域时，会触发此function
        // 同一网域，SPA换页等不触发
        if (pendingOpen > 0 && targetSites.length > 0) {
          // 有更新，可弹出
          if (targetSites.includes(newDomain)) {
            // 只针对该网域的有效脚本发现「有更新」进行弹出
            // 如该网域没有任何有效脚本则忽略
            const domain = newDomain;
            const anyOpened = await script.openBatchUpdatePage({
              // https://github.com/scriptscat/scriptcat/issues/1087
              // 关于 autoclose，日后再检讨 UI/UX 设计
              q: domain ? `autoclose=30&site=${domain}` : "autoclose=30",
              dontCheckNow: true,
            });
            if (anyOpened) {
              pendingOpen = 0;
            }
          }
        }
      }
    );

    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        console.error("chrome.runtime.lastError in chrome.tabs.onUpdated:", lastError);
        // 无视错误
      }
      // 只针对状态改变及URL推送；addListener 不使用FF专有的 filter 参数
      if (changeInfo.status === "loading" || changeInfo.status === "complete" || changeInfo.url) {
        onUrlNavigated(tab);
      }
    });

    chrome.tabs.onCreated.addListener((tab) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        console.error("chrome.runtime.lastError in chrome.tabs.onCreated:", lastError);
        // 无视错误
      }
      onUrlNavigated(tab);
    });

    chrome.tabs.onRemoved.addListener((tabId) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        console.error("chrome.runtime.lastError in chrome.tabs.onRemoved:", lastError);
        // 无视错误
      }
      onTabRemoved(tabId);
    });
  }
}
