import { Card, Message, Space, Switch, Typography } from "@arco-design/web-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { usage } from "@App/pkg/usage";

// the one plain switch for opt-in usage counts; off by default. on firefox, turning it on asks for
// the built-in data collection permission from this click
function UsageCard() {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void usage()
      .isEnabled()
      .then((on) => active && setEnabled(on));
    return () => {
      active = false;
    };
  }, []);

  const onChange = async (next: boolean) => {
    setBusy(true);
    try {
      const result = await usage().setOptIn(next);
      setEnabled(result);
      if (next && !result) Message.warning(t("usage_counts.firefox_denied")!);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="usage-counts" title={t("usage_counts.title")} bordered={false}>
      <Space direction="vertical" style={{ width: "100%" }}>
        <Space>
          <Switch checked={enabled} loading={busy} onChange={onChange} aria-label={t("usage_counts.switch")} />
          <span className="tw-font-medium">{t("usage_counts.switch")}</span>
        </Space>
        <Typography.Text type="secondary">{t("usage_counts.description")}</Typography.Text>
      </Space>
    </Card>
  );
}

export default UsageCard;
