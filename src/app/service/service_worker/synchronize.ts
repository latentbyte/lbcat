import LoggerCore from "@App/app/logger/core";
import Logger from "@App/app/logger/logger";
import type { Resource } from "@App/app/repo/resource";
import {
  type Script,
  SCRIPT_STATUS_DISABLE,
  SCRIPT_STATUS_ENABLE,
  type ScriptDAO,
  type ScriptCodeDAO,
} from "@App/app/repo/scripts";
import BackupExport from "@App/pkg/backup/export";
import type {
  BackupData,
  ResourceBackup,
  ScriptBackupData,
  ScriptOptions,
  SubscribeBackupData,
  ValueStorage,
} from "@App/pkg/backup/struct";
import { SubscribeDAO, SubscribeStatusType } from "@App/app/repo/subscribe";
import type { FileInfo } from "@Packages/filesystem/filesystem";
import type FileSystem from "@Packages/filesystem/filesystem";
import ZipFileSystem from "@Packages/filesystem/zip/zip";
import FileSystemFactory, { type FileSystemType } from "@Packages/filesystem/factory";
import { GetNetDiskLoginTime, netDiskTypeMap } from "@Packages/filesystem/auth";
import { isWarpTokenError } from "@Packages/filesystem/error";
import type { Group } from "@Packages/message/server";
import type { MessageSend } from "@Packages/message/types";
import { type IMessageQueue } from "@Packages/message/message_queue";
import { createJSZip } from "@App/pkg/utils/jszip-x";
import { type ValueService } from "./value";
import { type ResourceService } from "./resource";
import { createObjectURL } from "../offscreen/client";
import { type CloudSyncConfig, type SystemConfig } from "@App/pkg/config/config";
import type { TDeleteScript, TInstallScript, TInstallScriptParams } from "../queue";
import { errorMsg, makeBlobURL } from "@App/pkg/utils/utils";
import { t } from "i18next";
import ChromeStorage from "@App/pkg/config/chrome_storage";
import { type ScriptService } from "./script";
import { prepareScriptByCode } from "@App/pkg/utils/script";
import { ExtVersion } from "@App/app/const";
import { dayFormat } from "@App/pkg/utils/day_format";
import i18n, { i18nName } from "@App/locales/locales";
import { InfoNotification } from "./utils";
import { stackAsyncTask } from "@App/pkg/utils/async_queue";
import { md5OfText } from "@App/pkg/utils/crypto";
import { startDownload } from "./download";

// type SynchronizeTarget = "local";

type SyncFiles = {
  script: FileInfo;
  meta: FileInfo;
};

type SyncMeta = {
  uuid: string;
  origin?: string; // 脚本来源
  downloadUrl?: string;
  checkUpdateUrl?: string;
  isDeleted?: boolean;
};

type ScriptcatSync = {
  version: string; // 脚本猫版本
  status: {
    scripts: {
      [key: string]: ScriptcatSyncStatus | undefined;
    };
  };
};

type ScriptcatSyncStatus = {
  enable: boolean;
  sort: number;
  updatetime: number; // 更新时间
};

type PushScriptParam = TInstallScriptParams & Partial<Pick<Script, "createtime" | "updatetime">>;

type FileDigestMap = {
  [key: string]: string;
};

// 上次上传或拉取成功时的脚本代码，用于判断本机、云端各自是否改过代码
type SyncedCode = {
  cloud?: string; // 所属云端，换用其他云端后记录作废
  md5: { [uuid: string]: string | undefined }; // 空字符串表示两边不同且没有共同版本
  uploading: { [uuid: string]: string | undefined }; // 本机同步过或正在上传的代码（可有多个，逗号分隔），云端仍是它时可以继续上传
};

// 等待用户选择的冲突；code 用于比较，选择时一并传回以确认两份代码都没有再变化
export type SyncConflict = {
  uuid: string;
  name: string;
  localCode: string;
  cloudCode?: string; // 其他设备已删除云端脚本时没有
  cloudUpdatetime?: number;
  error?: string; // 云端代码读取失败，暂时不能选择
};

export type ResolveSyncConflictParams = Pick<SyncConflict, "uuid" | "localCode" | "cloudCode"> & {
  keep: "local" | "cloud";
};

export type ResolveSyncConflictResult = "resolved" | "changed";

// 本机与云端都改过代码，不能自动决定保留哪一个
class SyncConflictError extends Error {}

const SYNC_SERVICE_TASK_KEY = "cloud_sync_queue";

// 摘要前缀：本机修改尚未上传，后面是上次见到的云端摘要
const PENDING_PUSH_PREFIX = "pending-push:";

function isPendingPush(recordedDigest: string | undefined): recordedDigest is string {
  return !!recordedDigest?.startsWith(PENDING_PUSH_PREFIX);
}

function getScriptModifiedDate(script: PushScriptParam): number {
  return script.updatetime || script.createtime || Date.now();
}

export class SynchronizeService {
  logger: Logger;

  scriptCodeDAO: ScriptCodeDAO;

  subscribeDAO = new SubscribeDAO();

  storage: ChromeStorage = new ChromeStorage("sync", false);

  private syncedCode?: Promise<SyncedCode>;

  constructor(
    private msgSender: MessageSend,
    private group: Group,
    private script: ScriptService,
    private value: ValueService,
    private resource: ResourceService,
    private mq: IMessageQueue,
    private systemConfig: SystemConfig,
    private scriptDAO: ScriptDAO
  ) {
    this.logger = LoggerCore.logger().with({ service: "synchronize" });
    this.scriptCodeDAO = this.scriptDAO.scriptCodeDAO;
  }

  // 生成备份文件到文件系统
  async backup(fs: FileSystem, uuids?: string[]) {
    // 生成导出数据
    const data: BackupData = {
      script: await this.getScriptBackupData(uuids),
      // 只导出所选脚本时不包含订阅，否则恢复时会装回订阅的其他脚本
      subscribe: uuids ? [] : await this.getSubscribeBackupData(),
    };

    await new BackupExport(fs).export(data);
  }

