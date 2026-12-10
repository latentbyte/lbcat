import { beforeEach, describe, expect, it } from "vitest";
import {
  allowOnce,
  checkScriptHosts,
  checkUrl,
  consumeAllowance,
  DOMAIN_RULES_KEY,
  type DomainRules,
  forgetDomainTab,
  grantTab,
  lastBlock,
  loadDomainRules,
  parseDomainRule,
  parseDomainRules,
  recordBlock,
  saveDomainRules,
} from "./domain-policy";

const block = (...rules: string[]): DomainRules => ({ mode: "blocklist", rules });
const allow = (...rules: string[]): DomainRules => ({ mode: "allowlist", rules });

describe("parseDomainRule", () => {
  it("空行与 # 注释被忽略", () => {
    expect(parseDomainRule("")).toBeNull();
    expect(parseDomainRule("   ")).toBeNull();
    expect(parseDomainRule("# 工作邮箱")).toBeNull();
  });

  it("去掉首尾空白并转小写，保留原文作为 source", () => {
    expect(parseDomainRule("  Mail.Google.COM ")).toEqual({
      pattern: { source: "Mail.Google.COM", host: "mail.google.com", wildcard: false },
    });
  });

  it("解析通配与端口", () => {
    expect(parseDomainRule("*.stripe.com")).toEqual({
      pattern: { source: "*.stripe.com", host: "stripe.com", wildcard: true },
    });
    expect(parseDomainRule("localhost:3000")).toEqual({
      pattern: { source: "localhost:3000", host: "localhost", wildcard: false, port: "3000" },
    });
    expect(parseDomainRule("[::1]:8080")).toEqual({
      pattern: { source: "[::1]:8080", host: "[::1]", wildcard: false, port: "8080" },
    });
    expect(parseDomainRule("[::1]")).toEqual({ pattern: { source: "[::1]", host: "[::1]", wildcard: false } });
  });

  it("粘贴的完整网址只取主机", () => {
    expect(parseDomainRule("https://console.aws.amazon.com/billing?x=1")).toEqual({
      pattern: {
        source: "https://console.aws.amazon.com/billing?x=1",
        host: "console.aws.amazon.com",
        wildcard: false,
      },
    });
  });

  it("国际化域名转为 punycode", () => {
    expect(parseDomainRule("bücher.de")).toMatchObject({ pattern: { host: "xn--bcher-kva.de" } });
  });

  it("无效写法返回错误", () => {
    for (const line of [
      "mail.*.com",
      "*",
      "exa mple.com",
      "user@example.com",
      "example.com:0",
      "example.com:99999",
      "a..b",
      // 不带方括号的 IPv6 会被拆成主机加端口
      "fe80::1",
      "fe80::1:8080",
      "2001:db8::",
      "[::1]:80:90",
    ]) {
      expect(parseDomainRule(line), line).toHaveProperty("error");
    }
  });

  it("parseDomainRules 分出有效规则与无效行", () => {
    const result = parseDomainRules(["example.com", "", "# note", " bad host ", "*.test.dev"]);
    expect(result.patterns.map((pattern) => pattern.source)).toEqual(["example.com", "*.test.dev"]);
    expect(result.invalid).toEqual(["bad host"]);
  });
});

