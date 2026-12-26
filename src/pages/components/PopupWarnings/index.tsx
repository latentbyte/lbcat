import { Alert } from "@arco-design/web-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { checkUserScriptsAvailable, getBrowserType, BrowserType } from "@App/pkg/utils/utils";
import edgeMobileQrCode from "@App/assets/images/edge_mobile_qrcode.png";
import BrowserControlCard from "../BrowserControlCard";
import BrowserControlSetupHint, { type NativeMessagingStatusResponse } from "../BrowserControlSetupHint";
import RequestUserScriptsButton from "./RequestUserScriptsButton";
import { userScriptsGuideHTML } from "./user-scripts-guide";

interface PopupWarningsProps {
  isBlacklist: boolean;
  nativeStatus: NativeMessagingStatusResponse;
}

function PopupWarnings({ isBlacklist, nativeStatus }: PopupWarningsProps) {
  const { t } = useTranslation();
  const [isUserScriptsAvailableState, setIsUserScriptsAvailableState] = useState<boolean | null>(null);

  const clearUserScriptsWarningBadge = useCallback(async () => {
    await chrome.action.setBadgeBackgroundColor({ color: [0, 0, 0, 0] });
    await chrome.action.setBadgeTextColor({ color: "#ffffff" });
    await chrome.action.setBadgeText({ text: "" });
  }, []);

  const updateIsUserScriptsAvailableState = useCallback(async () => {
    const displayState = await checkUserScriptsAvailable();
    if (displayState && (await chrome.action.getBadgeText({})) === "!") {
      await clearUserScriptsWarningBadge();
    }
    setIsUserScriptsAvailableState(displayState);
  }, [clearUserScriptsWarningBadge]);

  useEffect(() => {
    updateIsUserScriptsAvailableState();
  }, [updateIsUserScriptsAvailableState]);

  // 可使用UserScript的话，不查browserType
  const warningMessageHTML = useMemo(
    () => (isUserScriptsAvailableState === false ? userScriptsGuideHTML(t) : ""),
    [isUserScriptsAvailableState, t]
  );

  const isEdgeBrowser = useMemo(() => {
    const browserType = getBrowserType();
    return (
      localStorage["hideEdgeMobileQrCodeAlert"] !== "1" && (browserType && browserType.chrome & BrowserType.Edge) > 0
    );
  }, []);

  return (
    <>
      <BrowserControlCard />
      <BrowserControlSetupHint nativeStatus={nativeStatus} />
      {warningMessageHTML && (
        <Alert
          type="warning"
          content={
            <div>
              <div
                dangerouslySetInnerHTML={{
                  __html: warningMessageHTML,
                }}
              />
              <a
                href="#reload"
                style={{ color: "var(--color-text-1)" }}
                onClick={(ev) => {
                  // 点击了刷新链接
                  chrome.runtime.reload();
                  ev.preventDefault();
                  try {
                    window.close(); // 因为 Vivaldi 重启插件时不会关掉 popup
                  } catch (e) {
                    console.error(e);
                  }
                }}
              >
                {t("click_to_reload")}
              </a>
            </div>
          }
        />
      )}
      {isEdgeBrowser && (
        <Alert
          type="info"
          closable
          showIcon={false}
          onClose={() => {
            localStorage["hideEdgeMobileQrCodeAlert"] = "1";
          }}
          content={
            <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
              <div>
                <div>{"在手机上使用LBcat"}</div>
                <div style={{ fontSize: "12px", marginTop: "4px" }}>{"扫描二维码在手机上安装LBcat"}</div>
              </div>
              <img src={edgeMobileQrCode} alt="qrcode" style={{ width: "80px", height: "80px" }} />
            </div>
          }
        />
      )}
      <RequestUserScriptsButton onGranted={updateIsUserScriptsAvailableState} />
      {isBlacklist && <Alert type="warning" content={t("page_in_blacklist")} />}
    </>
  );
}

export default PopupWarnings;