  // 获取订阅备份数据
  async getSubscribeBackupData(): Promise<SubscribeBackupData[]> {
    const list = await this.subscribeDAO.all();
    return list.map((subscribe) => ({
      source: subscribe.code,
      options: {
        settings: { enabled: subscribe.status === SubscribeStatusType.enable },
        scripts: subscribe.scripts,
        meta: {
          name: subscribe.name,
          modified: subscribe.updatetime || subscribe.createtime,
          url: subscribe.url,
        },
      },
    }));
  }

  // 获取脚本备份数据
  async getScriptBackupData(uuids?: string[]) {
    if (uuids) {
      const rets: Promise<ScriptBackupData>[] = [];
      uuids.forEach((uuid) => {
        rets.push(
          this.scriptDAO.get(uuid).then((script) => {
            if (script) {
              return this.generateScriptBackupData(script);
            }
            return Promise.reject(new Error(`Script ${uuid} not found`));
          })
        );
      });
      return Promise.all(rets); // 不处理 Promise.reject ?
    }
    // 获取所有脚本
    const list = await this.scriptDAO.all();
    return Promise.all(list.map((script) => this.generateScriptBackupData(script)));
  }

  async generateScriptBackupData(script: Script): Promise<ScriptBackupData> {
    const code = await this.scriptCodeDAO.get(script.uuid);
    if (!code) {
      throw new Error(`Script ${script.uuid} code not found`);
    }
    const lastModificationDate = script.updatetime || script.createtime || undefined;
    const [values, valueRet] = await this.value.getScriptValueDetails(script);
    const [requires, requiresCss, resources] = await this.resource.getResourceByTypes(script, [
      "require",
      "require-css",
      "resource",
    ]);
    const storage: ValueStorage = {
      data: { ...values },
      ts: valueRet?.updatetime || lastModificationDate || Date.now(),
    };
    const ret = {
      code: code.code,
      options: {
        options: this.scriptOption(script),
        settings: {
          enabled: script.status === SCRIPT_STATUS_ENABLE,
          position: script.sort,
        },
        meta: {
          name: script.name,
          uuid: script.uuid,
          sc_uuid: script.uuid,
          modified: script.updatetime!,
          file_url: script.downloadUrl!,
          subscribe_url: script.subscribeUrl,
          self_metadata: script.selfMetadata || {},
          check_update_url: script.checkUpdateUrl,
        },
      },
      // storage,
      requires: this.resourceToBackdata(requires),
      requiresCss: this.resourceToBackdata(requiresCss),
      resources: this.resourceToBackdata(resources),
      storage,
      lastModificationDate,
    } satisfies ScriptBackupData;

    return ret;
  }

  resourceToBackdata(resource: { [key: string]: Resource }) {
    const ret: ResourceBackup[] = [];
    for (const key of Object.keys(resource)) {
      const resourceValue = resource[key];
      // contentType 为空的是下载失败留下的占位记录，没有内容可备份（见 ResourceService.updateResource）
      if (!resourceValue.contentType) continue;
      ret.push({
        meta: {
          name: this.getUrlName(resourceValue.url),
          url: resourceValue.url,
          ts: resourceValue.updatetime || resourceValue.createtime,
          mimetype: resourceValue.contentType,
        },
        source: resourceValue.content || undefined,
        base64: resourceValue.base64,
      });
    }
    return ret;
  }

  importResources(data: {
    uuid: string;
    requires: ResourceBackup[];
    resources: ResourceBackup[];
    requiresCss: ResourceBackup[];
  }) {
    const { uuid, requires, resources, requiresCss } = data;
    return Promise.all([
      // 处理requires
      ...requires.map((item) => this.resource.importResource(uuid, item, "require")),
      // 处理resources
      ...resources.map((item) => this.resource.importResource(uuid, item, "resource")),
      // 处理requiresCss
      ...requiresCss.map((item) => this.resource.importResource(uuid, item, "require-css")),
    ]).then(() => {
      return;
    });
  }

  getUrlName(url: string): string {
    let index = url.indexOf("?");
    if (index !== -1) {
      url = url.substring(0, index);
    }
    index = url.lastIndexOf("/");
    if (index !== -1) {
      url = url.substring(index + 1);
    }
    return url;
  }

  // 为了兼容tm
  scriptOption(script: Script): ScriptOptions {
    const { match, include, exclude, "run-at": runAt } = script.selfMetadata || {};
    return {
      check_for_updates: script.checkUpdate !== false,
      comment: null,
      compat_foreach: false,
      compat_metadata: false,
      compat_prototypes: false,
      compat_wrappedjsobject: false,
      compatopts_for_requires: true,
      noframes: null,
      override: {
        merge_connects: true,
        // 自定义列表会取代脚本自带的列表，而不是合并
        merge_excludes: !exclude,
        merge_includes: !include,
        merge_matches: !match,
        orig_connects: script.metadata.connect || [],
        orig_excludes: script.metadata.exclude || [],
        orig_includes: script.metadata.include || [],
        orig_matches: script.metadata.match || [],
        orig_noframes: script.metadata.noframes ? true : null,
        orig_run_at: script.metadata["run-at"]?.[0] || "document-idle",
        use_blockers: [],
        use_connects: [],
        use_excludes: exclude || [],
        use_includes: include || [],
        use_matches: match || [],
      },
      run_at: runAt?.[0] || null,
    };
  }

  // 请求导出文件
  async requestExport(uuids?: string[]) {
    const zipFile = createJSZip();
    const fs = new ZipFileSystem(zipFile);
    await this.backup(fs, uuids);
    // 生成文件,并下载
    const zipOutput = await zipFile.generateAsync({
      type: "blob",
      compression: "DEFLATE",
      compressionOptions: {
        level: 9,
      },
      comment: "Created by Scriptcat",
    });
    const url = await makeBlobURL({ blob: zipOutput, persistence: false }, (params) =>
      createObjectURL(this.msgSender, params)
    );
    startDownload({
      url,
      saveAs: true,
      filename: `scriptcat-backup-${dayFormat(new Date(), "YYYY-MM-DDTHH-mm-ss")}.zip`,
    });
    return;
  }

