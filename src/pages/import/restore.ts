import type { ScriptOptionsFile, SubscribeBackupData, SubscribeData } from "@App/pkg/backup/struct";
import type { Script } from "@App/app/repo/scripts";
import { type Subscribe, SubscribeStatusType } from "@App/app/repo/subscribe";
import { prepareSubscribeByCode } from "@App/pkg/utils/script";

/**
 * 恢复脚本的更新设置
 *
 * 旧备份与 Tampermonkey 备份没有 self_metadata，更新设置沿用由代码解析出的默认值。
 */
export function restoreUpdateSettings(script: Script, { options, meta }: ScriptOptionsFile) {
  if (!meta.self_metadata) return;
  script.checkUpdate = options.check_for_updates;
  script.downloadUrl = meta.file_url;
  script.checkUpdateUrl = meta.check_update_url;
}

/** 由备份生成要安装的订阅，脚本关联在脚本恢复后由 linkSubscribeScripts 决定 */
export async function prepareSubscribeBackup({
  source,
  options,
}: SubscribeBackupData): Promise<{ subscribe: Subscribe; oldSubscribe?: Subscribe }> {
  if (!options?.scripts) throw new Error("subscribe options not found");
  const { settings, meta } = options;
  const { subscribe, oldSubscribe } = await prepareSubscribeByCode(source, meta.url);
  subscribe.status = settings.enabled ? SubscribeStatusType.enable : SubscribeStatusType.disable;
  return { subscribe, oldSubscribe };
}

/**
 * 生成恢复后订阅与脚本的关联
 *
 * 只保留备份中的关联：已安装的订阅可能比备份新，多出的关联会被当作已移除的脚本而删除。
 *
 * @param backupUuids 备份中的脚本 uuid 到导入时使用的 uuid，无法解析的脚本为 undefined
 * @param installedUuids 恢复脚本后已安装的脚本
 */
export function linkSubscribeScripts(
  { options, subscribe }: SubscribeData,
  backupUuids: Map<string, string | undefined>,
  installedUuids: Set<string>
): Subscribe["scripts"] {
  const links: Subscribe["scripts"] = {};
  for (const { url, uuid } of Object.values(options!.scripts)) {
    const restored = backupUuids.get(uuid);
    let link = restored && installedUuids.has(restored) ? restored : subscribe!.oldSubscribe?.scripts[url]?.uuid;
    // 备份中没有的脚本是用户已删除的，保留关联才不会重新安装；备份中有但未恢复的脚本不关联，由订阅重新安装
    if (!link && !backupUuids.has(uuid)) link = uuid;
    if (link) links[url] = { url, uuid: link };
  }
  return links;
}
