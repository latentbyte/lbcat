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
  { match: onHost("instagram.com", "threads.net"), params: ["img_index"] },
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

  for (const name of [...new Set(url.searchParams.keys())]) {
    if (isTracking(name)) url.searchParams.delete(name);
  }
  if (isAmazon(hostname)) {
    // Amazon 把追踪信息放在 /ref=... 路径段中
    url.pathname = url.pathname.replace(/\/ref=[^/]*$/, "");
  }

  const out = url.toString();
  // searchParams 清空后 URL 会保留 "?"；去掉它
  return url.search ? out : out.replace(/\?(?=#|$)/, "");
};

/**
 * 选出要分享的标签：多选时取选中的标签，否则取整个窗口；只保留 http(s) 页面
 */
export const pickShareTabs = (tabs: chrome.tabs.Tab[]): chrome.tabs.Tab[] => {
  const web = tabs.filter((t) => /^https?:/i.test(t.url || ""));
  const highlighted = web.filter((t) => t.highlighted);
  return highlighted.length > 1 ? highlighted : web;
};

const escapeMarkdownText = (s: string) => s.replace(/([\\[\]])/g, "\\$1");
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
