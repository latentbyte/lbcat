/* global process */
import { existsSync, promises as fs } from "fs";
import { ZipWriter } from "web-jszipp";
import ChromeExtension from "crx";
import { execFileSync, execSync } from "child_process";
import manifest from "../src/manifest.json" with { type: "json" };
import packageInfo from "../package.json" with { type: "json" };
import semver from "semver";
import { resolveAgentEnabled, applyAgentManifest, firefoxRelease } from "./build-config.js";
import { pruneDist } from "./prune-dist.js";

// ============================================================================

// 目前 ScriptCat MV3 未正式支持 Firefox，
// 测试人员可修改 PACK_FIREFOX 为 true 作个人测试用途
const PACK_FIREFOX = true;

// ============================================================================

const zipMtime = new Date();

const addZipFile = async (zip, path, content) => {
  await zip.add({
    path,
    data: content,
    meta: { modifiedAt: zipMtime },
  });
};

// 判断是否为beta版本
const version = semver.parse(packageInfo.version);
if (!version) {
  throw new Error(`invalid package version: ${packageInfo.version}`);
}

// 正式版本屏蔽 agent 入口；LBcat 的浏览器控制仍需要 debugger 权限
// （与 rspack 构建一致，支持环境变量 SC_ENABLE_AGENT 覆盖）
const agentEnabled = resolveAgentEnabled({
  isDev: false,
  isBeta: version.prerelease.length > 0,
  envValue: process.env.SC_ENABLE_AGENT,
});
const browserControl = packageInfo.name === "lbcat";

const prereleaseName = version.prerelease[0]?.toString();
if (version.prerelease.length) {
  // 替换manifest中的版本
  let betaVersion = 1000;
  switch (prereleaseName) {
    case "alpha":
      // 第一位进1
      betaVersion += parseInt(version.prerelease[1] || "0", 10) + 1 || 1;
      break;
    case "beta":
      // 第三位进1
      betaVersion += 100 * (parseInt(version.prerelease[1] || "0", 10) + 1 || 1);
      break;
    case "az":
      betaVersion += 900;
      break;
    default:
      throw new Error("未知的版本类型");
  }
  manifest.version = `${version.major}.${version.minor}.${version.patch}.${betaVersion}`;
  manifest.version_name = packageInfo.version;
  manifest.name = prereleaseName === "az" ? `__MSG_scriptcat_az__` : `__MSG_scriptcat_beta__`;
} else {
  manifest.name = packageInfo.name === "lbcat" ? "LBcat" : "__MSG_scriptcat__";
  manifest.version = packageInfo.version;
  delete manifest.version_name;
}

// 处理configSystem version
let configSystem = (await fs.readFile("./src/app/const.ts", { encoding: "utf8" })).toString();
// 如果是由github action的分支触发的构建,在版本中再加上commit id
if (process.env.GITHUB_REF_TYPE === "branch") {
  configSystem = configSystem.replace(
    "ExtVersion = version;",
    `ExtVersion = \`\${version}+${process.env.GITHUB_SHA.substring(0, 7)}\`;`
  );
  await fs.writeFile("./src/app/const.ts", configSystem);
}

execSync("pnpm run build", { stdio: "inherit" });

// logo 在 rspack.config.ts 处理

// 处理firefox和chrome的zip压缩包

// 浅拷贝防止后续修改
const firefoxManifest = applyAgentManifest(
  { ...manifest, background: { ...manifest.background } },
  agentEnabled,
  "firefox",
  { browserControl }
);
const chromeManifest = applyAgentManifest(
  { ...manifest, background: { ...manifest.background } },
  agentEnabled,
  "chrome",
  { browserControl }
);

chromeManifest.optional_permissions = chromeManifest.optional_permissions.filter((val) => val !== "userScripts");
delete chromeManifest.background.scripts;

// Firefox MV3 不支持 "background" permission
firefoxManifest.optional_permissions = firefoxManifest.optional_permissions.filter((val) => val !== "background");
delete firefoxManifest.background.service_worker;
delete firefoxManifest.version_name;
delete firefoxManifest.sandbox;
delete firefoxManifest.incognito;
// firefox rejects these chrome-only required permissions
firefoxManifest.permissions = firefoxManifest.permissions.filter((val) => !["offscreen", "userScripts"].includes(val));
firefoxManifest.browser_specific_settings = {
  gecko: {
    id: firefoxRelease.addonId,
    // https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/userScripts#browser_compatibility
    // Firefox 142+ also covers Android support for data_collection_permissions
    strict_min_version: "142.0",
    // https://mzl.la/firefox-builtin-data-consent
    data_collection_permissions: {
      required: ["none"],
      optional: ["technicalAndInteraction"],
    },
  },
};

// 为 Firefox 添加激活工具栏按钮的快捷键
firefoxManifest.commands = {
  // mv3 的工具栏快捷键为 `_execute_action`，mv2 则是 `_execute_browser_action`
  _execute_action: {},
};

const chrome = new ZipWriter({ outputAs: "uint8array" });
const firefox = new ZipWriter({ outputAs: "uint8array" });

async function addDir(zip, localDir, toDir, filters) {
  const sub = async (localDir, toDir) => {
    const files = await fs.readdir(localDir);
    for (const file of files) {
      if (filters?.includes(file)) {
        continue;
      }
      const localPath = `${localDir}/${file}`;
      const toPath = `${toDir}${file}`;
      const stats = await fs.stat(localPath);
      if (stats.isDirectory()) {
        await sub(localPath, `${toPath}/`);
      } else {
        await addZipFile(zip, toPath, await fs.readFile(localPath));
      }
    }
  };
  await sub(localDir, toDir);
}

// 每个目标浏览器读自己的构建目录，缺哪个就先构建哪个
for (const target of ["chrome", "firefox"]) {
  if (!existsSync(`./dist/ext/${target}`)) {
    throw new Error(`dist/ext/${target} is missing; run "pnpm build:${target}" before packing`);
  }
}

await addZipFile(chrome, "manifest.json", JSON.stringify(chromeManifest));
await addZipFile(firefox, "manifest.json", JSON.stringify(firefoxManifest));

await Promise.all([
  addDir(chrome, "./dist/ext/chrome", "", ["manifest.json"]),
  addDir(firefox, "./dist/ext/firefox", "", ["manifest.json"]),
]);

// 导出zip包
await fs.writeFile(`./dist/${packageInfo.name}-${packageInfo.version}-chrome.zip`, await chrome.close());
console.log("wrote chrome zip");

if (PACK_FIREFOX) {
  await fs.writeFile(`./dist/${packageInfo.name}-${packageInfo.version}-firefox.zip`, await firefox.close());
  console.log("wrote firefox zip");
}

// 处理crx (skip when pem is missing)
try {
  const crx = new ChromeExtension({
    privateKey: await fs.readFile("./dist/scriptcat.pem", { encoding: "utf8" }),
  });
  await crx
    .load("./dist/ext/chrome")
    .then((crxFile) => crxFile.pack())
    .then((crxBuffer) => fs.writeFile(`./dist/${packageInfo.name}-${packageInfo.version}-chrome.crx`, crxBuffer));
} catch (err) {
  console.warn(`skipping crx build: ${err.message}`);
}

// 源码包（Mozilla 审核用）
execFileSync(process.execPath, ["./scripts/mozilla-source.mjs"], { stdio: "inherit" });

// 只保留当前及之前两个版本的产物
for (const file of pruneDist({ name: packageInfo.name, currentVersion: packageInfo.version })) {
  console.log(`removed dist/${file}`);
}
