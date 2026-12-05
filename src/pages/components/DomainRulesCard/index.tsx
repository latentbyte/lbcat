import { Button, Card, Input, Message, Radio, Space, Typography } from "@arco-design/web-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  loadDomainRules,
  parseDomainRules,
  saveDomainRules,
  type DomainRulesMode,
} from "@App/pkg/browser-control/domain-policy";

// 圆点与文字并排，窄屏时说明在文字列内换行，不回到圆点下方
const RADIO_STYLE = { display: "flex", alignItems: "baseline" } as const;
const OPTION_STYLE = { display: "flex", flexDirection: "column" } as const;

// 选项页编辑代理域名规则：拦截名单或允许名单，每行一个站点
function DomainRulesCard() {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState(false);
  const [mode, setMode] = useState<DomainRulesMode>("blocklist");
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    // 读取失败时保持禁用：此时保存会用空规则覆盖已有设置
    loadDomainRules().then(
      (settings) => {
        if (!alive) return;
        setMode(settings.mode);
        setText(settings.rules.join("\n"));
        setLoaded(true);
      },
      (error: unknown) => Message.error(`${t("operation_failed")}: ${String(error)}`)
    );
    return () => {
      alive = false;
    };
  }, [t]);

  const { invalid } = parseDomainRules(text.split("\n"));

  const onSave = async () => {
    setSaving(true);
    try {
      await saveDomainRules({ mode, rules: text.split("\n") });
      Message.success(t("browser_control.saved"));
    } catch (error) {
      Message.error(`${t("save_failed")}: ${String(error)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title={t("browser_control.domain_rules.title")} bordered={false}>
      <Space direction="vertical" style={{ width: "100%" }}>
        <Typography.Text type="secondary">{t("browser_control.domain_rules.description")}</Typography.Text>
        <Radio.Group
          direction="vertical"
          value={mode}
          disabled={!loaded}
          onChange={(value: DomainRulesMode) => setMode(value)}
        >
          <Radio value="blocklist" style={RADIO_STYLE}>
            <span style={OPTION_STYLE}>
              {t("browser_control.domain_rules.blocklist")}
              <Typography.Text type="secondary">{t("browser_control.domain_rules.blocklist_help")}</Typography.Text>
            </span>
          </Radio>
          <Radio value="allowlist" style={RADIO_STYLE}>
            <span style={OPTION_STYLE}>
              {t("browser_control.domain_rules.allowlist")}
              <Typography.Text type="secondary">{t("browser_control.domain_rules.allowlist_help")}</Typography.Text>
            </span>
          </Radio>
        </Radio.Group>
        <Input.TextArea
          aria-label={t("browser_control.domain_rules.rules_label")}
          value={text}
          disabled={!loaded}
          onChange={setText}
          placeholder={t("browser_control.domain_rules.placeholder")}
          autoSize={{ minRows: 4, maxRows: 12 }}
          style={{ fontFamily: "monospace" }}
        />
        <Typography.Text type="secondary">{t("browser_control.domain_rules.rules_help")}</Typography.Text>
        {invalid.length > 0 && (
          <div role="alert">
            <Typography.Text type="error">{t("browser_control.domain_rules.invalid")}</Typography.Text>
            <ul style={{ margin: "4px 0 0", paddingLeft: 20 }}>
              {invalid.map((line, index) => (
                <li key={`${index}-${line}`}>
                  <Typography.Text type="error" code>
                    {line}
                  </Typography.Text>
                </li>
              ))}
            </ul>
          </div>
        )}
        <Button type="primary" loading={saving} disabled={!loaded || invalid.length > 0} onClick={onSave}>
          {t("browser_control.domain_rules.save")}
        </Button>
      </Space>
    </Card>
  );
}

export default DomainRulesCard;
