import { Button, Card, Message, Popconfirm, Space, Typography } from "@arco-design/web-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SyncConflict } from "@App/app/service/service_worker/synchronize";
import CodeEditor from "@App/pages/components/CodeEditor";
import { synchronizeClient } from "@App/pages/store/features/script";
import { dayFormat } from "@App/pkg/utils/day_format";

// 设置页列出本机与云端都改过的脚本，由用户选择保留哪一份；没有冲突时不显示
function SyncConflictsCard() {
  const { t } = useTranslation();
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [comparing, setComparing] = useState("");
  const [resolving, setResolving] = useState("");

  const reload = useCallback(
    () =>
      synchronizeClient.getConflicts().then(setConflicts, (error: unknown) => {
        Message.error(`${t("sync_conflicts.load_failed")}: ${String(error)}`);
      }),
    [t]
  );

  useEffect(() => {
    reload();
  }, [reload]);

  const onKeep = async ({ uuid, name, localCode, cloudCode }: SyncConflict, keep: "local" | "cloud") => {
    setResolving(uuid);
    try {
      const result = await synchronizeClient.resolveConflict({ uuid, keep, localCode, cloudCode });
      if (result === "resolved") {
        Message.success(t("sync_conflicts.resolved", { name }));
      } else {
        Message.warning(t("sync_conflicts.changed"));
      }
      await reload();
    } catch (error) {
      Message.error(`${t("operation_failed")}: ${String(error)}`);
    } finally {
      setResolving("");
    }
  };

  if (!conflicts.length) return null;

  return (
    <Card title={t("sync_conflicts.title")} bordered={false}>
      <Space direction="vertical" size={16} className="tw-w-full">
        <Typography.Text type="secondary">{t("sync_conflicts.description")}</Typography.Text>
        {conflicts.map((conflict) => {
          const { uuid, name, localCode, cloudCode, cloudUpdatetime, error } = conflict;
          const isDeleted = cloudCode === undefined;
          const open = comparing === uuid;
          return (
            <div key={uuid} role="group" aria-label={name}>
              <div className="tw-font-medium tw-break-words">{name}</div>
              <Typography.Text type="secondary">
                {error
                  ? `${t("sync_conflicts.load_failed")}: ${error}`
                  : isDeleted
                    ? t("sync_conflicts.cloud_deleted")
                    : t("sync_conflicts.cloud_updated", { time: dayFormat(new Date(cloudUpdatetime ?? 0)) })}
              </Typography.Text>
              {!error && (
                <Space wrap className="tw-w-full tw-mt-2">
                  {!isDeleted && (
                    <Button aria-expanded={open} onClick={() => setComparing(open ? "" : uuid)}>
                      {t(open ? "sync_conflicts.hide" : "sync_conflicts.compare")}
                    </Button>
                  )}
                  {(["local", "cloud"] as const).map((keep) => (
                    <Popconfirm
                      key={keep}
                      position="bottom"
                      title={t(`sync_conflicts.confirm_${keep === "cloud" && isDeleted ? "delete" : keep}`)}
                      style={{ maxWidth: 320 }}
                      onOk={() => {
                        onKeep(conflict, keep);
                      }}
                    >
                      <Button disabled={resolving !== ""} loading={resolving === uuid}>
                        {t(`sync_conflicts.${keep === "cloud" && isDeleted ? "delete_local" : `keep_${keep}`}`)}
                      </Button>
                    </Popconfirm>
                  ))}
                </Space>
              )}
              {open && !isDeleted && (
                <div className="tw-mt-2">
                  <Typography.Text type="secondary">{t("sync_conflicts.legend")}</Typography.Text>
                  <CodeEditor
                    id={`sync-conflict-${uuid}`}
                    className="tw-h-80 tw-w-full tw-mt-2"
                    diffCode={cloudCode}
                    code={localCode}
                  />
                </div>
              )}
            </div>
          );
        })}
      </Space>
    </Card>
  );
}

export default SyncConflictsCard;
