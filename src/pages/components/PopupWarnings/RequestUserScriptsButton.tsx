import { Button } from "@arco-design/web-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isPermissionOk } from "@App/pkg/utils/utils";

// 浏览器把 userScripts 列为可选权限且尚未授予时（Firefox），显示请求权限的按钮
function RequestUserScriptsButton({ onGranted }: { onGranted: () => void }) {
  const { t } = useTranslation();
  const [showRequestButton, setShowRequestButton] = useState(false);
  const [permissionReqResult, setPermissionReqResult] = useState("");

  // 权限要求详见：https://github.com/mdn/webextensions-examples/blob/main/userScripts-mv3/options.mjs
  useEffect(() => {
    isPermissionOk("userScripts").then((permissionOK) => {
      if (permissionOK === false) {
        // 假设browser能支持 `chrome.permissions.contains` 及在 callback返回一个false值的话，
        // chrome.permissions.request 应该可以执行
        // 因此在这里显示按钮
        setShowRequestButton(true);
      }
    });
  }, []);

  const handleRequestPermission = () => {
    const updateOnPermissionGranted = async (granted: boolean) => {
      if (granted) {
        granted = await new Promise((resolve) => {
          chrome.runtime.sendMessage({ type: "userScripts.LISTEN_CONNECTIONS" }, (resp) => {
            const lastError = chrome.runtime.lastError;
            if (lastError) {
              resp = false;
              console.error("chrome.runtime.lastError in chrome.permissions.request:", lastError.message);
            }
            resolve(resp === true);
          });
        });
      }
      if (granted) {
        setPermissionReqResult("✅");
        // UserScripts API相关的初始化：
        // userScripts.LISTEN_CONNECTIONS 进行 Server 通讯初始化
        // onUserScriptAPIGrantAdded 进行 脚本注册
        onGranted();
      } else {
        setPermissionReqResult("❎");
      }
    };
    chrome.permissions.request({ permissions: ["userScripts"] }, (granted) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        granted = false;
        console.error("chrome.runtime.lastError in chrome.permissions.request:", lastError.message);
      }
      updateOnPermissionGranted(granted);
    });
  };

  if (!showRequestButton) return null;

  return (
    <Button onClick={handleRequestPermission}>
      {t("request_permission")} {permissionReqResult}
    </Button>
  );
}

export default RequestUserScriptsButton;
