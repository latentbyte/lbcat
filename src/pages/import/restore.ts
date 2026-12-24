import type { ScriptOptionsFile, SubscribeBackupData } from "@App/pkg/backup/struct";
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

/**
 * 由备份生成要安装的订阅
 *
 * @param restoredUuids 备份中的脚本 uuid 到实际写入的 uuid
 */
export async function prepareSubscribeBackup(
  { source, options }: SubscribeBackupData,
  restoredUuids: Map<string, string>
): Promise<{ subscribe: Subscribe; oldSubscribe?: Subscribe }> {
  if (!options) throw new Error("subscribe options not found");
  const { settings, scripts, meta } = options;
  const { subscribe, oldSubscribe } = await prepareSubscribeByCode(source, meta.url);
  subscribe.status = settings.enabled ? SubscribeStatusType.enable : SubscribeStatusType.disable;
  // 只保留备份中的关联：已安装的订阅可能比备份新，多出的关联会被当作已移除的脚本而删除。
  // 备份中没有的脚本是用户已删除的，也要保留关联，否则会重新安装。
  subscribe.scripts = Object.fromEntries(
    Object.values(scripts).map(({ url, uuid }) => [
      url,
      { url, uuid: restoredUuids.get(uuid) ?? oldSubscribe?.scripts[url]?.uuid ?? uuid },
    ])
  );
  return { subscribe, oldSubscribe };
}