  // 备份到云端
  async backupToCloud({ type, params }: { type: FileSystemType; params: any }) {
    // 首先生成zip文件
    const zipFile = createJSZip();
    const fs = new ZipFileSystem(zipFile);
    await this.backup(fs);
    this.logger.info("backup to cloud");
    // 然后创建云端文件系统
    let cloudFs = await FileSystemFactory.create(type, params);
    try {
      await cloudFs.createDir("ScriptCat");
      cloudFs = await cloudFs.openDir("ScriptCat");
      // 云端文件系统写入文件
      const file = await cloudFs.create(`scriptcat-backup-${dayFormat(new Date(), "YYYY-MM-DDTHH-mm-ss")}.zip`);
      await file.write(
        await zipFile.generateAsync({
          type: "blob",
          compression: "DEFLATE",
          compressionOptions: {
            level: 9,
          },
          comment: "Created by Scriptcat",
        })
      );
    } catch (e) {
      this.logger.error("backup to cloud error", Logger.E(e));
      throw e;
    }
    return;
  }

  // 开始一次云同步
  async buildFileSystem(config: CloudSyncConfig) {
    let fs: FileSystem;
    try {
      fs = await FileSystemFactory.create(config.filesystem, config.params[config.filesystem]);
      // 创建base目录
      await FileSystemFactory.mkdirAll(fs, "ScriptCat/sync");
      fs = await fs.openDir("ScriptCat/sync");
    } catch (e: any) {
      this.logger.error("create filesystem error", Logger.E(e), {
        type: config.filesystem,
      });
      // 判断错误是不是网络类型的错误, 网络类型的错误不做任何处理
      // 如果是token失效之类的错误,通知用户并关闭云同步
      if (isWarpTokenError(e)) {
        InfoNotification(
          `${t("sync_system_connect_failed")}, ${t("sync_system_closed")}`,
          `${t("sync_system_closed_description")}\n${errorMsg(e)}`
        );
        this.systemConfig.setCloudSync({
          ...config,
          enable: false,
        });
      }
      throw e;
    }
    return fs;
  }

  // 同步一次
  async syncOnce(syncConfig: CloudSyncConfig, fs: FileSystem) {
    return stackAsyncTask(SYNC_SERVICE_TASK_KEY, async () => {
      try {
        await this.syncOnceInternal(syncConfig, fs);
      } catch (e) {
        this.logger.error("sync once error", Logger.E(e));
      }
    });
  }

