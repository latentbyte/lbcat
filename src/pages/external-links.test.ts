import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AllowUserScriptsGuide,
  AllowUserScriptsToggleGuide,
  DeveloperModeGuide,
  FirefoxUserScriptsGuide,
  GreasyForkScripts,
  OpenUserJS,
  ProductPage,
  ProductTipPage,
  ProjectIssues,
  ProjectRepo,
  UpstreamDocsSite,
  UserscriptsGuide,
} from "@App/app/const";
import { scriptSearchUrl, toScriptProvider } from "./popup/script-search";

// 帮助、文档、社区和脚本站链接：LB 自有页面优先，其余用中立站点，上游 API 文档需标注"上游"
describe("外部链接目标", () => {
  it("帮助链接指向 LBcat 自有页面", () => {
    expect(ProjectRepo).toBe("https://github.com/latentbyte/lbcat");
    expect(ProjectIssues).toBe("https://github.com/latentbyte/lbcat/issues");
    expect(ProductPage).toBe("https://latentbyte.com/products/lbcat");
    expect(ProductTipPage).toBe("https://latentbyte.com/products/lbcat#product-support-heading");
    expect(UserscriptsGuide).toBe("https://github.com/latentbyte/lbcat#userscripts");
    expect(AllowUserScriptsGuide).toBe("https://github.com/latentbyte/lbcat#allow-user-scripts");
    expect(AllowUserScriptsToggleGuide).toBe("https://github.com/latentbyte/lbcat#allow-user-scripts-toggle");
    expect(DeveloperModeGuide).toBe("https://github.com/latentbyte/lbcat#developer-mode");
    expect(FirefoxUserScriptsGuide).toBe("https://github.com/latentbyte/lbcat#firefox");
    expect(UpstreamDocsSite).toBe("https://docs.scriptcat.org");
    expect(GreasyForkScripts).toBe("https://greasyfork.org/scripts");
    expect(OpenUserJS).toBe("https://openuserjs.org/");
  });

  it("README 含有链接锚点对应的标题", () => {
    // GitHub 标题锚点：小写、去标点、空格转连字符
    const slugs = readFileSync("README.md", "utf8")
      .split("\n")
      .filter((line) => /^#{2,3} /.test(line))
      .map((line) =>
        line
          .replace(/^#+ /, "")
          .toLowerCase()
          .replace(/[^\w\s-]/g, "")
          .replace(/\s/g, "-")
      );
    const anchors = [
      UserscriptsGuide,
      AllowUserScriptsGuide,
      AllowUserScriptsToggleGuide,
      DeveloperModeGuide,
      FirefoxUserScriptsGuide,
    ].map((url) => url.split("#")[1]);
    expect(anchors.filter((anchor) => !slugs.includes(anchor))).toEqual([]);
  });
});

describe("弹窗获取脚本", () => {
  it("按当前站点搜索 Greasy Fork 与 OpenUserJS", () => {
    expect(scriptSearchUrl("https://www.google.com/search", "greasyfork")).toBe(
      "https://greasyfork.org/scripts/by-site/google.com"
    );
    expect(scriptSearchUrl("https://www.google.com/search", "openuserjs")).toBe(
      "https://openuserjs.org/?q=www.google.com"
    );
  });

  it("非网页地址打开脚本站首页", () => {
    expect(scriptSearchUrl("chrome://extensions", "greasyfork")).toBe("https://greasyfork.org/scripts/");
    expect(scriptSearchUrl("", "openuserjs")).toBe("https://openuserjs.org/");
  });

  it("旧版保存的 scriptcat 回退到 Greasy Fork", () => {
    expect(toScriptProvider("scriptcat")).toBe("greasyfork");
    expect(toScriptProvider(undefined)).toBe("greasyfork");
    expect(toScriptProvider("openuserjs")).toBe("openuserjs");
  });
});

describe("界面不再链接上游站点", () => {
  // 安装流程兼容（scripts.ts、MainLayout、utils.tsx）不在此列
  const linkSources = [
    "src/pages/components/layout/Sider.tsx",
    "src/pages/popup/App.tsx",
    "src/pages/popup/script-search.ts",
    "src/pages/components/PopupWarnings/index.tsx",
    "src/pages/options/routes/Setting.tsx",
    "src/pages/components/RuntimeSetting/index.tsx",
  ];
  const upstreamHost = /scriptcat\.org|github\.com\/scriptscat|tampermonkey\.net\.cn/;

  it("帮助菜单、弹窗和设置页不硬编码上游链接", () => {
    expect(linkSources.filter((path) => upstreamHost.test(readFileSync(path, "utf8")))).toEqual([]);
  });

  // 上游标注：每种语言的"上游"写法
  const upstreamLabel = /upstream|上游|アップストリーム/i;
  // 旧版迁移说明与安装页示例属于兼容，不算帮助链接
  const compatKeys = new Set(["migration_confirm_message", "import_script_placeholder"]);
  const locales = readdirSync("src/locales", { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  it.each(locales)("%s 文案里的上游链接都标注为上游", (locale) => {
    const strings = JSON.parse(readFileSync(join("src/locales", locale, "translation.json"), "utf8")) as Record<
      string,
      string
    >;
    const offenders = Object.entries(strings)
      .filter(([key, text]) => !compatKeys.has(key) && upstreamHost.test(text))
      .filter(([, text]) => {
        const withoutDocs = text.replace(/https:\/\/docs\.scriptcat\.org[^"\s]*/g, "");
        return upstreamHost.test(withoutDocs) || !upstreamLabel.test(text);
      })
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  it.each(locales)("%s 有打赏提示文案", (locale) => {
    const strings = JSON.parse(readFileSync(join("src/locales", locale, "translation.json"), "utf8"));
    for (const key of ["text", "link", "dismiss"]) {
      expect(strings.browser_control.tip[key]).toEqual(expect.any(String));
    }
  });

  it.each(locales)("%s 启用用户脚本提示链接到 README", (locale) => {
    const strings = JSON.parse(readFileSync(join("src/locales", locale, "translation.json"), "utf8")) as Record<
      string,
      string
    >;
    for (const key of [
      "develop_mode_guide",
      "userscripts_permission_guide",
      "allow_user_script_guide",
      "lower_version_browser_guide",
    ]) {
      expect(strings[key]).toContain('href="{{guideUrl}}"');
    }
  });
});
