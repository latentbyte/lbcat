import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import metadata from "./amo-metadata.json" with { type: "json" };

// AMO 只接受这些站点作为 contributions_url（mozilla/addons-server constants/base.py VALID_CONTRIBUTION_DOMAINS），
// 其他站点会让 web-ext sign 的 PUT addon 请求整体失败
const contributionDomains = [
  "buymeacoffee.com",
  "donate.mozilla.org",
  "flattr.com",
  "github.com",
  "ko-fi.com",
  "liberapay.com",
  "www.micropayment.de",
  "opencollective.com",
  "www.patreon.com",
  "www.paypal.com",
  "paypal.me",
];

const supportUrl = "https://latentbyte.com/support-us?app=lbcat&utm_source=lbcat&utm_medium=amo&utm_campaign=support";

describe("AMO 上架元数据", () => {
  it("just amo-submit 把 scripts/amo-metadata.json 交给 web-ext sign", () => {
    const justfile = readFileSync("justfile", "utf8");
    const recipe = justfile.slice(justfile.indexOf("\namo-submit:"), justfile.indexOf("\namo-publish"));
    expect(recipe).toContain("web-ext sign --channel listed");
    expect(recipe).toContain("--amo-metadata scripts/amo-metadata.json");
  });

  it("摘要不超过 AMO 的 250 字符上限", () => {
    expect(metadata.summary["en-US"].length).toBeLessThanOrEqual(250);
  });

  it("描述以免费说明和赞助链接结尾", () => {
    expect(metadata.description["en-US"].endsWith(`you can support it at ${supportUrl}.`)).toBe(true);
  });

  it("contributions_url 只能用 AMO 允许的站点", () => {
    const url = (metadata as { contributions_url?: string }).contributions_url;
    if (url === undefined) return;
    expect(contributionDomains).toContain(new URL(url).hostname);
  });
});
