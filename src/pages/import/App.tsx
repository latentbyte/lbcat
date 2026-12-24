import React, { useEffect, useState } from "react";
import { Button, Card, Checkbox, Divider, List, Message, Space, Switch, Typography } from "@arco-design/web-react";
import { useTranslation } from "react-i18next"; // 导入react-i18next的useTranslation钩子
import { loadAsyncJSZip } from "@App/pkg/utils/jszip-x";
import type { ScriptOptions, ScriptData, SubscribeData } from "@App/pkg/backup/struct";
import { prepareScriptByCode } from "@App/pkg/utils/script";
import { matchInstalledScripts } from "./match";
import { linkSubscribeScripts, prepareSubscribeBackup, restoreUpdateSettings } from "./restore";
import { SCRIPT_STATUS_DISABLE, SCRIPT_STATUS_ENABLE, ScriptDAO } from "@App/app/repo/scripts";
import { type Subscribe, SubscribeStatusType } from "@App/app/repo/subscribe";
import { cacheInstance } from "@App/app/cache";
import { CACHE_KEY_IMPORT_FILE } from "@App/app/cache_key";
import { parseBackupZipFile } from "@App/pkg/backup/utils";
import { scriptClient, subscribeClient, synchronizeClient, valueClient } from "../store/features/script";
import { sleep } from "@App/pkg/utils/utils";
import type { TKeyValuePair } from "@App/pkg/utils/message_value";
import { encodeRValue } from "@App/pkg/utils/message_value";

// 重新选中导入失败的条目时清除错误以便重试；解析失败的条目保留错误
const selectScript = (item: ScriptData, install: boolean): ScriptData => ({
  ...item,
  install,
  error: item.script ? undefined : item.error,
});
const selectSubscribe = (item: SubscribeData, install: boolean): SubscribeData => ({
  ...item,
  install,
  error: item.subscribe ? undefined : item.error,
});

const ImportListItem = ({
  name,
  author,
  description,
  source,
  operation,
  statusLabel,
  error,
  install,
  parsed,
  enabled,
  onToggle,
  onStatusToggle,
}: {
  name: string;
  author?: string;
  description?: string;
  source: string;
  operation: string;
  statusLabel: string;
  error?: string;
  install: boolean;
  parsed: boolean;
  enabled: boolean;
  onToggle: () => void;
  onStatusToggle: (checked: boolean) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div
      className="tw-flex tw-flex-row tw-justify-between tw-p-2"
      style={{
        background: error ? "rgb(var(--red-1))" : install ? "rgb(var(--arcoblue-1))" : "",
        borderBottom: "1px solid rgb(var(--gray-3))",
        cursor: "pointer",
      }}
      onClick={onToggle}
    >
      <Space direction="vertical" size={1} style={{ overflow: "hidden" }}>
        <Typography.Title heading={6} style={{ color: "rgb(var(--blue-5))" }}>
          {name}
        </Typography.Title>
        <span className="tw-text-sm tw-color-gray-5">{`${t("author")}: ${author ?? ""}`}</span>
        <span className="tw-text-sm tw-color-gray-5">{`${t("description")}: ${description ?? ""}`}</span>
        <span className="tw-text-sm tw-color-gray-5">{`${t("source")}: ${source}`}</span>
        <span className="tw-text-sm tw-color-gray-5">{`${t("operation")}: ${operation}`}</span>
      </Space>
      <div className="tw-flex tw-flex-col tw-justify-center" style={{ minWidth: "80px", textAlign: "center" }}>
        <span className="tw-text-sm tw-color-gray-5">{statusLabel}</span>
        {/* 切换启用状态时不改变条目的选中状态 */}
        <div className="tw-text-center" onClick={(e) => e.stopPropagation()}>
          <Switch size="small" disabled={!parsed} checked={enabled} onChange={onStatusToggle} />
        </div>
      </div>
    </div>
  );
};

const ScriptListItem = React.memo(
  ({
    item,
    index,
    t,
    onToggle,
    onStatusToggle,
  }: {
    item: ScriptData;
    index: number;
    t: (a: string) => string;
    onToggle: (index: number) => void;
    onStatusToggle: (index: number, checked: boolean) => void;
  }) => {
    const script = item.script?.script;
    const operation =
      (item.install && item.script && (item.script.oldScript ? t("update") : t("add_new"))) ||
      (item.error
        ? `${t("error")}: ${item.script ? item.error : `${item.options?.meta.name} - ${item.options?.meta.uuid}`}`
        : t("no_operation"));
    return (
      <ImportListItem
        name={script?.name || item.error || t("unknown")}
        author={script?.metadata.author?.[0]}
        description={script?.metadata.description?.[0]}
        source={item.options?.meta.file_url || t("local_creation")}
        operation={operation}
        statusLabel={t("enable_script")}
        error={item.error}
        install={item.install}
        parsed={!!item.script}
        enabled={script?.status === SCRIPT_STATUS_ENABLE}
        onToggle={() => onToggle(index)}
        onStatusToggle={(checked) => onStatusToggle(index, checked)}
      />
    );
  },
  (prevProps, nextProps) => {
    return prevProps.index === nextProps.index && prevProps.item === nextProps.item && prevProps.t === nextProps.t;
  }
);