  private async syncOnceInternal(syncConfig: CloudSyncConfig, fs: FileSystem) {
    this.logger.info("start sync once");
    // 获取文件列表
    const list = await fs.list();
    // 读取列表时可能重新登录，之后再确认是否换了云端
    await this.checkCloudChanged(syncConfig);
    // 根据文件名生成一个map
    const uuidMap = new Map<string, Partial<SyncFiles>>();
    // 储存文件摘要,用于检测文件是否有变化
    const fileDigestMap = await this.getSavedFileDigest();

    for (const file of list) {
      if (file.name.endsWith(".user.js")) {
        const uuid = file.name.substring(0, file.name.length - 8);
        let files = uuidMap.get(uuid);
        if (!files) {
          files = {};
          uuidMap.set(uuid, files);
        }
        files.script = file;
      } else if (file.name.endsWith(".meta.json")) {
        const uuid = file.name.substring(0, file.name.length - 10);
        let files = uuidMap.get(uuid);
        if (!files) {
          files = {};
          uuidMap.set(uuid, files);
        }
        files.meta = file;
      }
    }

    // 获取脚本列表
    const scriptList = await this.scriptDAO.all();
    // 遍历脚本列表生成一个map
    const scriptMap = new Map<string, Script>();
    scriptList.forEach((script) => {
      scriptMap.set(script.uuid, script);
    });

    const localScripts = new Map(scriptMap);

    const scriptcatSync = {
      version: ExtVersion,
      status: {
        scripts: {},
      },
    } as ScriptcatSync;
    const cloudStatus = await this.readCloudStatus(fs, list);

    // 对比脚本列表和文件列表,进行同步
    const result: Promise<FileDigestMap | void>[] = [];
    // 本轮已处理的云端文件摘要；同步失败的脚本沿用原记录，下次同步时重试
    const syncedDigestMap: FileDigestMap = {};
    for (const file of list) syncedDigestMap[file.name] = file.digest;
    const failedUuids = new Set<string>();
    const addTask = (uuid: string, task: Promise<FileDigestMap | void>) => {
      result.push(
        task.catch((e) => {
          failedUuids.add(uuid);
          const name = `${uuid}.user.js`;
          if (name in fileDigestMap) {
            syncedDigestMap[name] = fileDigestMap[name];
          } else {
            delete syncedDigestMap[name];
          }
          throw e;
        })
      );
    };
    const updateScript: Map<string, boolean> = new Map();
    const conflictScripts: Script[] = [];
    const conflictUuids = await this.getNotifiedConflicts();
    // 记录被跳过的孤儿云端脚本（仅 .user.js 无 .meta.json）
    // 避免本机回写 scriptcat-sync.json 时丢失对应 uuid 的云端 status
    const skippedOrphanUuids = new Set<string>();
    // 需要是同步操作，后续上传剩下的脚本
    // 最后使用 Promise.allSettled 进行等待
    uuidMap.forEach((file, uuid) => {
      const script = scriptMap.get(uuid);
      if (script) {
        scriptMap.delete(uuid);
        // 脚本存在但是文件不存在,则读取.meta.json内容判断是否需要删除脚本
        if (!file.script) {
          addTask(
            uuid,
            (async () => {
              // 读取meta文件
              const meta = await fs.open(file.meta!);
              const metaJson = (await meta.read("string")) as string;
              const metaObj = JSON.parse(metaJson) as SyncMeta;
              // 只有前缀的标记表示脚本在删除标记之后才恢复、尚未上传成功，不能再次删除
              const isPendingRestore = fileDigestMap[`${uuid}.user.js`] === PENDING_PUSH_PREFIX;
              if (metaObj.isDeleted && !isPendingRestore) {
                // 冲突尚未解决，删除本机代码前也要由用户选择
                if (conflictUuids.includes(uuid)) {
                  conflictScripts.push(script);
                  throw new SyncConflictError(`cloud script deleted during conflict: ${uuid}`);
                }
                // 删除脚本
                await this.script.deleteScript(script.uuid, "sync");
                await this.setSyncedCode(script.uuid, undefined);
                InfoNotification(
                  i18n.t("notification.script_sync_delete"),
                  i18n.t("notification.script_sync_delete_desc", {
                    scriptName: i18nName(script),
                  })
                );
              } else {
                // 否则认为是一个无效的.meta文件，进行删除，并进行同步
                await fs.delete(file.meta!.name);
                return await this.pushScript(fs, script);
              }
            })()
          );
          return;
        }
        // 过滤掉无变动的文件
        if (fileDigestMap[file.script!.name] === file.script!.digest) {
          return;
        }
        addTask(
          uuid,
          (async () => {
            const recordedDigest = fileDigestMap[file.script!.name];
            const action = await this.decideAction(fs, file.script!, script, recordedDigest).catch((e) => {
              if (e instanceof SyncConflictError) {
                conflictScripts.push(script);
                // 云端已有该脚本，不再是等待恢复的脚本，否则会撤销其他设备之后的删除
                if (recordedDigest === PENDING_PUSH_PREFIX) delete fileDigestMap[file.script!.name];
              }
              throw e;
            });
            if (action === "pull") {
              updateScript.set(uuid, true);
              await this.pullScript(fs, { ...file, script: file.script! }, cloudStatus[uuid], script);
              return;
            }
            // 上次上传可能在写入.meta文件前中断，需要补传
            if (action === "same" && file.meta && !isPendingPush(recordedDigest)) return;
            return await this.pushScript(fs, script);
          })()
        );
        return;
      }
      // 如果脚本不存在，但文件存在，则安装脚本
      if (file.script) {
        if (!file.meta) {
          // .meta 文件可能尚未上传完成，跳过本次以避免误删云端脚本
          this.logger.warn("skip orphan cloud script without meta", {
            uuid,
            file: file.script.name,
          });
          skippedOrphanUuids.add(uuid);
          // 尚未拉取，不能记为已同步，否则之后在本机安装同一脚本会直接覆盖云端
          delete syncedDigestMap[file.script.name];
          return;
        }
        updateScript.set(uuid, true);
        addTask(uuid, this.pullScript(fs, file as SyncFiles, cloudStatus[uuid]));
      }
    });
    // 上传剩下的脚本
    scriptMap.forEach((script) => {
      addTask(script.uuid, this.pushScript(fs, script));
    });
    // 忽略错误
    const syncResults = await Promise.allSettled(result);
    // 因其他原因失败的脚本无法确认冲突是否已解决，保留通知记录
    await this.notifyConflicts(conflictScripts, (uuid) => failedUuids.has(uuid));
    const pushedFileDigestMap: FileDigestMap = {};
    syncResults.forEach((ret) => {
      if (ret.status === "fulfilled" && ret.value) {
        Object.assign(pushedFileDigestMap, ret.value);
      }
    });
    // 已完成的待上传标记立即清除：后续步骤失败时不能留下，否则会撤销其他设备之后的删除
    let hasSettledPush = false;
    for (const name in fileDigestMap) {
      const digest = pushedFileDigestMap[name] ?? syncedDigestMap[name];
      if (isPendingPush(fileDigestMap[name]) && digest && digest !== fileDigestMap[name]) {
        fileDigestMap[name] = digest;
        hasSettledPush = true;
      }
    }
    if (hasSettledPush) await this.storage.set("file_digest", fileDigestMap);
    // 同步状态
    if (syncConfig.syncStatus) {
      const scriptlist = await this.scriptDAO.all();
      await Promise.allSettled(
        scriptlist.map(async (script) => {
          // 判断云端状态是否与本地状态一致
          const status = cloudStatus[script.uuid];
          // 拉取代码会刷新本机的更新时间，需要用拉取前的时间与云端状态比较
          // 拉取前本机没有的脚本始终采用云端状态
          const before = updateScript.has(script.uuid) ? localScripts.get(script.uuid) : script;
          const updatetime = before ? before.updatetime || before.createtime : 0;
          if (!status) {
            scriptcatSync.status.scripts[script.uuid] = {
              enable: script.status === SCRIPT_STATUS_ENABLE,
              sort: script.sort,
              updatetime: updatetime || script.updatetime || script.createtime,
            };
          } else {
            // 判断时间
            // 如果云端状态的更新时间小于本地状态的更新时间,则更新云端状态
            if (status.updatetime < updatetime) {
              scriptcatSync.status.scripts[script.uuid] = {
                enable: script.status === SCRIPT_STATUS_ENABLE,
                sort: script.sort,
                updatetime: updatetime,
              };
              return;
            }
            // 否则采用云端状态
            scriptcatSync.status.scripts[script.uuid] = status;
            // 拉取脚本时已经采用云端状态
            if (updateScript.has(script.uuid)) return;
            // 脚本顺序
            if (status.sort !== script.sort) {
              await this.scriptDAO.update(script.uuid, {
                sort: status.sort,
              });
            }
            // 脚本状态
            if (status.enable !== (script.status === SCRIPT_STATUS_ENABLE)) {
              // 开启脚本
              await this.script.enableScript({
                uuid: script.uuid,
                enable: status.enable,
              });
            }
          }
        })
      );
      // 保留被跳过的 orphan uuid 的云端 status，避免覆盖另一台设备半上传的状态
      // 首次拉取失败的脚本同样保留，否则下次安装时会丢失开关状态
      [...skippedOrphanUuids, ...failedUuids].forEach((uuid) => {
        const status = cloudStatus[uuid];
        if (status && !scriptcatSync.status.scripts[uuid]) {
          scriptcatSync.status.scripts[uuid] = status;
        }
      });
      // 保存脚本猫同步状态
      const modifiedDate = Date.now();
      const syncFile = await fs.create("scriptcat-sync.json", { modifiedDate });
      await syncFile.write(JSON.stringify(scriptcatSync, null, 2));
      this.logger.info("sync scriptcat-sync.json file success");
    }
    // 重新获取文件列表,保存文件摘要
    this.logger.info("update file digest");
    await this.updateFileDigest(fs, pushedFileDigestMap, syncedDigestMap);
    this.logger.info("sync complete");
    return;
  }