describe("checkUrl", () => {
  it("拦截名单为空时全部放行", () => {
    expect(checkUrl("https://example.com/", block())).toEqual({ allowed: true, host: "example.com" });
  });

  it("精确主机只匹配自己，不匹配子域名", () => {
    const rules = block("example.com");
    expect(checkUrl("https://example.com/path", rules)).toEqual({
      allowed: false,
      host: "example.com",
      rule: "example.com",
    });
    expect(checkUrl("http://EXAMPLE.com:8080/", rules).allowed).toBe(false);
    expect(checkUrl("https://www.example.com/", rules).allowed).toBe(true);
    expect(checkUrl("https://notexample.com/", rules).allowed).toBe(true);
  });

  it("通配匹配任意子域名和主域名本身", () => {
    const rules = block("*.stripe.com");
    expect(checkUrl("https://dashboard.stripe.com/", rules)).toEqual({
      allowed: false,
      host: "dashboard.stripe.com",
      rule: "*.stripe.com",
    });
    expect(checkUrl("https://a.b.stripe.com/", rules).allowed).toBe(false);
    expect(checkUrl("https://stripe.com/", rules).allowed).toBe(false);
    expect(checkUrl("https://evilstripe.com/", rules).allowed).toBe(true);
  });

  it("带端口的规则只匹配该端口，默认端口按协议推断", () => {
    expect(checkUrl("http://localhost:3000/", block("localhost:3000")).allowed).toBe(false);
    expect(checkUrl("http://localhost:4000/", block("localhost:3000")).allowed).toBe(true);
    expect(checkUrl("https://example.com/", block("example.com:443")).allowed).toBe(false);
    expect(checkUrl("http://example.com/", block("example.com:443")).allowed).toBe(true);
  });

  it("允许名单只有 localhost 时只放行 localhost", () => {
    const rules = allow("localhost");
    expect(checkUrl("http://localhost:5173/app", rules)).toEqual({
      allowed: true,
      host: "localhost",
      rule: "localhost",
    });
    expect(checkUrl("https://example.com/", rules)).toEqual({ allowed: false, host: "example.com" });
    expect(checkUrl("http://127.0.0.1/", rules).allowed).toBe(false);
    expect(checkUrl("http://127.0.0.1:8000/", allow("localhost", "127.0.0.1")).allowed).toBe(true);
  });

  it("允许名单为空时拦截所有网站", () => {
    expect(checkUrl("https://example.com/", allow("# nothing yet")).allowed).toBe(false);
  });

  it("主机名末尾的点不能绕过规则", () => {
    expect(checkUrl("https://example.com./", block("example.com"))).toEqual({
      allowed: false,
      host: "example.com",
      rule: "example.com",
    });
    expect(checkUrl("https://example.com%2e/", block("example.com")).allowed).toBe(false);
    expect(checkUrl("https://dash.x.com./", block("*.x.com")).allowed).toBe(false);
    expect(checkUrl("http://127.0.0.1./", block("127.0.0.1")).allowed).toBe(false);
    expect(checkUrl("http://localhost./", allow("localhost")).allowed).toBe(true);
    expect(checkUrl("https://example.com./", block("example.com.")).allowed).toBe(false);
  });

  it("带下划线的主机名也能写成规则", () => {
    expect(checkUrl("https://foo_bar.example.com/", block("foo_bar.example.com")).allowed).toBe(false);
  });

  it("无效规则被忽略", () => {
    expect(checkUrl("https://example.com/", block("exa mple.com")).allowed).toBe(true);
  });

  it("非 http(s) 地址、about:blank 与扩展页不受限制", () => {
    const rules = allow("localhost");
    for (const url of [
      "about:blank",
      "chrome://extensions/",
      "chrome-extension://abcdef/src/options.html",
      "moz-extension://1234/src/popup.html",
      "file:///home/user/a.html",
      "data:text/html,hi",
      "",
      "not a url",
    ]) {
      expect(checkUrl(url, rules), url).toEqual({ allowed: true, host: "" });
    }
  });
});

