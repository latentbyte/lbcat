import { Button, Card, Input, Space, Typography } from "@arco-design/web-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  browserAppNameFromBrowserName,
  browserIdentityFromUserAgent,
  clearBrowserControlIdentityOverride,
  detectBrowserControlIdentity,
  getBrowserControlIdentityOverride,
  setBrowserControlIdentityOverride,
  type BrowserControlIdentityOverride,
} from "@App/pkg/browser-control/identity";

const emptyOverride: BrowserControlIdentityOverride = {};

function BrowserControlCard() {
  const { t } = useTranslation();
  const [detected, setDetected] = useState(() => browserIdentityFromUserAgent());
  const [override, setOverride] = useState<BrowserControlIdentityOverride>(emptyOverride);
  const [savedLabel, setSavedLabel] = useState("");
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let mounted = true;
    void getBrowserControlIdentityOverride().then((value) => {
      if (mounted) setOverride(value);
    });
    void detectBrowserControlIdentity().then((value) => {
      if (mounted) setDetected(value);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const activeBrowserName = override.browserName || detected.browserName;
  const activeAppName = override.browserName ? browserAppNameFromBrowserName(activeBrowserName) : detected.appName;

  const save = async () => {
    await setBrowserControlIdentityOverride(override);
    setSavedLabel(t("browser_control.saved"));
    window.setTimeout(() => setSavedLabel(""), 1200);
  };

  const reset = async () => {
    await clearBrowserControlIdentityOverride();
    setOverride(emptyOverride);
    setSavedLabel(t("browser_control.reset_done"));
    window.setTimeout(() => setSavedLabel(""), 1200);
  };

  return (
    <Card
      size="small"
      title={t("browser_control.title")}
      style={{ marginBottom: 8 }}
      bodyStyle={{ display: "flex", flexDirection: "column", gap: 8 }}
    >
      <Space size="mini" wrap>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t("browser_control.browser", { name: activeBrowserName, app: activeAppName })}
        </Typography.Text>
        <Button size="mini" onClick={() => setExpanded((value) => !value)}>
          {expanded ? t("hide") : t("edit")}
        </Button>
        {savedLabel && <Typography.Text type="secondary">{savedLabel}</Typography.Text>}
      </Space>
      {expanded && (
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input
            size="small"
            placeholder={t("browser_control.name_placeholder", { name: detected.browserName })}
            value={override.browserName || ""}
            onChange={(value) => setOverride({ browserName: value })}
          />
          <Space>
            <Button size="small" type="primary" onClick={save}>
              {t("save")}
            </Button>
            <Button size="small" onClick={reset}>
              {t("reset")}
            </Button>
          </Space>
        </Space>
      )}
    </Card>
  );
}

export default BrowserControlCard;