  // 读取脚本猫同步文件中各脚本的状态，没有该文件时为空
  private async readCloudStatus(fs: FileSystem, list: FileInfo[]): Promise<ScriptcatSync["status"]["scripts"]> {
    const file = list.find((file) => file.name === "scriptcat-sync.json");
    if (!file) return {};
    const cloudScriptCatSync = JSON.parse(await fs.open(file).then((f) => f.read("string"))) as ScriptcatSync;
    return cloudScriptCatSync.status.scripts;
  }

  private async getSavedFileDigest(): Promise<FileDigestMap> {
    return ((await this.storage.get("file_digest")) as FileDigestMap) || {};
  }

  private getSyncedCode(): Promise<SyncedCode> {
    return (this.syncedCode ??= this.storage.get("synced_code").then((saved) => saved || { md5: {}, uploading: {} }));
  }

  // code 为 undefined 时删除记录
  private async setSyncedCode(uuid: string, code: string | undefined) {
    const synced = await this.getSyncedCode();
    delete synced.uploading[uuid];
    if (code === undefined) {
      delete synced.md5[uuid];
    } else {
      synced.md5[uuid] = code && md5OfText(code);
    }
    await this.storage.set("synced_code", synced);
  }

  // 换用其他云端后，原有记录不能证明新云端的代码更新，必须作废
  private async checkCloudChanged(config: CloudSyncConfig) {
    const synced = await this.getSyncedCode();
    const params = config.params?.[config.filesystem] || {};
    const netDiskType = netDiskTypeMap[config.filesystem];
    // 只取决定存储位置的字段，更换密码不算换云端
    // 重新登录网盘或更换访问令牌后无法确认仍是同一账号，按换云端处理
    const cloud = md5OfText(
      JSON.stringify([
        config.filesystem,
        params.url,
        params.username,
        params.endpoint,
        params.region,
        params.bucket,
        params.authType === "token" ? params.accessToken : undefined,
        netDiskType && (await GetNetDiskLoginTime(netDiskType)),
      ])
    );
    if (synced.cloud === cloud) return;
    if (synced.cloud) {
      const digestMap = await this.getSavedFileDigest();
      const md5: SyncedCode["md5"] = {};
      const uploading: SyncedCode["uploading"] = {};
      const restored: FileDigestMap = {};
      for (const { uuid } of await this.scriptDAO.all()) {
        const name = `${uuid}.user.js`;
        const code = (await this.scriptCodeDAO.get(uuid))?.code;
        // 本机有尚未上传的修改时仍需记住，不能被新云端中较新的代码直接覆盖
        const isEdited = synced.md5[uuid] !== undefined && synced.md5[uuid] !== md5OfText(code || "");
        if (isEdited || isPendingPush(digestMap[name])) md5[uuid] = "";
        // 新云端中若正是本机同步过的旧代码，仍可继续上传
        uploading[uuid] = [synced.uploading[uuid], synced.md5[uuid]].filter(Boolean).join();
        if (digestMap[name] === PENDING_PUSH_PREFIX) restored[name] = PENDING_PUSH_PREFIX;
      }
      synced.md5 = md5;
      synced.uploading = uploading;
      await this.storage.set("file_digest", restored);
    }
    synced.cloud = cloud;
    await this.storage.set("synced_code", synced);
  }

  // 脚本在本机和云端都存在时，决定同步方向；两边都改过代码时抛出 SyncConflictError
  // 只比较代码，不比较时间：开关脚本也会刷新更新时间，各设备的时钟也可能不一致
  private async decideAction(
    fs: FileSystem,
    file: FileInfo,
    script: PushScriptParam,
    recordedDigest: string | undefined,
    justSaved = false
  ): Promise<"push" | "pull" | "same"> {
    const pending = isPendingPush(recordedDigest);
    const digest = pending ? recordedDigest.slice(PENDING_PUSH_PREFIX.length) : recordedDigest;
    const { md5, uploading } = await this.getSyncedCode();
    let synced = md5[script.uuid];
    // 云端自上次同步后没有变化（部分 WebDAV 的摘要恒为空，有代码记录时改为比较代码）
    if ((pending || justSaved) && digest === file.digest && (digest || synced === undefined)) return "push";
    const local = await this.scriptCodeDAO.get(script.uuid);
    const cloudCode = (await (await fs.open(file)).read("string")) as string;
    // 下载期间本机修改或删除了脚本，script 已过时，留给下次同步处理
    if (!local || (await this.scriptCodeDAO.get(script.uuid))?.code !== local.code) {
      throw new Error("local code changed while comparing");
    }
    const localMd5 = md5OfText(local.code);
    // 旧版本不更新代码记录，但部分云端的摘要就是代码的 md5
    if (digest === localMd5) synced = digest;
    const cloudMd5 = md5OfText(cloudCode);
    if (cloudMd5 === localMd5) {
      await this.setSyncedCode(script.uuid, cloudCode);
      return "same";
    }
    if (uploading[script.uuid]?.includes(cloudMd5)) {
      await this.setSyncedCode(script.uuid, cloudCode);
      return "push";
    }
    if (synced === localMd5) return "pull";
    if (cloudMd5 === synced) return "push";
    // 没有任何记录能说明本机改过代码时，云端较新则拉取；本机较新可能只是开关过脚本，不能上传
    const localChanged = synced !== undefined || pending || justSaved || (!!digest && cloudMd5 === file.digest);
    if (!localChanged && (script.updatetime || script.createtime || 0) <= file.updatetime) return "pull";
    // 记住冲突，避免云端再次变化后按时间拉取而丢掉本机代码
    if (synced === undefined) await this.setSyncedCode(script.uuid, "");
    throw new SyncConflictError(`both local and cloud code changed: ${script.uuid}`);
  }

