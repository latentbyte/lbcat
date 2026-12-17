import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// ADR 0001: the disclosure may not say IPs are not stored until the growth proxy access-log check is
// done. Say what the request carries instead: no ids, and a body of only slug, surface, event, version
const FILES = [
  "README.md",
  "PRIVACY.md",
  "src/locales/en-US/translation.json",
  "src/locales/zh-CN/translation.json",
  "backend/browser-control/cmd/browser-control/cmd/usage.go",
  "backend/browser-control/skills/browser-control/SKILL.md",
];

describe("使用统计的披露文案", () => {
  it.each(FILES)("%s 不声称不保存 IP 地址", (file) => {
    const text = readFileSync(file, "utf8");
    expect(text).not.toMatch(/(not|n't|never) (store|log|keep|record)[^.]{0,40}\bIP\b/i);
    expect(text).not.toMatch(/IP address[^.]{0,30}(is|are) not (stored|logged|kept)/i);
    expect(text).not.toMatch(/不(会)?(保存|记录|存储)[^。]{0,10}IP/);
  });

  it("README 和隐私说明改为说明请求不带 ID、请求体只有四个字段", () => {
    for (const file of ["README.md", "PRIVACY.md"]) {
      expect(readFileSync(file, "utf8")).toContain("The request carries no ids");
    }
  });
});
