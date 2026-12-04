import { Alert } from "@arco-design/web-react";
import { useTranslation } from "react-i18next";

export type NativeMessagingStatus = "connected" | "connecting" | "disconnected" | "error" | "not_installed";

export interface NativeMessagingStatusResponse {
  status: NativeMessagingStatus;
  hostName: string;
  lastError?: string;
  // set once the daemon acks the connection; version is absent from daemons older than 4.35.53
  daemon?: { version?: string };
}

export const AGENT_TOOLS_SETUP_URL = "https://github.com/latentbyte/lbcat#install";

// the link sits mid-sentence and moves with word order, so the copy marks it with <link>
export function AgentSetupLinkText({ text }: { text: string }) {
  const [before, rest = ""] = text.split("<link>");
  const [label, after] = rest.split("</link>");
  return (
    <div>
      {before}
      <a href={AGENT_TOOLS_SETUP_URL} target="_blank" rel="noreferrer">
        {label}
      </a>
      {after}
    </div>
  );
}

// setup hint for the Browser Control native host, shared by the popup and the options page
function BrowserControlSetupHint({ nativeStatus }: { nativeStatus: NativeMessagingStatusResponse }) {
  const { t } = useTranslation();
  if (nativeStatus.status === "connected") return null;
  if (nativeStatus.status === "not_installed") {
    return (
      <Alert
        type="info"
        showIcon={false}
        content={<AgentSetupLinkText text={t("browser_control.setup_not_installed")} />}
      />
    );
  }
  return (
    <Alert
      type={nativeStatus.status === "connecting" ? "info" : "warning"}
      content={
        <div>
          {t("browser_control.status_detail", {
            state: t(`browser_control.state.${nativeStatus.status}`),
            host: nativeStatus.hostName,
          })}
          {nativeStatus.lastError ? ` (${nativeStatus.lastError})` : ""}
        </div>
      }
    />
  );
}

export default BrowserControlSetupHint;