  // 已通知过的冲突，解决前一直保留
  private async getNotifiedConflicts(): Promise<string[]> {
    return ((await this.storage.get("notified_conflicts")) as string[] | undefined) || [];
  }

  private async clearConflict(uuid: string) {
    const notified = await this.getNotifiedConflicts();
    if (!notified.includes(uuid)) return;
    await this.storage.set(
      "notified_conflicts",
      notified.filter((item) => item !== uuid)
    );
  }

  // 读取冲突脚本在本机与云端的两份代码，供用户比较；没有冲突时不访问云端
  async getConflicts(): Promise<SyncConflict[]> {
    const config = await this.systemConfig.getCloudSync();
    if (!config.enable) return [];
    return stackAsyncTask(SYNC_SERVICE_TASK_KEY, async () => {
      const uuids = await this.getNotifiedConflicts();
      if (!uuids.length) return [];
      const fs = await this.buildFileSystem(config);
      const list = await fs.list();
      const conflicts = await Promise.all(
        uuids.map(async (uuid): Promise<SyncConflict | undefined> => {
          const file = list.find((file) => file.name === `${uuid}.user.js`);
          const script = await this.scriptDAO.get(uuid);
          const local = await this.scriptCodeDAO.get(uuid);
          if (!script || !local) return undefined;
          const conflict = { uuid, name: i18nName(script), localCode: local.code };
          if (!file) return conflict;
          try {
            const cloudCode = (await (await fs.open(file)).read("string")) as string;
            if (cloudCode === local.code) return undefined;
            return { ...conflict, cloudCode, cloudUpdatetime: file.updatetime };
          } catch (e) {
            // 一个脚本读取失败时，其他冲突仍可处理
            this.logger.error("read conflict script error", Logger.E(e), { uuid });
            return { ...conflict, error: String(e) };
          }
        })
      );
      return conflicts.filter((conflict) => conflict !== undefined);
    });
  }

  // 按用户的选择保留一份代码并覆盖另一份
  // 任意一份在用户查看之后又有变化时不做任何修改并返回 changed，由用户重新比较
  async resolveConflict({
    uuid,
    keep,
    localCode,
    cloudCode,
  }: ResolveSyncConflictParams): Promise<ResolveSyncConflictResult> {
    const config = await this.systemConfig.getCloudSync();
    if (!config.enable) return "changed";
    return stackAsyncTask(SYNC_SERVICE_TASK_KEY, async () => {
      const fs = await this.buildFileSystem(config);
      const list = await fs.list();
      await this.checkCloudChanged(config);
      const file = list.find((file) => file.name === `${uuid}.user.js`);
      const meta = list.find((file) => file.name === `${uuid}.meta.json`);
      const currentCloudCode = file && (await (await fs.open(file)).read("string"));
      if (currentCloudCode !== cloudCode) return "changed";
      const status = (await this.readCloudStatus(fs, list))[uuid];
      const script = await this.scriptDAO.get(uuid);
      if (!script || (await this.scriptCodeDAO.get(uuid))?.code !== localCode) return "changed";
      if (keep === "local") {
        const pushed = await this.pushScript(fs, script);
        await this.updateFileDigest(fs, pushed, await this.getSavedFileDigest());
      } else if (!file || cloudCode === undefined) {
        // 其他设备已删除，保留云端即删除本机脚本
        await this.script.deleteScript(uuid, "sync");
        await this.setSyncedCode(uuid, undefined);
      } else {
        await this.pullScript(fs, { script: file, meta }, status, script, { localCode, cloudCode });
        const synced = { ...(await this.getSavedFileDigest()), [file.name]: file.digest };
        await this.updateFileDigest(fs, {}, synced);
      }
      await this.clearConflict(uuid);
      return "resolved";
    });
  }

  // 同一脚本持续冲突时只通知一次；keepNotified 决定不在 scripts 中的已通知记录是否保留
  private async notifyConflicts(
    scripts: Pick<Script, "uuid" | "name">[],
    keepNotified: (uuid: string) => boolean = () => true
  ) {
    const notified = await this.getNotifiedConflicts();
    const added = scripts.filter(({ uuid }) => !notified.includes(uuid));
    if (added.length) {
      InfoNotification(
        i18n.t("notification.script_sync_conflict"),
        i18n.t("notification.script_sync_conflict_desc", { scriptNames: added.map(({ name }) => name).join(", ") }),
        { url: "/src/options.html#/setting" }
      );
    }
    const kept = notified.filter((uuid) => scripts.some((script) => script.uuid === uuid) || keepNotified(uuid));
    if (added.length || kept.length !== notified.length) {
      await this.storage.set("notified_conflicts", [...kept, ...added.map(({ uuid }) => uuid)]);
    }
  }

