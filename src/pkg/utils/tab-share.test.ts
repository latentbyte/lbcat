import { describe, it, expect } from "vitest";
import { cleanUrl, formatTabList, pickShareTabs } from "./tab-share";

describe.concurrent("cleanUrl", () => {
  it("移除 utm_ 前缀及常见点击追踪参数，保留其他参数与片段", () => {
    expect(cleanUrl("https://example.com/a?id=7&utm_source=x&UTM_Medium=y&fbclid=1&gclid=2&msclkid=3&q=hi#sec")).toBe(
      "https://example.com/a?id=7&q=hi#sec"
    );
  });

  it("全部参数都被移除时去掉问号", () => {
    expect(cleanUrl("https://example.com/path?utm_campaign=z&_ga=1&mc_eid=2")).toBe("https://example.com/path");
  });

  it("只在对应站点移除站点专属参数", () => {
    expect(cleanUrl("https://www.youtube.com/watch?v=abc&si=track&feature=share")).toBe(
      "https://www.youtube.com/watch?v=abc"
    );
    expect(cleanUrl("https://youtu.be/abc?si=track&t=30")).toBe("https://youtu.be/abc?t=30");
    expect(cleanUrl("https://open.spotify.com/track/1?si=track")).toBe("https://open.spotify.com/track/1");
    expect(cleanUrl("https://x.com/u/status/1?s=20&t=abc")).toBe("https://x.com/u/status/1");
    expect(cleanUrl("https://other.com/p?si=keep&s=keep")).toBe("https://other.com/p?si=keep&s=keep");
  });

  it("清理 Amazon 链接的 ref 路径段与追踪参数", () => {
    expect(cleanUrl("https://www.amazon.com/Some-Item/dp/B000123/ref=sr_1_3?crid=X&keywords=k&qid=1&sr=8-3&th=1")).toBe(
      "https://www.amazon.com/Some-Item/dp/B000123?keywords=k&th=1"
    );
  });

  it("非 http(s) 或无效链接原样返回", () => {
    expect(cleanUrl("chrome://extensions/?utm_source=x")).toBe("chrome://extensions/?utm_source=x");
    expect(cleanUrl("not a url")).toBe("not a url");
  });

  it("保留文本片段锚点", () => {
    expect(cleanUrl("https://example.com/?utm_source=a#:~:text=hello")).toBe("https://example.com/#:~:text=hello");
  });
});

describe.concurrent("pickShareTabs", () => {
  const tab = (url: string, highlighted = false) => ({ url, title: url, highlighted }) as chrome.tabs.Tab;

  it("多选标签时只取选中的标签", () => {
    const tabs = [tab("https://a.com", true), tab("https://b.com"), tab("https://c.com", true)];
    expect(pickShareTabs(tabs).map((t) => t.url)).toEqual(["https://a.com", "https://c.com"]);
  });

  it("只有一个选中标签时取整个窗口，并跳过非 http(s) 页面", () => {
    const tabs = [tab("https://a.com", true), tab("chrome://newtab/"), tab("http://b.com"), tab("")];
    expect(pickShareTabs(tabs).map((t) => t.url)).toEqual(["https://a.com", "http://b.com"]);
  });
});

describe.concurrent("formatTabList", () => {
  it("生成 Markdown 文本与 HTML 链接列表，并转义特殊字符", () => {
    const { text, html } = formatTabList([
      { title: "A [draft] <b>", url: "https://a.com/x?utm_source=1&k=v" },
      { title: "", url: "https://b.com/" },
    ]);
    expect(text).toBe("- [A \\[draft\\] <b>](https://a.com/x?k=v)\n- [https://b.com/](https://b.com/)");
    expect(html).toBe(
      '<ul><li><a href="https://a.com/x?k=v">A [draft] &lt;b&gt;</a></li>' +
        '<li><a href="https://b.com/">https://b.com/</a></li></ul>'
    );
  });

  it("链接中的括号会被编码，避免破坏 Markdown", () => {
    expect(formatTabList([{ title: "W", url: "https://en.wikipedia.org/wiki/A_(b)" }]).text).toBe(
      "- [W](https://en.wikipedia.org/wiki/A_%28b%29)"
    );
  });
});
