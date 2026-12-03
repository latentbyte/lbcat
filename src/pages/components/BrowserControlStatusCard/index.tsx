import { Button, Card, Space, Tag, Typography } from "@arco-design/web-react";
import { useEffect, useState } from "react";
import BrowserControlSetupHint, { type NativeMessagingStatus } from "../BrowserControlSetupHint";
import { useNativeMessagingStatus } from "../BrowserControlSetupHint/useNativeMessagingStatus";

export const INSTALL_COMMAND = "brew install latentbyte/tap/lbcat && browser-control install";

// the host reports a failed connect asynchronously, so look again shortly after a retry
const RETRY_SETTLE_MS = 1000;

const stateTag: Record<NativeMessagingStatus, { label: string; color: string }> = {
  connected: { label: "Connected", color: "green" },
  connecting: { label: "Connecting", color: "orange" },
  disconnected: { label: "Disconnected", color: "red" },
  error: { label: "Error", color: "red" },
  not_installed: { label: "Not installed", color: "gray" },
};

function BrowserControlStatusCard() {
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

  const tag = stateTag[status.status];

  return (
    <Card title={"Browser Control"} bordered={false}>
      <Space direction="vertical" style={{ width: "100%" }}>
        <Space>
          <Tag color={tag.color}>{tag.label}</Tag>
          {status.status === "connected" && <Typography.Text type="secondary">{status.hostName}</Typography.Text>}
          {(status.status !== "connected" || retrying) && (
            <Button size="small" loading={retrying} onClick={onRetry}>
              {"Retry"}
            </Button>
          )}
        </Space>
        <BrowserControlSetupHint nativeStatus={status} />
        {status.status === "not_installed" && (
          <div>
            <Typography.Text type="secondary">{"On macOS, then restart the browser:"}</Typography.Text>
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