  // knownFileDigestMap 为本机刚上传的文件，syncedFileDigestMap 为本机已处理过的云端文件摘要
  async updateFileDigest(fs: FileSystem, knownFileDigestMap: FileDigestMap, syncedFileDigestMap: FileDigestMap) {
    const newList = await fs.list();
    const newFileDigestMap: FileDigestMap = {};
    for (const file of newList) {
      // 其他设备改动过而本机尚未处理的文件不能记为已同步，否则该改动再也不会被拉取
      if (file.name in knownFileDigestMap) {
        newFileDigestMap[file.name] = file.digest;
      } else if (file.name in syncedFileDigestMap) {
        newFileDigestMap[file.name] = syncedFileDigestMap[file.name];
      }
    }
    // 各后端 digest 格式不一（WebDAV/OneDrive/S3 是 etag、Dropbox 是 content_hash、Zip 为空，
    // 仅 GoogleDrive/Baidu 是 md5），只在云端列表暂时漏掉刚上传的文件时用本地 md5 兜底，
    // 不能覆盖 fs.list 已返回的原生 digest，否则下次同步比对会因格式不一致而误判
    for (const name in knownFileDigestMap) {
      if (!(name in newFileDigestMap)) {
        newFileDigestMap[name] = knownFileDigestMap[name];
      }
    }
    // 云端没有脚本文件的待上传标记也要保留
    for (const name in syncedFileDigestMap) {
      if (!(name in newFileDigestMap) && syncedFileDigestMap[name] === PENDING_PUSH_PREFIX) {
        newFileDigestMap[name] = PENDING_PUSH_PREFIX;
      }
    }
    await this.storage.set("file_digest", newFileDigestMap);
    return;
  }

  // 删除云端脚本数据
  async deleteCloudScript(fs: FileSystem, uuid: string, syncDelete: boolean) {
    const filename = `${uuid}.user.js`;
    const logger = this.logger.with({
      uuid: uuid,
      file: filename,
    });
    try {
      await fs.delete(filename);
      await this.setSyncedCode(uuid, undefined);
      if (syncDelete) {
        // 留下一个.meta.json删除标记
        const modifiedDate = Date.now();
        const meta = await fs.create(`${uuid}.meta.json`, { modifiedDate });
        await meta.write(
          JSON.stringify(<SyncMeta>{
            uuid: uuid,
            // origin: script.origin,
            // downloadUrl: script.downloadUrl,
            // checkUpdateUrl: script.checkUpdateUrl,
            isDeleted: true,
          })
        );
      } else {
        // 直接删除所有相关文件
        await fs.delete(`${uuid}.meta.json`);
      }
      logger.info("delete success");
    } catch (e) {
      logger.error("delete file error", Logger.E(e));
    }
    return;
  }

  // 上传脚本
  async pushScript(fs: FileSystem, script: PushScriptParam): Promise<FileDigestMap> {
    const filename = `${script.uuid}.user.js`;
    const metaFilename = `${script.uuid}.meta.json`;
    const logger = this.logger.with({
      uuid: script.uuid,
      name: script.name,
      file: filename,
    });
    try {
      const modifiedDate = getScriptModifiedDate(script);
      const w = await fs.create(filename, { modifiedDate });
      // 获取脚本代码
      const code = await this.scriptCodeDAO.get(script.uuid);
      const scriptCode = code!.code;
      const synced = await this.getSyncedCode();
      synced.uploading[script.uuid] = md5OfText(scriptCode);
      await this.storage.set("synced_code", synced);
      await w.write(scriptCode);
      await this.setSyncedCode(script.uuid, scriptCode);
      const meta = await fs.create(metaFilename, { modifiedDate });
      const metaJson = JSON.stringify(<SyncMeta>{
        uuid: script.uuid,
        origin: script.origin,
        downloadUrl: script.downloadUrl,
        checkUpdateUrl: script.checkUpdateUrl,
      });
      await meta.write(metaJson);
      logger.info("push script success");
      return {
        [filename]: md5OfText(scriptCode),
        [metaFilename]: md5OfText(metaJson),
      };
    } catch (e) {
      logger.error("push script error", Logger.E(e));
      throw e;
    }
  }

  async pullScript(
    fs: FileSystem,
    file: Pick<SyncFiles, "script"> & Partial<SyncFiles>,
    status: ScriptcatSyncStatus | undefined,
    existingScript?: Script,
    confirmed?: Required<Pick<SyncConflict, "localCode" | "cloudCode">> // 用户比较过的两份代码，本机代码不再是 localCode 时中止
  ) {
    const logger = this.logger.with({
      uuid: existingScript?.uuid || "",
      name: existingScript?.name || "",
      file: file.script.name,
    });
    try {
      const localCode =
        confirmed?.localCode ?? (existingScript && (await this.scriptCodeDAO.get(existingScript.uuid))?.code);
      // 读取代码文件
      const code = confirmed?.cloudCode ?? ((await (await fs.open(file.script)).read("string")) as string);
      // 读取meta文件，本机已有脚本时允许缺失（其他设备可能尚未上传完成）
      let metaObj: Partial<SyncMeta> = {};
      if (file.meta) {
        const meta = await fs.open(file.meta);
        metaObj = JSON.parse((await meta.read("string")) as string) as SyncMeta;
      }
      const { script } = await prepareScriptByCode(
        code,
        existingScript?.downloadUrl || metaObj.downloadUrl || "",
        existingScript?.uuid || metaObj.uuid
      );
      script.origin = script.origin || metaObj.origin;
      if (status) {
        if (existingScript) {
          if (!existingScript.updatetime || status.updatetime > existingScript.updatetime) {
            // 如果云端状态的更新时间大于本地状态的更新时间,则采用云端状态
            script.sort = status.sort;
            script.status = status.enable ? SCRIPT_STATUS_ENABLE : SCRIPT_STATUS_DISABLE;
          }
        } else {
          // 新安装的脚本采用云端状态
          script.sort = status.sort;
          script.status = status.enable ? SCRIPT_STATUS_ENABLE : SCRIPT_STATUS_DISABLE;
        }
      }
      // 下载期间本机可能修改了脚本，或恢复备份装上了同一脚本
      if (
        existingScript
          ? (await this.scriptCodeDAO.get(existingScript.uuid))?.code !== localCode
          : await this.scriptDAO.get(script.uuid)
      ) {
        throw new Error("local code changed while pulling");
      }
      await this.script.installScript({
        script,
        code,
        upsertBy: "sync",
      });
      await this.setSyncedCode(script.uuid, code);
      logger.info("pull script success");
    } catch (e) {
      logger.error("pull script error", Logger.E(e));
      throw e;
    }
  }

