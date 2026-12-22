import { Button, Card, Checkbox, Message, Radio } from "@arco-design/web-react";
import { IconLeft } from "@arco-design/web-react/icon";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type TabSortMode,
  cleanUrl,
  copyTabList,
  defaultShareSelection,
  sortTabs,
  webTabs,
} from "@App/pkg/utils/tab-share";
import { systemConfig } from "@App/pages/store/global";

const SORT_MODES: TabSortMode[] = ["tab", "title", "site"];

// 选择当前窗口中要分享的标签页，复制为清理过追踪参数的链接列表
const CopyTabsPanel = ({ onDone }: { onDone: () => void }) => {
  const { t } = useTranslation();
  const [tabs, setTabs] = useState<chrome.tabs.Tab[] | undefined>();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [sortMode, setSortMode] = useState<TabSortMode>("tab");

  useEffect(() => {
    // 先取得保存的排序再渲染列表，避免读取结果覆盖用户刚选的排序；读取标签失败时显示空状态
    Promise.all([
      systemConfig.getCopyTabsSort(),
      chrome.tabs.query({ currentWindow: true }).catch(() => [] as chrome.tabs.Tab[]),
    ]).then(([mode, list]) => {
      setSortMode(mode);
      setTabs(webTabs(list));
      setSelected(defaultShareSelection(list));
    });
  }, []);

  const toggle = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const changeSort = (mode: TabSortMode) => {
    setSortMode(mode);
    systemConfig.setCopyTabsSort(mode);
  };

  // 列表与复制结果使用同一排序
  const sorted = useMemo(() => sortTabs(tabs ?? [], sortMode), [tabs, sortMode]);
  const total = sorted.length;
  const allChecked = total > 0 && selected.size === total;

  const copy = async () => {
    const picked = sorted.filter((tab) => selected.has(tab.id!));
    try {
      await copyTabList(picked.map((tab) => ({ title: tab.title, url: tab.url! })));
      Message.success(t("copy_tabs_success", { count: picked.length }));
      onDone();
    } catch (e) {
      Message.error(`${t("copy_tabs_failed")}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <Card
      size="small"
      bodyStyle={{ padding: 0 }}
      title={
        <div className="tw-flex tw-flex-row tw-items-center tw-gap-x-1">
          <Button type="text" size="mini" icon={<IconLeft />} iconOnly aria-label={t("back")} onClick={onDone} />
          <span>{t("copy_tabs")}</span>
        </div>
      }
    >
      {tabs && total === 0 && <div className="tw-p-3 tw-text-[var(--color-text-3)]">{t("copy_tabs_empty")}</div>}
      {total > 0 && (
        <>
          <div className="tw-flex tw-flex-row tw-items-center tw-justify-between tw-px-3 tw-py-2 tw-border-b tw-border-b-solid tw-border-[var(--color-border-2)]">
            <Checkbox
              checked={allChecked}
              indeterminate={selected.size > 0 && !allChecked}
              onChange={(checked) => setSelected(new Set(checked ? tabs!.map((tab) => tab.id!) : []))}
            >
              {t("select_all")}
            </Checkbox>
            <Radio.Group type="button" size="mini" value={sortMode} onChange={changeSort}>
              {SORT_MODES.map((mode) => (
                <Radio key={mode} value={mode}>
                  {t(`copy_tabs_sort_${mode}`)}
                </Radio>
              ))}
            </Radio.Group>
          </div>
          <div className="tw-max-h-[360px] tw-overflow-y-auto">
            {sorted.map((tab) => (
              <label
                key={tab.id}
                className="tw-flex tw-flex-row tw-items-center tw-gap-x-2 tw-px-3 tw-py-1 tw-cursor-pointer hover:tw-bg-[var(--color-fill-2)]"
              >
                <Checkbox checked={selected.has(tab.id!)} onChange={() => toggle(tab.id!)} />
                {tab.favIconUrl ? (
                  <img src={tab.favIconUrl} alt="" className="tw-w-4 tw-h-4 tw-shrink-0" />
                ) : (
                  <span className="tw-w-4 tw-h-4 tw-shrink-0" />
                )}
                <div className="tw-flex tw-flex-col tw-min-w-0">
                  <span className="tw-truncate tw-text-[var(--color-text-1)]">{tab.title || tab.url}</span>
                  <span className="tw-truncate tw-text-[12px] tw-text-[var(--color-text-3)]">{cleanUrl(tab.url!)}</span>
                </div>
              </label>
            ))}
          </div>
        </>
      )}
      <div className="tw-flex tw-flex-row tw-justify-end tw-px-3 tw-py-2 tw-border-t tw-border-t-solid tw-border-[var(--color-border-2)]">
        <Button type="primary" size="small" disabled={selected.size === 0} onClick={copy}>
          {t("copy_tabs_selected", { count: selected.size })}
        </Button>
      </div>
    </Card>
  );
};

export default CopyTabsPanel;