describe("checkScriptHosts", () => {
  const meta = (...lines: string[]) => lines;
  // 按元数据行拆出 @match/@include；@exclude 行不传入，检查只看包含规则
  const checkHosts = (lines: string[], connect: string[], rules: DomainRules) => {
    const tagged = (tag: string) =>
      lines.filter((line) => line.startsWith(`@${tag} `)).map((line) => line.slice(tag.length + 2));
    return checkScriptHosts({ match: tagged("match"), include: tagged("include"), connect }, rules);
  };

  it("拦截名单命中 @match 主机时拒绝并指出规则", () => {
    expect(checkHosts(meta("@match https://mail.example.com/*"), [], block("mail.example.com"))).toEqual({
      allowed: false,
      source: "@match https://mail.example.com/*",
      host: "mail.example.com",
      rule: "mail.example.com",
    });
    expect(checkHosts(meta("@match https://news.test/*"), [], block("mail.example.com")).allowed).toBe(true);
  });

  it("通配 @match 与子域规则、通配规则与子域 @match 互相重叠", () => {
    expect(checkHosts(meta("@match https://*.example.com/*"), [], block("mail.example.com"))).toMatchObject({
      allowed: false,
      host: "*.example.com",
      rule: "mail.example.com",
    });
    expect(checkHosts(meta("@match https://mail.example.com/*"), [], block("*.example.com"))).toMatchObject({
      allowed: false,
      rule: "*.example.com",
    });
    expect(checkHosts(meta("@match https://*.example.com/*"), [], block("*.mail.example.com")).allowed).toBe(false);
    expect(checkHosts(meta("@match https://*.other.com/*"), [], block("*.example.com")).allowed).toBe(true);
  });

  it("带端口的拦截规则也拦截同主机的 @match（match 不限端口）", () => {
    expect(checkHosts(meta("@match http://localhost/*"), [], block("localhost:3000")).allowed).toBe(false);
  });

  it("匹配所有站点的脚本在拦截名单非空时被拒绝，@exclude 不能豁免", () => {
    for (const line of ["@match *://*/*", "@match *", "@include *", "@include /mail\\.example\\.com/"]) {
      expect(
        checkHosts(meta(line, "@exclude https://mail.example.com/*"), [], block("mail.example.com"))
      ).toMatchObject({
        allowed: false,
        host: "every site",
        rule: "mail.example.com",
      });
    }
    expect(checkHosts(meta("@match *://*/*"), [], block()).allowed).toBe(true);
    expect(checkHosts(meta("@match *://*/*"), [], block("# comment", "")).allowed).toBe(true);
  });

  it("@include glob 的主机部分含通配时按所有站点处理", () => {
    // glob 的 * 可跨越 /，https://*.example.com/* 也能匹配 https://evil.test/x.example.com/
    expect(checkHosts(meta("@include https://*.example.com/*"), [], block("evil.test"))).toMatchObject({
      allowed: false,
      host: "every site",
    });
    expect(checkHosts(meta("@include *mail.example.com*"), [], block("mail.example.com")).allowed).toBe(false);
    expect(checkHosts(meta("@include https://mail.example.com/*"), [], block("mail.example.com"))).toMatchObject({
      allowed: false,
      source: "@include https://mail.example.com/*",
    });
    expect(checkHosts(meta("@include https://news.test/a*"), [], block("mail.example.com")).allowed).toBe(true);
  });

  it("拦截名单命中 @connect 时拒绝，@connect * 视为所有站点，self 忽略", () => {
    expect(checkHosts(meta("@match https://news.test/*"), ["Mail.Example.com"], block("mail.example.com"))).toEqual({
      allowed: false,
      source: "@connect Mail.Example.com",
      host: "*.mail.example.com",
      rule: "mail.example.com",
    });
    // @connect example.com 也放行其子域，因此与 mail.example.com 规则重叠
    expect(checkHosts([], ["example.com"], block("mail.example.com")).allowed).toBe(false);
    expect(checkHosts([], ["*"], block("mail.example.com"))).toMatchObject({
      allowed: false,
      host: "every site",
    });
    expect(checkHosts([], ["self", "news.test"], block("mail.example.com")).allowed).toBe(true);
  });

  it("允许名单要求每个主机都被覆盖", () => {
    expect(checkHosts(meta("@match https://news.test/*"), [], allow("example.com"))).toEqual({
      allowed: false,
      source: "@match https://news.test/*",
      host: "news.test",
    });
    expect(checkHosts(meta("@match https://example.com/*"), ["api.example.com"], allow("example.com")).allowed).toBe(
      false
    );
    expect(
      checkHosts(meta("@match https://*.example.com/*"), ["api.example.com"], allow("*.example.com")).allowed
    ).toBe(true);
    expect(checkHosts(meta("@match https://*.example.com/*"), [], allow("example.com")).allowed).toBe(false);
    expect(checkHosts(meta("@match https://example.com/*"), [], allow("example.com:8080")).allowed).toBe(false);
    expect(checkHosts(meta("@match *://*/*"), [], allow("*.example.com")).allowed).toBe(false);
    expect(checkHosts(meta("@match https://example.com/*"), [], allow()).allowed).toBe(false);
  });

  it("@connect self 覆盖脚本页面主机及其子域", () => {
    // self 放行页面主机的子域请求：example.com 页面可请求 mail.example.com
    expect(checkHosts(meta("@match https://example.com/*"), ["self"], block("mail.example.com"))).toEqual({
      allowed: false,
      source: "@connect self",
      host: "*.example.com",
      rule: "mail.example.com",
    });
    expect(checkHosts(meta("@match https://example.com/*"), ["self"], allow("example.com")).allowed).toBe(false);
    expect(checkHosts(meta("@match https://example.com/*"), ["self"], allow("*.example.com")).allowed).toBe(true);
    expect(checkHosts(meta("@include /example/"), ["self"], allow("*.example.com"))).toMatchObject({
      allowed: false,
      source: "@include /example/",
    });
    expect(checkHosts([], ["self"], block("mail.example.com")).allowed).toBe(true);
    // file: 页面的主机为空，self 可匹配末尾带点的任意主机
    expect(checkHosts(meta("@match file:///*"), ["self"], block("mail.example.com"))).toMatchObject({
      allowed: false,
      source: "@connect self",
      host: "every site",
    });
    expect(checkHosts(meta("@match file:///*"), [], block("mail.example.com")).allowed).toBe(true);
  });

  it("空的或无法解析的 @connect 按所有站点处理", () => {
    // 空值经后缀匹配可命中任意以点结尾的主机
    for (const value of ["", " ", "a*b.test"]) {
      expect(checkHosts([], [value], block("mail.example.com"))).toMatchObject({ allowed: false, host: "every site" });
    }
  });

  it("拒绝原因引用脚本原文而非改写后的模式", () => {
    expect(checkHosts(meta("@match http*://mail.example.com/*"), [], block("mail.example.com"))).toMatchObject({
      source: "@match http*://mail.example.com/*",
    });
    expect(checkHosts(meta("@include https://mail.example.tld/*"), [], block("mail.example.com"))).toMatchObject({
      source: "@include https://mail.example.tld/*",
      host: "every site",
    });
  });

  it("非 http(s) 的匹配与无匹配的脚本不受限制", () => {
    expect(checkHosts(meta("@match file:///home/*"), [], allow()).allowed).toBe(true);
    expect(checkHosts(meta("@include file:///*"), [], allow()).allowed).toBe(true);
    expect(checkHosts([], [], allow()).allowed).toBe(true);
  });
});

