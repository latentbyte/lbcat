import { GreasyForkScripts, OpenUserJS } from "@App/app/const";

export const scriptProviders = ["greasyfork", "openuserjs"] as const;
export type ScriptProvider = (typeof scriptProviders)[number];

// 旧版本可能保存了已移除的 "scriptcat"，回退到 Greasy Fork
export const toScriptProvider = (value: unknown): ScriptProvider =>
  scriptProviders.find((provider) => provider === value) ?? "greasyfork";

// 公共后缀还可能带第二级（co.uk）：只取最后两段会把整站指到后缀本身
const SECOND_LEVEL_SUFFIXES = new Set(["ac", "co", "com", "edu", "go", "gov", "mil", "ne", "net", "or", "org", "sch"]);

// 公共后缀表里按私有后缀管理的站点：每个子域是独立站点，要多留一段
const PRIVATE_SUFFIXES = new Set(["github.io", "gitlab.io"]);

// IP 与单段主机原样保留，其余取可注册的站点：www.google.com -> google.com，example.co.uk 保持两段以上
const siteHost = (host: string): string => {
  const labels = host.split(".");
  if (labels.length < 3 || labels.every((label) => /^\d+$/.test(label))) return host;
  const [second, last] = [labels[labels.length - 2], labels[labels.length - 1]];
  const keep =
    PRIVATE_SUFFIXES.has(`${second}.${last}`) || (last.length === 2 && SECOND_LEVEL_SUFFIXES.has(second)) ? -3 : -2;
  return labels.slice(keep).join(".");
};

export const scriptSearchUrl = (currentUrl: string, provider: ScriptProvider): string => {
  let urlHost = "";
  if (currentUrl) {
    try {
      const url = new URL(currentUrl);
      if (url.hostname && url.protocol.startsWith("http")) {
        // 浏览器把 example.com. 当作 example.com 加载；末尾的点会让 siteHost 的最后两段变成 "com."
        urlHost = url.hostname.replace(/\.+$/, "");
      }
    } catch (e: any) {
      console.warn(e); // 容错：URL 解析失败时忽略错误（不影响后续 UI）
    }
  }
  if (provider === "openuserjs") {
    return urlHost ? `${OpenUserJS}?q=${encodeURIComponent(urlHost)}` : OpenUserJS;
  }
  urlHost = siteHost(urlHost);
  return urlHost ? `${GreasyForkScripts}/by-site/${encodeURI(urlHost)}` : `${GreasyForkScripts}/`;
};
