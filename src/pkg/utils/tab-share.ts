// 分享标签页：清理追踪参数并生成可粘贴的列表

// 任意站点都会移除的追踪参数（小写比较）
const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "gclsrc",
  "dclid",
  "gbraid",
  "wbraid",
  "msclkid",
  "yclid",
  "twclid",
  "ttclid",
  "li_fat_id",
  "igshid",
  "igsh",
  "srsltid",
  "mc_cid",
  "mc_eid",
  "_ga",
  "_gl",
  "_hsenc",
  "_hsmi",
  "__hstc",
  "__hssc",
  "__hsfp",
  "hsctatracking",
  "mkt_tok",
  "oly_anon_id",
  "oly_enc_id",
  "vero_id",
  "vero_conv",
  "wickedid",
  "rb_clickid",
  "s_cid",
  "_branch_match_id",
  "_branch_referrer",
  "ref_src",
  "ref_url",
]);

const TRACKING_PREFIXES = ["utm_", "pk_", "mtm_"];

// 仅在特定站点有追踪含义的参数；其他站点上可能是正常参数
const onHost =
  (...hosts: string[]) =>
  (hostname: string) =>
    hosts.some((h) => hostname === h || hostname.endsWith(`.${h}`));

const isAmazon = (hostname: string) => /(^|\.)amazon\.[a-z.]+$/.test(hostname);

const SITE_PARAMS: { match: (hostname: string) => boolean; params: string[]; prefixes?: string[] }[] = [
  { match: onHost("youtube.com", "youtu.be"), params: ["si", "feature", "pp"] },
  { match: onHost("spotify.com"), params: ["si", "context"] },
  { match: onHost("x.com", "twitter.com"), params: ["s", "t"] },
  { match: onHost("reddit.com"), params: ["share_id", "rdt"] },
  { match: onHost("linkedin.com"), params: ["trk", "trackingid", "lipi", "rcm"] },
  {
    match: isAmazon,
    params: ["crid", "qid", "sr", "sprefix", "dib", "dib_tag", "_encoding", "psc", "linkcode", "tag", "content-id"],
    prefixes: ["pd_rd_", "pf_rd_", "ref_"],
  },
];

/**
 * 移除链接中的追踪参数；非 http(s) 或无法解析的链接原样返回
 */
const decodeParamName = (name: string) => {
  try {
    return decodeURIComponent(name.replace(/\+/g, " "));
  } catch {
    return name;
  }
};

export const cleanUrl = (raw: string): string => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return raw;

  const hostname = url.hostname.toLowerCase();
  const siteRules = SITE_PARAMS.filter((r) => r.match(hostname));
  const isTracking = (name: string) => {
    const key = name.toLowerCase();
    if (TRACKING_PARAMS.has(key) || TRACKING_PREFIXES.some((p) => key.startsWith(p))) return true;
    return siteRules.some((r) => r.params.includes(key) || r.prefixes?.some((p) => key.startsWith(p)));
  };

  // 按原始片段过滤，保留剩余参数的原始编码（避免 URLSearchParams 重新序列化破坏签名等）
  const segments = url.search.slice(1).split("&");
  const kept = segments.filter((seg) => !isTracking(decodeParamName(seg.split("=")[0])));
  if (kept.length !== segments.length) {
    url.search = kept.some(Boolean) ? `?${kept.join("&")}` : "";
  }
  if (isAmazon(hostname)) {
    // Amazon 把追踪信息放在 /ref=... 路径段中
    url.pathname = url.pathname.replace(/\/ref=[^/]*$/, "");
  }

  return url.toString();
};

/** 可分享的标签：只保留 http(s) 页面 */
export const webTabs = (tabs: chrome.tabs.Tab[]): chrome.tabs.Tab[] =>
  tabs.filter((t) => t.id !== undefined && /^https?:/i.test(t.url || ""));

/** 默认勾选：多选时取选中的可分享标签，否则全部；需传入窗口的全部标签，选中的非网页标签也算多选 */
export const defaultShareSelection = (tabs: chrome.tabs.Tab[]): Set<number> => {
  const highlighted = tabs.filter((t) => t.highlighted);
  const picked = highlighted.length > 1 ? webTabs(highlighted) : [];
  return new Set((picked.length ? picked : webTabs(tabs)).map((t) => t.id!));
};

export type TabSortMode = "tab" | "title" | "site";

const TAB_SORT_MODES: TabSortMode[] = ["tab", "title", "site"];

export const toTabSortMode = (value: unknown): TabSortMode =>
  TAB_SORT_MODES.includes(value as TabSortMode) ? (value as TabSortMode) : "tab";

const siteOf = (url: string | undefined) => {
  try {
    return new URL(url || "").hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

const compareText = (a: string | undefined, b: string | undefined) =>
  (a || "").localeCompare(b || "", undefined, { sensitivity: "base", numeric: true });

/** 按模式排序，返回新数组；"tab" 保持标签栏顺序 */
export const sortTabs = (tabs: chrome.tabs.Tab[], mode: TabSortMode): chrome.tabs.Tab[] => {
  if (mode === "title") return [...tabs].sort((a, b) => compareText(a.title, b.title));
  if (mode === "site")
    return [...tabs].sort((a, b) => compareText(siteOf(a.url), siteOf(b.url)) || compareText(a.title, b.title));
  return [...tabs];
};

const escapeMarkdownText = (s: string) => s.replace(/([\\[\]<>])/g, "\\$1");
const escapeMarkdownUrl = (s: string) => s.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/ /g, "%20");
const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * 生成分享内容：text 为 Markdown 列表，html 供富文本编辑器粘贴为链接
 */
export const formatTabList = (tabs: { title?: string; url: string }[]): { text: string; html: string } => {
  const items = tabs.map((t) => {
    const url = cleanUrl(t.url);
    return { url, title: t.title?.trim() || url };
  });
  const text = items.map((i) => `- [${escapeMarkdownText(i.title)}](${escapeMarkdownUrl(i.url)})`).join("\n");
  const html = `<ul>${items.map((i) => `<li><a href="${escapeHtml(i.url)}">${escapeHtml(i.title)}</a></li>`).join("")}</ul>`;
  return { text, html };
};

/** 以纯文本（Markdown）与 HTML 两种格式写入剪贴板 */
export const copyTabList = async (tabs: { title?: string; url: string }[]): Promise<void> => {
  const { text, html } = formatTabList(tabs);
  await navigator.clipboard.write([
    new ClipboardItem({
      "text/plain": new Blob([text], { type: "text/plain" }),
      "text/html": new Blob([html], { type: "text/html" }),
    }),
  ]);
};
