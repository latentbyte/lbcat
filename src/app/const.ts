import { version } from "../../package.json";

export const ExtVersion = version;

// agent 功能仅在开发版与 beta 版本提供，正式版本屏蔽相关入口。
// 由打包变量 process.env.SC_ENABLE_AGENT 注入（见 rspack.config.ts / scripts/build-config.js）。
export const EnableAgent = process.env.SC_ENABLE_AGENT === "true";
export const ProjectRepo = "https://github.com/latentbyte/lbcat";
export const ProjectIssues = `${ProjectRepo}/issues`;
export const ProductPage = "https://latentbyte.com/products/lbcat";
// 产品页的打赏区块（锚点随产品页 Support 区块标题）
export const ProductTipPage = `${ProductPage}#product-support-heading`;
// README 章节：开发指南与"允许用户脚本"设置说明（锚点随 README 标题，见 external-links.test.ts）
export const UserscriptsGuide = `${ProjectRepo}#userscripts`;
export const AllowUserScriptsGuide = `${ProjectRepo}#allow-user-scripts`;
export const AllowUserScriptsToggleGuide = `${ProjectRepo}#allow-user-scripts-toggle`;
export const DeveloperModeGuide = `${ProjectRepo}#developer-mode`;
export const FirefoxUserScriptsGuide = `${ProjectRepo}#firefox`;
// 上游 ScriptCat 文档，只用于界面中标注为"上游"的 API 参考和旧版迁移说明
export const UpstreamDocsSite = "https://docs.scriptcat.org";
// 脚本发现交给中立的脚本站
export const GreasyForkScripts = "https://greasyfork.org/scripts";
export const OpenUserJS = "https://openuserjs.org/";

export const ExtServer = "https://ext.scriptcat.org/";
export const ExtServerApi = ExtServer + "api/v1/";

export const ExternalWhitelist = [
  "scriptcat.org",
  "greasyfork.org",
  "sleazyfork.org",
  "tampermonkey.net.cn",
  "openuserjs.org",
];