describe("loadDomainRules / saveDomainRules", () => {
  beforeEach(async () => {
    await chrome.storage.local.remove(DOMAIN_RULES_KEY);
  });

  it("未保存时默认拦截名单且无规则", async () => {
    expect(await loadDomainRules()).toEqual({ mode: "blocklist", rules: [] });
  });

  it("保存后原样读回，含注释行", async () => {
    await saveDomainRules({ mode: "allowlist", rules: ["# dev", "localhost"] });
    expect(await loadDomainRules()).toEqual({ mode: "allowlist", rules: ["# dev", "localhost"] });
  });

  it("存储内容损坏时回退到安全默认值", async () => {
    await chrome.storage.local.set({ [DOMAIN_RULES_KEY]: { mode: "everything", rules: ["a.com", 3, null] } });
    expect(await loadDomainRules()).toEqual({ mode: "blocklist", rules: ["a.com"] });
    await chrome.storage.local.set({ [DOMAIN_RULES_KEY]: "garbage" });
    expect(await loadDomainRules()).toEqual({ mode: "blocklist", rules: [] });
  });
});

describe("按标签放行与最近一次拦截", () => {
  beforeEach(async () => {
    await chrome.storage.session.clear();
  });

  it("本标签放行可反复通过，只作用于该标签与该主机", async () => {
    await grantTab(1, "example.com");
    expect(await consumeAllowance(1, "example.com")).toBe(true);
    expect(await consumeAllowance(1, "example.com")).toBe(true);
    expect(await consumeAllowance(2, "example.com")).toBe(false);
    expect(await consumeAllowance(1, "mail.example.com")).toBe(false);
  });

  it("放行一次只通过一次，之后再次拦截", async () => {
    await allowOnce(1, "example.com");
    expect(await consumeAllowance(1, "example.com")).toBe(true);
    expect(await consumeAllowance(1, "example.com")).toBe(false);
  });

  it("并发消耗放行一次时只有一个通过", async () => {
    await allowOnce(1, "example.com");
    const results = await Promise.all([consumeAllowance(1, "example.com"), consumeAllowance(1, "example.com")]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("标签关闭后放行与拦截记录都被清除", async () => {
    await grantTab(1, "example.com");
    await allowOnce(1, "bank.test");
    await recordBlock(1, "mail.test");
    await forgetDomainTab(1);
    expect(await consumeAllowance(1, "example.com")).toBe(false);
    expect(await consumeAllowance(1, "bank.test")).toBe(false);
    expect(await lastBlock(1)).toBeUndefined();
  });

  it("记录最近一次拦截，放行该主机后清除", async () => {
    expect(await lastBlock(1)).toBeUndefined();
    await recordBlock(1, "example.com");
    await recordBlock(1, "bank.test");
    expect(await lastBlock(1)).toMatchObject({ host: "bank.test", at: expect.any(Number) });
    expect(await lastBlock(2)).toBeUndefined();
    await grantTab(1, "example.com");
    expect(await lastBlock(1)).toMatchObject({ host: "bank.test" });
    await grantTab(1, "bank.test");
    expect(await lastBlock(1)).toBeUndefined();
    await recordBlock(1, "example.com");
    await allowOnce(1, "example.com");
    expect(await lastBlock(1)).toBeUndefined();
  });
});
