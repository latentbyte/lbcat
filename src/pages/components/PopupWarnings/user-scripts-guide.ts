import type { TFunction } from "i18next";
import { BrowserType, getBrowserType } from "@App/pkg/utils/utils";
import {
  AllowUserScriptsGuide,
  AllowUserScriptsToggleGuide,
  DeveloperModeGuide,
  FirefoxUserScriptsGuide,
} from "@App/app/const";

// 浏览器未允许用户脚本时，按浏览器类型返回启用方法的提示（HTML）
export function userScriptsGuideHTML(t: TFunction): string {
  const browserType = getBrowserType();

  if (browserType.firefox) {
    return t("userscripts_permission_guide", { guideUrl: FirefoxUserScriptsGuide }); // Firefox 需要授予 userScripts 权限，与开发者模式无关
  }
  if (browserType.chrome & BrowserType.noUserScriptsAPI) {
    return t("lower_version_browser_guide", { guideUrl: AllowUserScriptsGuide });
  }
  // 120+
  if (browserType.chrome & BrowserType.guardedByDeveloperMode) {
    return t("develop_mode_guide", { guideUrl: DeveloperModeGuide }); // Edge浏览器目前没有允许用户脚本选项，开启开发者模式即可
  }
  // Edge 144+ / Chrome 138+
  if (browserType.chrome & BrowserType.guardedByAllowScript) {
    return t("allow_user_script_guide", { guideUrl: AllowUserScriptsToggleGuide }); // Edge 144+ 后使用`允许用户脚本`控制
  }
  // 其他浏览器，或用于日后扩充更新版本
  return "UNKNOWN";
}
