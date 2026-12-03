import { Alert } from "@arco-design/web-react";

export type NativeMessagingStatus = "connected" | "connecting" | "disconnected" | "error" | "not_installed";

export interface NativeMessagingStatusResponse {
  status: NativeMessagingStatus;
  hostName: string;
  lastError?: string;
}

export const AGENT_TOOLS_SETUP_URL = "https://github.com/latentbyte/lbcat#install";

// setup hint for the Browser Control native host, shared by the popup and the options page
function BrowserControlSetupHint({ nativeStatus }: { nativeStatus: NativeMessagingStatusResponse }) {
  if (nativeStatus.status === "connected") return null;
  if (nativeStatus.status === "not_installed") {
    return (
      <Alert
        type="info"
        showIcon={false}
        content={
          <div>
            {"Userscripts work now. To let coding agents use this browser, "}
            <a href={AGENT_TOOLS_SETUP_URL} target="_blank" rel="noreferrer">
              {"set up agent control"}
            </a>
            {"."}
          </div>
        }
      />
    );
  }
  return (
    <Alert
      type={nativeStatus.status === "connecting" ? "info" : "warning"}
      content={
        <div>
          {"Browser Control"} {nativeStatus.status}
          {". Host: "}
          {nativeStatus.hostName}
          {nativeStatus.lastError ? ` (${nativeStatus.lastError})` : ""}
        </div>
      }
    />
  );
}

export default BrowserControlSetupHint;
