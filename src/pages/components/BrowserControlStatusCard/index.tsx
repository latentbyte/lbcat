import { Button, Card, Space, Tag, Typography } from "@arco-design/web-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import BrowserControlSetupHint, { type NativeMessagingStatus } from "../BrowserControlSetupHint";
import { useNativeMessagingStatus } from "../BrowserControlSetupHint/useNativeMessagingStatus";
import BrowserControlTip from "./tip";

export const INSTALL_COMMAND = "brew install latentbyte/tap/lbcat && browser-control install";
// stopping the old daemon lets the extension's reconnect start the upgraded one
export const CLI_UPGRADE_COMMAND = "brew upgrade lbcat && browser-control daemon stop";

// desktop Linux; ChromeOS and Android user agents also say Linux but cannot run the CLI
export function isDesktopLinux(userAgent: string): boolean {
  return /Linux/.test(userAgent) && !/Android|CrOS/.test(userAgent);
}

// the oldest CLI this extension works with; raise it when the extension starts relying on newer daemon behavior
export const MIN_CLI_VERSION = "4.35.66";

// true for a daemon below MIN_CLI_VERSION, or one that reports no x.y.z version (it predates version reporting)
export function cliNeedsUpdate(version: string | undefined): boolean {
  const parse = (v: string | undefined) => (/^\d+\.\d+\.\d+$/.test(v ?? "") ? v!.split(".").map(Number) : null);
  const current = parse(version);
  const min = parse(MIN_CLI_VERSION)!;
  if (!current) return true;
  for (let i = 0; i < 3; i++) {
    if (current[i] !== min[i]) return current[i] < min[i];
  }
  return false;
}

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
        {status.status === "connected" && status.daemon && cliNeedsUpdate(status.daemon.version) && (
          <div>
            <Typography.Text type="warning">
              {status.daemon.version
                ? t("browser_control.cli_outdated", { version: status.daemon.version })
                : t("browser_control.cli_version_unknown")}
            </Typography.Text>
            <Typography.Paragraph copyable code style={{ marginBottom: 0 }}>
              {CLI_UPGRADE_COMMAND}
            </Typography.Paragraph>
          </div>
        )}
        <BrowserControlSetupHint nativeStatus={status} />
        {status.status === "not_installed" && (
          <div>
            <Typography.Text type="secondary">
              {t(
                isDesktopLinux(navigator.userAgent)
                  ? "browser_control.install_hint_linux"
                  : "browser_control.install_hint"
              )}
            </Typography.Text>
            <Typography.Paragraph copyable code style={{ marginBottom: 0 }}>
              {INSTALL_COMMAND}
            </Typography.Paragraph>
          </div>
        )}
        <BrowserControlTip connected={status.status === "connected"} />
      </Space>
    </Card>
  );
}

export default BrowserControlStatusCard;
