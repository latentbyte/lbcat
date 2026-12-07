import { GreasyForkScripts, OpenUserJS } from "@App/app/const";

export const scriptProviders = ["greasyfork", "openuserjs"] as const;
export type ScriptProvider = (typeof scriptProviders)[number];

// 旧版本可能保存了已移除的 "scriptcat"，回退到 Greasy Fork
export const toScriptProvider = (value: unknown): ScriptProvider =>
  scriptProviders.find((provider) => provider === value) ?? "greasyfork";

export const scriptSearchUrl = (currentUrl: string, provider: ScriptProvider): string => {
  let urlHost = "";
  if (currentUrl) {
    try {
      const url = new URL(currentUrl);
      if (url.hostname && url.protocol.startsWith("http")) {
        urlHost = url.hostname;
      }
    } catch (e: any) {
      console.warn(e); // 容错：URL 解析失败时忽略错误（不影响后续 UI）
    }
  }
  if (provider === "openuserjs") {
    return urlHost ? `${OpenUserJS}?q=${encodeURIComponent(urlHost)}` : OpenUserJS;
  }
  // www.google.com -> google.com
  urlHost = /[^.]+\.[^.]+$/.exec(urlHost)?.[0] || urlHost;
  return urlHost ? `${GreasyForkScripts}/by-site/${encodeURI(urlHost)}` : `${GreasyForkScripts}/`;
};
