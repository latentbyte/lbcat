import { Button, Card, Space, Tag, Typography } from "@arco-design/web-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import BrowserControlSetupHint, { type NativeMessagingStatus } from "../BrowserControlSetupHint";
import { useNativeMessagingStatus } from "../BrowserControlSetupHint/useNativeMessagingStatus";

export const INSTALL_COMMAND = "brew install latentbyte/tap/lbcat && browser-control install";

// the host reports a failed connect asynchronously, so look again shortly after a retry
const RETRY_SETTLE_MS = 1000;

const stateColor: Record<NativeMessagingStatus, string> = {
  connected: "green",
  connecting: "orange",
  disconnected: "red",
  error: "red",
  not_installed: "gray",
};

function BrowserControlStatusCard() {
  const { t } = useTranslation();
  const { status, refresh, retry } = useNativeMessagingStatus();
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  const onRetry = async () => {
    setRetrying(true);
    try {
      await retry();
      await new Promise((resolve) => window.setTimeout(resolve, RETRY_SETTLE_MS));
      await refresh();
    } finally {
      setRetrying(false);
    }
  };

  return (
    // the first-run tour points at this card by its class
    <Card className="browser-control-status" title={t("browser_control.title")} bordered={false}>
      <Space direction="vertical" style={{ width: "100%" }}>
        <Space>
          <Tag color={stateColor[status.status]}>{t(`browser_control.state.${status.status}`)}</Tag>
          {status.status === "connected" && <Typography.Text type="secondary">{status.hostName}</Typography.Text>}
          {(status.status !== "connected" || retrying) && (
            <Button size="small" loading={retrying} onClick={onRetry}>
              {t("browser_control.retry")}
            </Button>
          )}
        </Space>
        <BrowserControlSetupHint nativeStatus={status} />
        {status.status === "not_installed" && (
          <div>
            <Typography.Text type="secondary">{t("browser_control.install_hint")}</Typography.Text>
            <Typography.Paragraph copyable code style={{ marginBottom: 0 }}>
              {INSTALL_COMMAND}
            </Typography.Paragraph>
          </div>
        )}
      </Space>
    </Card>
  );
}

export default BrowserControlStatusCard;
