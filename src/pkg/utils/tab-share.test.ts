import { describe, it, expect } from "vitest";
import { cleanUrl, defaultShareSelection, formatTabList, sortTabs, toTabSortMode, webTabs } from "./tab-share";

describe.concurrent("cleanUrl", () => {
  it("移除 utm_ 前缀及常见点击追踪参数，保留其他参数与片段", () => {
    expect(cleanUrl("https://example.com/a?id=7&utm_source=x&UTM_Medium=y&fbclid=1&gclid=2&msclkid=3&q=hi#sec")).toBe(
      "https://example.com/a?id=7&q=hi#sec"
    );
  });

  it("保留剩余参数的原始编码，不重新序列化", () => {
    expect(cleanUrl("https://example.com/s?q=hello%20world&utm_source=x&sig=AbC%2f123&flag&x=~&y=a+b")).toBe(
      "https://example.com/s?q=hello%20world&sig=AbC%2f123&flag&x=~&y=a+b"
    );
  });

  it("没有追踪参数时原样返回", () => {
    expect(cleanUrl("https://example.com/s?q=a%20b&&z")).toBe("https://example.com/s?q=a%20b&&z");
  });

  it("保留 Instagram 多图帖的图片序号", () => {
    expect(cleanUrl("https://www.instagram.com/p/XYZ/?img_index=2&utm_source=ig")).toBe(
      "https://www.instagram.com/p/XYZ/?img_index=2"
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

describe.concurrent("webTabs / defaultShareSelection", () => {
  const tab = (id: number, url: string, highlighted = false) =>
    ({ id, url, title: url, highlighted }) as chrome.tabs.Tab;

  it("只保留 http(s) 页面", () => {
    const tabs = [tab(1, "https://a.com"), tab(2, "chrome://newtab/"), tab(3, "http://b.com"), tab(4, "")];
    expect(webTabs(tabs).map((t) => t.id)).toEqual([1, 3]);
  });

  it("多选标签时默认只勾选选中的标签", () => {
    const tabs = [tab(1, "https://a.com", true), tab(2, "https://b.com"), tab(3, "https://c.com", true)];
    expect([...defaultShareSelection(tabs)]).toEqual([1, 3]);
  });

  it("选中的标签里有非网页标签时仍只勾选选中的网页", () => {
    const tabs = [tab(1, "https://a.com", true), tab(2, "https://b.com"), tab(3, "chrome://settings/", true)];
    expect([...defaultShareSelection(tabs)]).toEqual([1]);
  });

  it("只有一个选中标签时默认勾选全部", () => {
    const tabs = [tab(1, "https://a.com", true), tab(2, "https://b.com")];
    expect([...defaultShareSelection(tabs)]).toEqual([1, 2]);
  });
});

describe.concurrent("formatTabList", () => {
  it("生成 Markdown 文本与 HTML 链接列表，并转义特殊字符", () => {
    const { text, html } = formatTabList([
      { title: "A [draft] <img src=x onerror=alert(1)>", url: "https://a.com/x?utm_source=1&k=v" },
      { title: "", url: "https://b.com/" },
    ]);
    expect(text).toBe(
      "- [A \\[draft\\] \\<img src=x onerror=alert(1)\\>](https://a.com/x?k=v)\n- [https://b.com/](https://b.com/)"
    );
    expect(html).toBe(
      '<ul><li><a href="https://a.com/x?k=v">A [draft] &lt;img src=x onerror=alert(1)&gt;</a></li>' +
        '<li><a href="https://b.com/">https://b.com/</a></li></ul>'
    );
  });

  it("链接中的括号会被编码，避免破坏 Markdown", () => {
    expect(formatTabList([{ title: "W", url: "https://en.wikipedia.org/wiki/A_(b)" }]).text).toBe(
      "- [W](https://en.wikipedia.org/wiki/A_%28b%29)"
    );
  });
});

describe.concurrent("sortTabs", () => {
  const tab = (id: number, url: string, title: string) => ({ id, url, title }) as chrome.tabs.Tab;
  const tabs = [
    tab(1, "https://www.zeta.com/b", "beta"),
    tab(2, "https://alpha.com/", "Gamma"),
    tab(3, "https://zeta.com/a", "alpha"),
  ];

  it("标签顺序模式保持原有顺序且不修改原数组", () => {
    expect(sortTabs(tabs, "tab").map((t) => t.id)).toEqual([1, 2, 3]);
  });

  it("按标题排序（忽略大小写）", () => {
    expect(sortTabs(tabs, "title").map((t) => t.id)).toEqual([3, 1, 2]);
    expect(tabs.map((t) => t.id)).toEqual([1, 2, 3]);
  });

  it("按站点排序时忽略 www. 前缀，同站点内按标题排序", () => {
    expect(sortTabs(tabs, "site").map((t) => t.id)).toEqual([2, 3, 1]);
  });

  it("未知的排序值回退到标签顺序", () => {
    expect(toTabSortMode("title")).toBe("title");
    expect(toTabSortMode("bogus")).toBe("tab");
    expect(toTabSortMode(undefined)).toBe("tab");
  });
});