ScriptListItem.displayName = "ScriptListItem";

function App() {
  const [scripts, setScripts] = useState<ScriptData[]>([]);
  const [subscribes, setSubscribes] = useState<SubscribeData[]>([]);
  const [selectAll, setSelectAll] = useState([true, true]);
  const [installNum, setInstallNum] = useState([0, 0]);
  const [loading, setLoading] = useState(true);
  const { t } = useTranslation(); // 使用useTranslation钩子获取翻译函数

  const fetchData = async () => {
    try {
      const url = new URL(window.location.href);
      const uuid = url.searchParams.get("uuid") || "";
      const cacheKey = `${CACHE_KEY_IMPORT_FILE}${uuid}`;
      const resp = await cacheInstance.get<{ filename: string; url: string }>(cacheKey);
      if (!resp) throw new Error("fetchData failed");
      const filedata = await fetch(resp.url).then((resp) => resp.blob());
      const zip = await loadAsyncJSZip(filedata);
      const backData = await parseBackupZipFile(zip);
      const backDataScript = backData.script as ScriptData[];

      // 使用缓存优化脚本加载速度
      const scriptDAO = new ScriptDAO();
      scriptDAO.enableCache();

      const uuids = matchInstalledScripts(backDataScript, await scriptDAO.all());

      // setScripts(backDataScript);
      // 获取各个脚本现在已经存在的信息
      await Promise.all(
        backDataScript.map(async (item, index) => {
          try {
            const prepareScript = await prepareScriptByCode(
              item.code,
              item.options?.meta.file_url || "",
              uuids[index],
              false,
              scriptDAO
            );
            item.script = prepareScript;
          } catch (e: any) {
            item.error = e.toString();
            // 保持选中，导入时才会计入失败
            item.install = true;
            return item;
          }
          if (!item.options) {
            item.options = {
              options: {} as ScriptOptions,
              meta: {
                name: item.script?.script.name,
                // 此uuid是对tm的兼容处理
                uuid: item.script?.script.uuid,
                sc_uuid: item.script?.script.uuid,
                file_url: item.script?.script.downloadUrl || "",
                modified: item.script?.script.createtime,
                subscribe_url: item.script?.script.subscribeUrl,
              },
              settings: {
                enabled:
                  item.enabled === false
                    ? false
                    : !(item.script?.script.metadata.background || item.script?.script.metadata.crontab),
                position: item.script?.script.sort,
              },
            };
          }
          item.script.script.sort = item.options.settings.position || 0;
          item.script.script.status =
            item.enabled !== false && item.options.settings.enabled ? SCRIPT_STATUS_ENABLE : SCRIPT_STATUS_DISABLE;
          restoreUpdateSettings(item.script.script, item.options);
          item.install = true;
          return item;
        })
      );
      const backDataSubscribe = await Promise.all(
        backData.subscribe.map(async (item): Promise<SubscribeData> => {
          try {
            return { ...item, install: true, subscribe: await prepareSubscribeBackup(item) };
          } catch (e: any) {
            // 保持选中，导入时才会计入失败
            return { ...item, install: true, error: e.toString() };
          }
        })
      );
      const results = backDataScript.slice().sort((a, b) => {
        const aName = a.script?.script?.name || "";
        const bName = b.script?.script?.name || "";
        if (aName && bName) return aName.localeCompare(bName);
        return 0;
      });
      setScripts(results);
      setSubscribes(backDataSubscribe);
      setSelectAll([true, true]);
      setLoading(false);
    } catch (e) {
      Message.error(`获取导入文件失败: ${e}`);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const scriptImportAsync = async (item: ScriptData, subscribeUrls: Set<string>) => {
    try {
      if (item.script?.script) {
        if (item.script.script.ignoreVersion) item.script.script.ignoreVersion = "";
      }
      const scriptDetails = { ...item.script!.script };
      const { subscribe_url: subscribeUrl, self_metadata: selfMetadata } = item.options!.meta;
      // 只关联到一并恢复的订阅；已安装的脚本保持原有关联，否则删除订阅时会删除用户自行安装的脚本
      if (!item.script!.oldScript && subscribeUrl && subscribeUrls.has(subscribeUrl)) {
        scriptDetails.subscribeUrl = subscribeUrl;
      }
      const createtime = item.lastModificationDate;
      const updatetime = item.lastModificationDate;
      // 先导入资源再安装：依赖已无法下载时，安装过程才能用备份内容编译注册脚本
      const { requires, resources, requiresCss } = item;
      const importing =
        requires?.length || resources?.length || requiresCss?.length
          ? synchronizeClient.importResources(scriptDetails.uuid, requires, resources, requiresCss)
          : undefined;
      // 资源导入失败不阻止安装，安装后再报错
      await Promise.allSettled([importing]);
      await scriptClient.install({ script: scriptDetails, code: item.code, createtime, updatetime, selfMetadata });
      // 导入数据
      const { data } = item.storage;
      const ts = item.storage.ts || 0;
      const entries = Object.entries(data);
      if (entries.length > 0) {
        await sleep(((Math.random() * 600) | 0) + 200);
        const keyValuePairs = entries.map(([key, value]): TKeyValuePair => [key, encodeRValue(value)]);
        await valueClient.setScriptValues({ uuid: scriptDetails.uuid, keyValuePairs, isReplace: false, ts: ts });
      }
      await importing;
      setInstallNum((prev) => [prev[0] + 1, prev[1]]);
      return true;
    } catch (e: any) {
      // 跳過失敗，換新物件讓列表重新渲染並顯示原因
      const error = e.toString();
      setScripts((prev) =>
        prev.map((script) =>
          // 導入期間列表物件可能被替換，以 uuid 對應
          script.script?.script.uuid === item.script?.script.uuid ? { ...script, error, install: false } : script
        )
      );
      return false;
    }
  };

  // 打开页面后订阅可能已下载同一脚本（部分导入后再次导入），改为写入该脚本，避免重复安装
  const rematchScripts = async (scripts: ScriptData[]) => {
    const installed = await new ScriptDAO().all();
    const uuids = matchInstalledScripts(scripts, installed);
    return scripts.map((item, i): ScriptData => {
      const oldScript = installed.find((script) => script.uuid === uuids[i]);
      if (!item.script || item.script.oldScript || !oldScript) return item;
      const { uuid, subscribeUrl } = oldScript;
      return { ...item, script: { ...item.script, oldScript, script: { ...item.script.script, uuid, subscribeUrl } } };
    });
  };

  const importScripts = async (scripts: ScriptData[], subscribeUrls: Set<string>) => {
    const promises: Promise<boolean>[] = [];
    for (const item of scripts) {
      if (!item.install) continue;
      // 解析失败的脚本无法导入，选中后应算作失败
      promises.push(item.script ? scriptImportAsync(item, subscribeUrls) : Promise.resolve(false));
    }
    return Promise.all(promises);
  };

  const subscribeImportAsync = async (subscribe: Subscribe) => {
    try {
      await subscribeClient.install(subscribe);
      setInstallNum((prev) => [prev[0], prev[1] + 1]);
      return true;
    } catch (e: any) {
      const error = e.toString();
      setSubscribes((prev) =>
        prev.map((item) =>
          item.subscribe?.subscribe.url === subscribe.url ? { ...item, error, install: false } : item
        )
      );
      return false;
    }
  };

  const importSubscribes = async (subscribes: SubscribeData[], scripts: ScriptData[]) => {
    const backupUuids = new Map(scripts.map((item) => [item.options?.meta.sc_uuid || "", item.script?.script.uuid]));
    const installedUuids = new Set((await new ScriptDAO().all()).map((script) => script.uuid));
    return Promise.all(
      subscribes
        .filter((item) => item.install)
        .map((item) =>
          item.subscribe
            ? subscribeImportAsync({
                ...item.subscribe.subscribe,
                scripts: linkSubscribeScripts(item, backupUuids, installedUuids),
              })
            : false
        )
    );
  };

  const handleSubscribeToggle = (index: number) => {
    const next = subscribes.map((item, i) => (i === index ? selectSubscribe(item, !item.install) : item));
    setSubscribes(next);
    setSelectAll((prev) => [prev[0], next.every((item) => item.install)]);
  };

  const handleSubscribeStatusToggle = (index: number, checked: boolean) => {
    const status = checked ? SubscribeStatusType.enable : SubscribeStatusType.disable;
    setSubscribes((prev) =>
      prev.map((item, i) =>
        i === index && item.subscribe
          ? { ...item, subscribe: { ...item.subscribe, subscribe: { ...item.subscribe.subscribe, status } } }
          : item
      )
    );
  };

  const handleScriptToggle = (index: number) => {
    let bool: boolean;
    setScripts((prevScripts) => {
      prevScripts = prevScripts.map((script, i) => (i === index ? selectScript(script, !script.install) : script));
      bool = prevScripts.every((script) => script.install);
      return prevScripts;
    });
    setSelectAll((prev) => [bool, prev[1]]);
  };

  const {
    importButtonClick,
    closeButtonClick,
    handleSelectAllScripts,
    handleSelectAllSubscribes,
    handleScriptToggleClick,
    handleScriptStatusToggle,
  } = {
    importButtonClick: async () => {
      setInstallNum([0, 0]);
      setLoading(true);
      const subscribeUrls = new Set(
        subscribes.flatMap((item) => (item.install && item.subscribe ? [item.subscribe.subscribe.url] : []))
      );
      // 先恢复脚本，订阅安装后才能找到已关联的脚本，不会重新下载
      const matched = await rematchScripts(scripts);
      setScripts(matched);
      const scriptResults = await importScripts(matched, subscribeUrls);
      const results = [...scriptResults, ...(await importSubscribes(subscribes, matched))];
      setLoading(false);
      if (results.length && results.every(Boolean)) {
        Message.success(t("import_success")!);
      } else {
        Message.error(t("script_import_failed")!);
      }
    },
    closeButtonClick: () => window.close(),
    handleSelectAllScripts: () => {
      setSelectAll((prev) => {
        const newValue = !prev[0];
        setScripts((prevScripts) => prevScripts.map((script) => selectScript(script, newValue)));
        return [newValue, prev[1]];
      });
    },
    handleSelectAllSubscribes: () => {
      setSelectAll((prev) => {
        const newValue = !prev[1];
        setSubscribes((prevSubscribes) => prevSubscribes.map((subscribe) => selectSubscribe(subscribe, newValue)));
        return [prev[0], newValue];
      });
    },
    handleScriptToggleClick: handleScriptToggle,
    handleScriptStatusToggle: (index: number, checked: boolean) => {
      setScripts((prevScripts) =>
        prevScripts.map((prevScript, i) =>
          i === index
            ? {
                ...prevScript,
                script: {
                  ...prevScript.script!,
                  script: {
                    ...prevScript.script!.script,
                    status: checked ? SCRIPT_STATUS_ENABLE : SCRIPT_STATUS_DISABLE,
                  },
                },
              }
            : prevScript
        )
      );
    },
  };

  return (
    <div>
      <Card bordered={false} title={t("data_import")}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Space>
            <Button type="primary" loading={loading} onClick={importButtonClick}>
              {t("import")}
            </Button>
            <Button type="primary" status="danger" loading={loading} onClick={closeButtonClick}>
              {t("close")}
            </Button>
          </Space>
          <Typography.Text>
            {`${t("select_scripts_to_import")}: `}
            <Checkbox checked={selectAll[0]} onChange={handleSelectAllScripts}>
              {t("select_all")}
            </Checkbox>
            <Divider type="vertical" />
            {`${t("script_import_progress")}: ${installNum[0]}/${scripts.length}`}
          </Typography.Text>
          <Typography.Text>
            {`${t("select_subscribes_to_import")}: `}
            <Checkbox checked={selectAll[1]} onChange={handleSelectAllSubscribes}>
              {t("select_all")}
            </Checkbox>
            <Divider type="vertical" />
            {`${t("subscribe_import_progress")}: ${installNum[1]}/${subscribes.length}`}
          </Typography.Text>
          {scripts.length > 0 && (
            <List
              className="import-list"
              loading={loading}
              bordered={false}
              dataSource={scripts}
              render={(item, index) => (
                <ScriptListItem
                  key={`script_${index}`}
                  item={item}
                  index={index}
                  t={t}
                  onToggle={handleScriptToggleClick}
                  onStatusToggle={handleScriptStatusToggle}
                />
              )}
            />
          )}
          {subscribes.length > 0 && (
            <List
              className="import-list"
              loading={loading}
              bordered={false}
              dataSource={subscribes}
              render={(item, index) => {
                const subscribe = item.subscribe?.subscribe;
                const operation = item.subscribe?.oldSubscribe ? t("update") : t("add_new");
                return (
                  <ImportListItem
                    key={`subscribe_${index}`}
                    name={subscribe?.name || item.options?.meta.name || t("unknown")}
                    author={subscribe?.author}
                    description={subscribe?.metadata.description?.[0]}
                    source={item.options?.meta.url || t("unknown")}
                    operation={
                      item.error ? `${t("error")}: ${item.error}` : item.install ? operation : t("no_operation")
                    }
                    statusLabel={t("enable")}
                    error={item.error}
                    install={item.install}
                    parsed={!!subscribe}
                    enabled={subscribe?.status === SubscribeStatusType.enable}
                    onToggle={() => handleSubscribeToggle(index)}
                    onStatusToggle={(checked) => handleSubscribeStatusToggle(index, checked)}
                  />
                );
              }}
            />
          )}
        </Space>
      </Card>
    </div>
  );
}

export default App;
