import { v4 as uuidv4 } from "uuid";
import type { ScriptData } from "@App/pkg/backup/struct";
import type { Script } from "@App/app/repo/scripts";
import { parseMetadata } from "@App/pkg/utils/script";

/**
 * 决定备份中每个脚本要写入的 uuid
 *
 * 先按备份 uuid 匹配已安装的脚本，其余再按名称与命名空间匹配。
 * 一个已安装的脚本只对应一个备份脚本，避免同名脚本互相覆盖；都不匹配时作为新脚本安装。
 * 备份中 uuid 重复时只有第一个使用该 uuid。
 */
export function matchInstalledScripts(items: ScriptData[], installed: Script[]): string[] {
  const installedUuids = new Set(installed.map((script) => script.uuid));
  const backupUuids = items
    .map((item) => item.options?.meta.sc_uuid || "")
    .map((uuid, index, uuids) => (uuids.indexOf(uuid) === index ? uuid : ""));
  const claimed = new Set(backupUuids.filter((uuid) => installedUuids.has(uuid)));
  return items.map((item, index) => {
    const backupUuid = backupUuids[index];
    if (claimed.has(backupUuid)) return backupUuid;
    const metadata = parseMetadata(item.code);
    const name = metadata?.name?.[0];
    const namespace = metadata?.namespace?.[0];
    const match = installed.find(
      (script) => !claimed.has(script.uuid) && script.name === name && (!namespace || script.namespace === namespace)
    );
    if (!match) return backupUuid || uuidv4();
    claimed.add(match.uuid);
    return match.uuid;
  });
}