  cloudSyncConfigChange(value: CloudSyncConfig) {
    if (value.enable) {
      // 开启云同步同步
      this.buildFileSystem(value)
        .then(async (fs) => {
          await this.syncOnce(value, fs);
          // 开启定时器, 一小时一次
          chrome.alarms.get("cloudSync", (alarm) => {
            const lastError = chrome.runtime.lastError;
            if (lastError) {
              console.error("chrome.runtime.lastError in chrome.alarms.get:", lastError);
              // 非预期的异常API错误，停止处理
            }
            if (!alarm) {
              chrome.alarms.create(
                "cloudSync",
                {
                  periodInMinutes: 60,
                },
                () => {
                  const lastError = chrome.runtime.lastError;
                  if (lastError) {
                    console.error("chrome.runtime.lastError in chrome.alarms.create:", lastError);
                    // Starting in Chrome 117, the number of active alarms is limited to 500. Once this limit is reached, chrome.alarms.create() will fail.
                    console.error("Chrome alarm is unable to create. Please check whether limit is reached.");
                  }
                }
              );
            }
          });
        })
        .catch((e) => {
          this.logger.error("cloud sync config change error", Logger.E(e));
        });
    } else {
      // 停止计时器
      chrome.alarms.clear("cloudSync");
    }
  }

  async scriptInstall(params: TInstallScript) {
    if (params.upsertBy === "sync") {
      return;
    }
    // 判断是否开启了同步
    const config = await this.systemConfig.getCloudSync();
    if (config.enable) {
      stackAsyncTask(SYNC_SERVICE_TASK_KEY, async () => {
        let pushedFileDigestMap: FileDigestMap | undefined;
        try {
          const fs = await this.buildFileSystem(config);
          const name = `${params.script.uuid}.user.js`;
          const file = (await fs.list()).find((file) => file.name === name);
          await this.checkCloudChanged(config);
          if (file) {
            const recordedDigest = (await this.getSavedFileDigest())[name];
            // 代码没有变化而云端有更新，留给下次同步拉取
            if ((await this.decideAction(fs, file, params.script, recordedDigest, true)) === "pull") return;
          }
          pushedFileDigestMap = await this.pushScript(fs, params.script);
          await this.updateFileDigest(fs, pushedFileDigestMap, await this.getSavedFileDigest());
          await this.clearConflict(params.script.uuid);
        } catch (e) {
          // 上传失败时标记为待上传，否则下次同步会认为云端无变动而跳过，本机的修改再也不会上传
          const digestMap = await this.getSavedFileDigest();
          const name = `${params.script.uuid}.user.js`;
          // 云端没有该脚本时只记录前缀
          const digest = digestMap[name] || "";
          if (e instanceof SyncConflictError && (!digest || digest === PENDING_PUSH_PREFIX)) {
            // 没有摘要的冲突不能只记前缀，否则其他设备删除后会被当作恢复的脚本重新上传
            delete digestMap[name];
            await this.storage.set("file_digest", digestMap);
          } else if (pushedFileDigestMap) {
            // 已上传，只是没能读取云端摘要
            await this.storage.set("file_digest", { ...digestMap, ...pushedFileDigestMap });
          } else if (!isPendingPush(digest)) {
            digestMap[name] = PENDING_PUSH_PREFIX + digest;
            await this.storage.set("file_digest", digestMap);
          }
          if (e instanceof SyncConflictError) await this.notifyConflicts([params.script]);
          throw e;
        }
      }).catch((e) => {
        this.logger.error("push script on install error", Logger.E(e));
      });
    }
  }

  async scriptsDelete(data: TDeleteScript[]) {
    // 过滤掉来源为 sync 的删除事件，避免 syncOnce 内部触发的 mq 回灌
    // 又排一次 buildFileSystem + updateFileDigest 的空跑任务
    const items = data.filter((d) => d.deleteBy !== "sync");
    if (!items.length) {
      return;
    }
    // 判断是否开启了同步
    const config = await this.systemConfig.getCloudSync();
    if (config.enable) {
      stackAsyncTask(SYNC_SERVICE_TASK_KEY, async () => {
        const fs = await this.buildFileSystem(config);
        const conflictUuids = await this.getNotifiedConflicts();
        for (const { uuid } of items) {
          if (conflictUuids.includes(uuid)) {
            // 用户只删除了本机代码；云端还有未合并的修改，下次同步时装回
            await this.setSyncedCode(uuid, undefined);
            await this.clearConflict(uuid);
            continue;
          }
          await this.deleteCloudScript(fs, uuid, config.syncDelete);
        }
        await this.updateFileDigest(fs, {}, await this.getSavedFileDigest());
      }).catch((e) => {
        this.logger.error("delete cloud script error", Logger.E(e));
      });
    }
  }

  init() {
    this.group.on("export", this.requestExport.bind(this));
    this.group.on("backupToCloud", this.backupToCloud.bind(this));
    this.group.on("importResources", this.importResources.bind(this));
    this.group.on("getConflicts", this.getConflicts.bind(this));
    this.group.on("resolveConflict", this.resolveConflict.bind(this));
    // this.group.on("import", this.openImportWindow.bind(this));
    // 监听脚本变化, 进行同步
    this.mq.subscribe<TInstallScript>("installScript", this.scriptInstall.bind(this));
    this.mq.subscribe<TDeleteScript[]>("deleteScripts", this.scriptsDelete.bind(this));
  }
}
