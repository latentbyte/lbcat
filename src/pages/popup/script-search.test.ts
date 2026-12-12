import { describe, expect, it } from "vitest";
import { scriptSearchUrl, toScriptProvider } from "./script-search";

describe("弹窗的脚本站点搜索", () => {
  it("按站点指向 Greasy Fork 的对应页面", () => {
    expect(scriptSearchUrl("https://www.google.com/search?q=x", "greasyfork")).toBe(
      "https://greasyfork.org/scripts/by-site/google.com"
    );
  });

  it("保留带第二级后缀的站点，不只取最后两段", () => {
    // 只取最后两段会把整站指到 co.uk，那是另一个站点
    expect(scriptSearchUrl("https://www.example.co.uk/a", "greasyfork")).toBe(
      "https://greasyfork.org/scripts/by-site/example.co.uk"
    );
    expect(scriptSearchUrl("https://news.ycombinator.com/", "greasyfork")).toBe(
      "https://greasyfork.org/scripts/by-site/ycombinator.com"
    );
  });

  it("IP 与单段主机原样保留", () => {
    expect(scriptSearchUrl("http://192.168.1.5/admin", "greasyfork")).toBe(
      "https://greasyfork.org/scripts/by-site/192.168.1.5"
    );
    expect(scriptSearchUrl("http://localhost:3000/", "greasyfork")).toBe(
      "https://greasyfork.org/scripts/by-site/localhost"
    );
  });

  it("没有网页地址时回到站点首页，OpenUserJS 用完整主机", () => {
    expect(scriptSearchUrl("chrome://extensions", "greasyfork")).toBe("https://greasyfork.org/scripts/");
    expect(scriptSearchUrl("https://www.example.co.uk/a", "openuserjs")).toBe(
      "https://openuserjs.org/?q=www.example.co.uk"
    );
  });

  it("旧版本保存的 provider 回退到 Greasy Fork", () => {
    expect(toScriptProvider("scriptcat")).toBe("greasyfork");
    expect(toScriptProvider("openuserjs")).toBe("openuserjs");
  });
});
