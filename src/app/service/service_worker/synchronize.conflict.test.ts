import { beforeEach, describe, expect, it, vi } from "vitest";
import { initTestEnv } from "@Tests/utils";
import type FileSystem from "@Packages/filesystem/filesystem";
import type { CloudSyncConfig } from "@App/pkg/config/config";
import { cacheInstance } from "@App/app/cache";
import { type Script, ScriptDAO } from "@App/app/repo/scripts";
import { LocalStorageDAO } from "@App/app/repo/localStorage";
import { stackAsyncTask } from "@App/pkg/utils/async_queue";
import { md5OfText } from "@App/pkg/utils/crypto";
import { prepareScriptByCode } from "@App/pkg/utils/script";
import { initLanguage } from "@App/locales/locales";
import { SynchronizeService } from "./synchronize";

initTestEnv();
initLanguage("en-US");

const UUID = "conflict-uuid";
const USER_JS = `${UUID}.user.js`;
const META_JSON = `${UUID}.meta.json`;
const TOMBSTONE = JSON.stringify({ uuid: UUID, isDeleted: true });

const code = (version: string) =>
  `// ==UserScript==\n// @name Conflict\n// @namespace sync-test\n// @version ${version}\n// @match https://example.com/*\n// ==/UserScript==\n`;

type DigestType = "md5" | "etag";

// 内存中的云端目录；etag 模式下摘要与内容无关，每次写入都会变化
const createCloud = (digestType: DigestType) => {
  const files = new Map<string, { content: string; updatetime: number; digest: string }>();
  let revision = 0;
  const put = (name: string, content: string, updatetime = Date.now()) => {
    files.set(name, { content, updatetime, digest: digestType === "md5" ? md5OfText(content) : `etag-${++revision}` });
  };
  const uploads: string[] = [];
  const downloads: string[] = [];
  const fs = {
    list: vi.fn(async () =>
      [...files].map(([name, { content, updatetime, digest }]) => ({
        name,
        path: name,
        size: content.length,
        digest,
        createtime: updatetime,
        updatetime,
      }))
    ),
    open: vi.fn(async ({ name }: { name: string }) => ({
      read: async () => {
        downloads.push(name);
        return files.get(name)!.content;
      },
    })),
    create: vi.fn(async (name: string, opts?: { modifiedDate?: number }) => ({
      write: async (content: string) => {
        uploads.push(name);
        put(name, content, opts?.modifiedDate);
      },
    })),
    delete: vi.fn(async (name: string) => {
      files.delete(name);
    }),
  };
  return {
    fs: fs as unknown as FileSystem,
    mocks: fs,
    files,
    put,
    uploads,
    downloads,
    code: () => files.get(USER_JS)?.content,
    status: () => JSON.parse(files.get("scriptcat-sync.json")!.content).status.scripts[UUID],
    // 另一台设备上传脚本
    putScript(content: string, updatetime = Date.now()) {
      put(USER_JS, content, updatetime);
      put(META_JSON, JSON.stringify({ uuid: UUID }), updatetime);
    },
  };
};

const createBrowser = (cloud: ReturnType<typeof createCloud>) => {
  const scriptDAO = new ScriptDAO();
  const codeDAO = scriptDAO.scriptCodeDAO;
  let config: CloudSyncConfig = {
    enable: true,
    syncDelete: true,
    syncStatus: true,
    filesystem: "webdav",
    params: { webdav: { url: "https://a.test", username: "me", password: "old" } },
  };
  const scriptService = {
    installScript: vi.fn(async ({ script, code }: { script: Script; code: string }) => {
      await scriptDAO.save(script);
      await codeDAO.save({ uuid: script.uuid, code });
      return {};
    }),
    enableScript: vi.fn(({ uuid, enable }: { uuid: string; enable: boolean }) =>
      scriptDAO.update(uuid, { status: enable ? 1 : 2, updatetime: Date.now() })
    ),
    deleteScript: vi.fn(async (uuid: string) => {
      await scriptDAO.delete(uuid);
      await codeDAO.delete(uuid);
    }),
  };
  // 重启 Service Worker 等于用同一份本地存储重新创建服务
  const start = () => {
    const service = new SynchronizeService(
      {} as any,
      {} as any,
      scriptService as any,
      {} as any,
      {} as any,
      {} as any,
      { getCloudSync: async () => config } as any,
      scriptDAO
    );
    vi.spyOn(service, "buildFileSystem").mockImplementation(async () => cloud.fs);
    return service;
  };
  let service = start();
  const idle = () => stackAsyncTask("cloud_sync_queue", async () => undefined);
  const browser = {
    scriptService,
    get service() {
      return service;
    },
    restart: () => (service = start()),
    configure: (change: Partial<CloudSyncConfig>) => (config = { ...config, ...change }),
    sync: () => service.syncOnce(config, cloud.fs),
    code: async () => (await codeDAO.get(UUID))?.code,
    enabled: async () => (await scriptDAO.get(UUID))?.status === 1,
    toggle: (enable: boolean) => scriptService.enableScript({ uuid: UUID, enable }),
    // 只写入本地，不触发上传
    async write(content: string, updatetime = Date.now(), uuid = UUID) {
      const { script } = await prepareScriptByCode(content, "", uuid);
      await scriptDAO.save({ ...script, updatetime });
      await codeDAO.save({ uuid, code: content });
      return script;
    },
    async save(content: string, updatetime = Date.now(), uuid = UUID) {
      const script = await browser.write(content, updatetime, uuid);
      await service.scriptInstall({ script, update: true, upsertBy: "user" });
      await idle();
    },
    async remove() {
      await scriptService.deleteScript(UUID);
      await service.scriptsDelete([{ uuid: UUID }] as any);
      await idle();
    },
  };
  return browser;
};

describe.each<DigestType>(["md5", "etag"])("云同步不能用旧代码覆盖新代码（云端摘要为 %s）", (digestType) => {
  let cloud: ReturnType<typeof createCloud>;
  let browser: ReturnType<typeof createBrowser>;
  let now: number;
  let notify: ReturnType<typeof vi.spyOn>;
  const later = () => (now += 60_000);

  beforeEach(async () => {
    vi.restoreAllMocks();
    await chrome.storage.local.clear();
    now = 1_700_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    notify = vi.spyOn(chrome.notifications, "create").mockResolvedValue("id" as never);
    cloud = createCloud(digestType);
    browser = createBrowser(cloud);
  });

  // 本机与云端已同步 1.0，随后另一台设备上传 2.0
  const syncedThenCloudUpdated = async () => {
    await browser.save(code("1.0"));
    await browser.sync();
    later();
    cloud.putScript(code("2.0"));
    later();
  };

  describe("只有云端代码变化", () => {
    it("本机随后开关脚本，应拉取新代码并同步开关状态", async () => {
      await syncedThenCloudUpdated();
      await browser.toggle(false);
      later();
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(await browser.code()).toBe(code("2.0"));
      expect(await browser.enabled()).toBe(false);
      expect(cloud.status().enable).toBe(false);
      later();
      await browser.sync();
      expect(await browser.enabled()).toBe(false);
      expect(cloud.status().enable).toBe(false);
      expect(notify).not.toHaveBeenCalled();
    });

    it("拉取失败后开关脚本，应重试拉取", async () => {
      await syncedThenCloudUpdated();
      cloud.mocks.open.mockImplementation(async ({ name }) => {
        if (name === USER_JS) throw new Error("network");
        return { read: async () => cloud.files.get(name)!.content };
      });
      await browser.sync();
      expect(await browser.code()).toBe(code("1.0"));
      cloud.mocks.open.mockImplementation(async ({ name }) => ({ read: async () => cloud.files.get(name)!.content }));
      browser.restart();
      later();
      await browser.toggle(false);
      later();
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(await browser.code()).toBe(code("2.0"));
      expect(cloud.status().enable).toBe(false);
    });

    it("先保存其他脚本再开关脚本，应拉取新代码", async () => {
      await syncedThenCloudUpdated();
      await browser.save(code("9.0"), now, "other-uuid");
      later();
      await browser.toggle(false);
      later();
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(await browser.code()).toBe(code("2.0"));
    });

    it("保存未改动的代码，不应覆盖云端的新代码", async () => {
      await syncedThenCloudUpdated();
      await browser.save(code("1.0"));
      expect(cloud.code()).toBe(code("2.0"));
      await browser.sync();
      expect(await browser.code()).toBe(code("2.0"));
    });

    it("本机时钟快一天，也应拉取新代码", async () => {
      await browser.save(code("1.0"), now + 86_400_000);
      await browser.sync();
      later();
      cloud.putScript(code("2.0"));
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(await browser.code()).toBe(code("2.0"));
    });

    it("另一台设备只传完代码文件就中断，不应覆盖它的代码", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      cloud.put(USER_JS, code("2.0"));
      cloud.files.delete(META_JSON);
      later();
      await browser.toggle(false);
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(await browser.code()).toBe(code("2.0"));
    });
  });

  describe("两边代码都变化", () => {
    it("保存时发现云端有未拉取的更新，应保留两边并只通知一次", async () => {
      await syncedThenCloudUpdated();
      await browser.save(code("3.0"));
      later();
      await browser.sync();
      browser.restart();
      later();
      await browser.toggle(false);
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(await browser.code()).toBe(code("3.0"));
      expect(cloud.status().enable).toBe(false);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify.mock.calls[0][0]).toMatchObject({ message: expect.stringContaining("Conflict") });
    });

    it("保存时离线，云端随后更新，应保留两边，即使云端时间更新", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      vi.mocked(browser.service.buildFileSystem).mockRejectedValueOnce(new Error("offline"));
      await browser.save(code("3.0"));
      later();
      cloud.putScript(code("2.0"));
      later();
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(await browser.code()).toBe(code("3.0"));
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it("关闭同步期间修改的代码，重新开启后不应被云端覆盖", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      browser.configure({ enable: false });
      await browser.save(code("3.0"));
      later();
      cloud.putScript(code("2.0"));
      browser.configure({ enable: true });
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(await browser.code()).toBe(code("3.0"));
    });

    it("两边改成相同代码后应恢复同步", async () => {
      await syncedThenCloudUpdated();
      await browser.save(code("3.0"));
      await browser.sync();
      later();
      await browser.save(code("2.0"));
      later();
      cloud.putScript(code("4.0"));
      await browser.sync();
      expect(await browser.code()).toBe(code("4.0"));
      later();
      await browser.save(code("5.0"));
      expect(cloud.code()).toBe(code("5.0"));
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it("下载期间本机保存了修改，不应被覆盖", async () => {
      await syncedThenCloudUpdated();
      cloud.mocks.open.mockImplementation(async ({ name }) => ({
        read: async () => {
          if (name === USER_JS && (await browser.code()) === code("1.0")) await browser.write(code("3.0"));
          return cloud.files.get(name)!.content;
        },
      }));
      await browser.sync();
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(await browser.code()).toBe(code("3.0"));
    });
  });

  describe("用户选择保留哪一份", () => {
    // 两边都改过代码并已发现冲突
    const conflicted = async () => {
      await syncedThenCloudUpdated();
      await browser.save(code("3.0"));
      later();
    };

    it("应列出两边的代码，选择前两份都不变", async () => {
      await conflicted();
      expect(await browser.service.getConflicts()).toEqual([
        expect.objectContaining({ uuid: UUID, name: "Conflict", localCode: code("3.0"), cloudCode: code("2.0") }),
      ]);
      expect(cloud.code()).toBe(code("2.0"));
      expect(await browser.code()).toBe(code("3.0"));
    });

    it("没有冲突时不应访问云端", async () => {
      await browser.save(code("1.0"));
      cloud.mocks.list.mockClear();
      expect(await browser.service.getConflicts()).toEqual([]);
      expect(cloud.mocks.list).not.toHaveBeenCalled();
    });

    it.each([
      ["local", "3.0"],
      ["cloud", "2.0"],
    ] as const)("保留 %s 后两边应一致，并能继续同步", async (keep, kept) => {
      await conflicted();
      const [conflict] = await browser.service.getConflicts();
      expect(await browser.service.resolveConflict({ ...conflict, keep })).toBe("resolved");
      expect(cloud.code()).toBe(code(kept));
      expect(await browser.code()).toBe(code(kept));
      expect(await browser.service.getConflicts()).toEqual([]);
      browser.restart();
      later();
      cloud.putScript(code("4.0"));
      await browser.sync();
      expect(await browser.code()).toBe(code("4.0"));
      later();
      await browser.save(code("5.0"));
      expect(cloud.code()).toBe(code("5.0"));
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it.each(["local", "cloud"] as const)("查看后云端又有变化时，选择 %s 不应覆盖任何一份", async (keep) => {
      await conflicted();
      const [conflict] = await browser.service.getConflicts();
      cloud.putScript(code("2.1"));
      expect(await browser.service.resolveConflict({ ...conflict, keep })).toBe("changed");
      expect(cloud.code()).toBe(code("2.1"));
      expect(await browser.code()).toBe(code("3.0"));
    });

    it.each(["local", "cloud"] as const)("查看后本机又有变化时，选择 %s 不应覆盖任何一份", async (keep) => {
      await conflicted();
      const [conflict] = await browser.service.getConflicts();
      await browser.write(code("3.1"));
      expect(await browser.service.resolveConflict({ ...conflict, keep })).toBe("changed");
      expect(cloud.code()).toBe(code("2.0"));
      expect(await browser.code()).toBe(code("3.1"));
    });

    it("上传失败时应保留冲突，可以重新选择", async () => {
      await conflicted();
      const [conflict] = await browser.service.getConflicts();
      cloud.mocks.create.mockRejectedValueOnce(new Error("network"));
      await expect(browser.service.resolveConflict({ ...conflict, keep: "local" })).rejects.toThrow("network");
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(await browser.code()).toBe(code("3.0"));
      expect(await browser.service.getConflicts()).toHaveLength(1);
    });

    it("保留云端时应采用云端较新的开关状态", async () => {
      await conflicted();
      await browser.sync();
      const status = { enable: false, sort: 0, updatetime: now + 1 };
      cloud.put("scriptcat-sync.json", JSON.stringify({ version: "1", status: { scripts: { [UUID]: status } } }));
      const [conflict] = await browser.service.getConflicts();
      await browser.service.resolveConflict({ ...conflict, keep: "cloud" });
      expect(await browser.enabled()).toBe(false);
    });

    // 冲突期间另一台设备删除了脚本
    const deletedElsewhere = async () => {
      await conflicted();
      cloud.files.delete(USER_JS);
      cloud.put(META_JSON, TOMBSTONE);
      for (let i = 0; i < 2; i++) {
        await browser.sync();
        browser.restart();
      }
      expect(await browser.code()).toBe(code("3.0"));
      expect(cloud.files.has(USER_JS)).toBe(false);
      expect(notify).toHaveBeenCalledTimes(1);
      const conflicts = await browser.service.getConflicts();
      expect(conflicts).toEqual([{ uuid: UUID, name: "Conflict", localCode: code("3.0") }]);
      return conflicts[0];
    };

    it("冲突期间其他设备删除脚本，保留本机时应重新上传", async () => {
      const conflict = await deletedElsewhere();
      expect(await browser.service.resolveConflict({ ...conflict, keep: "local" })).toBe("resolved");
      await browser.sync();
      expect(cloud.code()).toBe(code("3.0"));
      expect(await browser.code()).toBe(code("3.0"));
    });

    it("冲突期间其他设备删除脚本，保留云端时才删除本机脚本", async () => {
      const conflict = await deletedElsewhere();
      expect(await browser.service.resolveConflict({ ...conflict, keep: "cloud" })).toBe("resolved");
      await browser.sync();
      expect(await browser.code()).toBeUndefined();
      expect(cloud.files.has(USER_JS)).toBe(false);
    });

    it("冲突期间在本机删除脚本，不应删除云端的修改", async () => {
      await conflicted();
      await browser.remove();
      expect(cloud.code()).toBe(code("2.0"));
      await browser.sync();
      expect(await browser.code()).toBe(code("2.0"));
      await browser.remove();
      expect(cloud.files.has(USER_JS)).toBe(false);
    });

    it("手动改为一致后冲突应结束，之后的删除照常同步", async () => {
      await conflicted();
      await browser.save(code("2.0"));
      await browser.remove();
      expect(cloud.files.has(USER_JS)).toBe(false);
    });

    it("一个云端脚本读取失败时，仍应列出其他冲突", async () => {
      await conflicted();
      cloud.put("other.user.js", "cloud");
      await browser.write(code("1.0"), now, "other");
      await (browser.service as any).storage.set("notified_conflicts", [UUID, "other"]);
      const open = cloud.mocks.open.getMockImplementation()!;
      cloud.mocks.open.mockImplementation(async (file) => {
        if (file.name === "other.user.js") throw new Error("network");
        return open(file);
      });
      expect(await browser.service.getConflicts()).toEqual([
        expect.objectContaining({ uuid: UUID, cloudCode: code("2.0") }),
        expect.objectContaining({ uuid: "other", error: expect.stringContaining("network") }),
      ]);
    });

    it("首次拉取期间本机装上同一脚本，不应被云端覆盖", async () => {
      cloud.putScript(code("2.0"));
      const open = cloud.mocks.open.getMockImplementation()!;
      cloud.mocks.open.mockImplementation(async (file) => {
        if (file.name === META_JSON) await browser.write(code("9.0"));
        return open(file);
      });
      await browser.sync();
      expect(await browser.code()).toBe(code("9.0"));
      expect(cloud.code()).toBe(code("2.0"));
    });

    it("点击冲突通知应打开设置页", async () => {
      await conflicted();
      expect(await cacheInstance.get("notification:id:options")).toEqual({ url: "/src/options.html#/setting" });
    });
  });

  it("跳过缺少元数据的云端脚本后，本机恢复同一脚本不应覆盖云端", async () => {
    cloud.put(USER_JS, code("2.0"));
    await browser.sync();
    later();
    await browser.save(code("1.0"));
    expect(cloud.code()).toBe(code("2.0"));
    expect(await browser.code()).toBe(code("1.0"));
  });

  describe("更新后首次同步", () => {
    // 旧版本只留下 file_digest
    const upgradeFromOldVersion = async () => {
      await browser.write(code("1.0"));
      cloud.putScript(code("1.0"));
      await browser.service.storage.set(
        "file_digest",
        Object.fromEntries([...cloud.files].map(([name, { digest }]) => [name, digest]))
      );
      later();
    };

    it("无变化的脚本不应重新上传或下载", async () => {
      await upgradeFromOldVersion();
      await browser.toggle(false);
      await browser.sync();
      expect(cloud.uploads).toEqual(["scriptcat-sync.json"]);
      expect(cloud.downloads).toEqual([]);
    });

    it("云端更新后本机开关过脚本，不应覆盖云端", async () => {
      await upgradeFromOldVersion();
      cloud.putScript(code("2.0"));
      later();
      await browser.toggle(false);
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(cloud.status().enable).toBe(false);
      // 摘要是 md5 时能确认本机没有改过代码；否则无法判断，保留两边并通知
      expect(await browser.code()).toBe(digestType === "md5" ? code("2.0") : code("1.0"));
      expect(notify).toHaveBeenCalledTimes(digestType === "md5" ? 0 : 1);
    });

    it("云端时间较新时应照常拉取", async () => {
      await upgradeFromOldVersion();
      cloud.putScript(code("2.0"));
      await browser.sync();
      expect(await browser.code()).toBe(code("2.0"));
    });

    it("更新后的首次保存应照常上传", async () => {
      await upgradeFromOldVersion();
      await browser.save(code("2.0"));
      expect(cloud.code()).toBe(code("2.0"));
      expect(notify).not.toHaveBeenCalled();
    });

    it("退回旧版本同步过一次再更新，也不应覆盖云端", async () => {
      await browser.save(code("1.0"));
      // 旧版本上传 2.0，只更新摘要，不更新代码记录
      await browser.write(code("2.0"));
      cloud.putScript(code("2.0"));
      await browser.service.storage.set(
        "file_digest",
        Object.fromEntries([...cloud.files].map(([name, { digest }]) => [name, digest]))
      );
      later();
      cloud.putScript(code("3.0"));
      later();
      await browser.toggle(false);
      await browser.sync();
      expect(cloud.code()).toBe(code("3.0"));
      expect(await browser.code()).toBe(digestType === "md5" ? code("3.0") : code("2.0"));
    });

    it("首次安装云端脚本应保留云端的开关状态和时间", async () => {
      cloud.putScript(code("1.0"));
      const status = { enable: false, sort: 3, updatetime: now };
      cloud.put("scriptcat-sync.json", JSON.stringify({ version: "1", status: { scripts: { [UUID]: status } } }));
      later();
      await browser.sync();
      expect(await browser.enabled()).toBe(false);
      expect(cloud.status()).toEqual(status);
    });

    it("没有任何同步记录时，内容相同则不传输，内容不同且本机较新则保留两边", async () => {
      cloud.putScript(code("1.0"));
      later();
      await browser.write(code("1.0"));
      await browser.sync();
      expect(cloud.uploads).toEqual(["scriptcat-sync.json"]);
      await chrome.storage.local.clear();
      await browser.write(code("3.0"));
      browser.restart();
      await browser.sync();
      // 冲突后云端再次变化，也不能丢掉本机版本
      later();
      cloud.putScript(code("4.0"));
      await browser.sync();
      expect(cloud.code()).toBe(code("4.0"));
      expect(await browser.code()).toBe(code("3.0"));
    });
  });

  describe("上传中断", () => {
    it("代码已上传但元数据失败，再次修改后应能继续上传", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      const create = cloud.mocks.create.getMockImplementation()!;
      cloud.mocks.create.mockImplementation(async (name, opts) => {
        if (name === META_JSON) throw new Error("network");
        return create(name, opts);
      });
      await browser.save(code("2.0"));
      cloud.mocks.create.mockImplementation(create);
      browser.restart();
      later();
      await browser.save(code("3.0"));
      expect(cloud.code()).toBe(code("3.0"));
      expect(notify).not.toHaveBeenCalled();
    });

    it("首次上传在代码文件之后中断，应补传元数据", async () => {
      await browser.write(code("1.0"));
      const create = cloud.mocks.create.getMockImplementation()!;
      cloud.mocks.create.mockImplementation(async (name, opts) => {
        if (name === META_JSON) throw new Error("network");
        return create(name, opts);
      });
      await browser.sync();
      cloud.mocks.create.mockImplementation(create);
      await browser.sync();
      expect(cloud.files.has(META_JSON)).toBe(true);
    });

    it("上传后未能记录摘要，云端又有更新时应拉取", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      vi.spyOn(browser.service, "updateFileDigest").mockRejectedValueOnce(new Error("killed"));
      await browser.save(code("2.0"));
      later();
      cloud.putScript(code("3.0"));
      later();
      await browser.toggle(false);
      await browser.sync();
      expect(cloud.code()).toBe(code("3.0"));
      expect(await browser.code()).toBe(code("3.0"));
    });
  });

  describe("上传已生效但响应丢失", () => {
    // 文件已写入云端，本机却收到错误
    const loseResponse = () => {
      const create = cloud.mocks.create.getMockImplementation()!;
      cloud.mocks.create.mockImplementation(async (name, opts) => {
        const file = await create(name, opts);
        return {
          write: async (content: string) => {
            await file.write(content);
            throw new Error("timeout");
          },
        };
      });
      return () => cloud.mocks.create.mockImplementation(create);
    };

    it.each([1, 2])("之后再次修改应能继续上传（丢失 %i 次）", async (times) => {
      await browser.save(code("1.0"));
      await browser.sync();
      for (let i = 0; i < times; i++) {
        later();
        const recover = loseResponse();
        await browser.save(code(`2.${i}`));
        recover();
      }
      vi.mocked(browser.service.buildFileSystem).mockRejectedValueOnce(new Error("offline"));
      await browser.save(code("3.0"));
      browser.restart();
      later();
      await browser.sync();
      expect(cloud.code()).toBe(code("3.0"));
      expect(notify).not.toHaveBeenCalled();
    });

    it("首次上传时丢失响应，之后再次修改应能继续上传", async () => {
      const recover = loseResponse();
      await browser.save(code("1.0"));
      recover();
      later();
      await browser.save(code("2.0"));
      expect(cloud.code()).toBe(code("2.0"));
      expect(notify).not.toHaveBeenCalled();
    });

    it("之后改回原代码，不应被自己上传的版本覆盖", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      const recover = loseResponse();
      await browser.save(code("2.0"));
      recover();
      later();
      await browser.save(code("1.0"));
      await browser.sync();
      expect(await browser.code()).toBe(code("1.0"));
      expect(cloud.code()).toBe(code("1.0"));
    });
  });

  describe("修改云端配置", () => {
    const changePassword = () =>
      browser.configure({ params: { webdav: { password: "new", username: "me", url: "https://a.test" } } });

    it("更换密码或字段顺序变化后，应继续补传", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      vi.mocked(browser.service.buildFileSystem).mockRejectedValueOnce(new Error("unauthorized"));
      await browser.save(code("2.0"));
      changePassword();
      later();
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(notify).not.toHaveBeenCalled();
    });

    it("更换密码后，不应恢复其他设备已删除的脚本", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      vi.mocked(browser.service.buildFileSystem).mockRejectedValueOnce(new Error("unauthorized"));
      await browser.save(code("2.0"));
      cloud.files.delete(USER_JS);
      cloud.put(META_JSON, TOMBSTONE);
      changePassword();
      later();
      await browser.sync();
      expect(cloud.files.has(USER_JS)).toBe(false);
      expect(await browser.code()).toBeUndefined();
    });

    it("更换密码后，已冲突的脚本仍应保留两边", async () => {
      await syncedThenCloudUpdated();
      await browser.write(code("3.0"));
      later();
      cloud.putScript(code("2.0"));
      await browser.sync();
      changePassword();
      later();
      await browser.sync();
      expect(await browser.code()).toBe(code("3.0"));
      expect(cloud.code()).toBe(code("2.0"));
    });

    it("换用另一个云端后，本机尚未上传的修改不应被其中较新的代码覆盖", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      await browser.write(code("3.0"));
      later();
      cloud.putScript(code("2.0"));
      browser.configure({ params: { webdav: { url: "https://b.test" } } });
      await browser.sync();
      expect(await browser.code()).toBe(code("3.0"));
      expect(cloud.code()).toBe(code("2.0"));
    });
  });

  describe("重新登录网盘", () => {
    const login = (logintime: number) =>
      new LocalStorageDAO().saveValue("netdisk:token:googledrive", { accessToken: "token", logintime });

    beforeEach(async () => {
      browser.configure({ filesystem: "googledrive", params: {} });
      await login(1);
    });

    it("换用另一个账号后，不应用其中的旧代码覆盖本机", async () => {
      await browser.save(code("2.0"));
      await browser.sync();
      cloud.putScript(code("1.0"), 1000);
      await login(2);
      later();
      await browser.sync();
      expect(await browser.code()).toBe(code("2.0"));
      expect(cloud.code()).toBe(code("1.0"));
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it("登录失效期间修改的代码，重新登录同一账号后应继续上传", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      vi.mocked(browser.service.buildFileSystem).mockRejectedValueOnce(new Error("unauthorized"));
      await browser.save(code("2.0"));
      await login(2);
      later();
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(notify).not.toHaveBeenCalled();
    });

    it("上传失败后重新登录，应能继续上传", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      const create = cloud.mocks.create.getMockImplementation()!;
      cloud.mocks.create.mockImplementationOnce(async () => ({
        write: async () => {
          throw new Error("network");
        },
      }));
      await browser.save(code("2.0"));
      expect(cloud.code()).toBe(code("1.0"));
      cloud.mocks.create.mockImplementation(create);
      await login(2);
      later();
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(notify).not.toHaveBeenCalled();
    });

    it.each(["list", "open"] as const)("重新登录后首次同步失败（%s），之后的修改应能继续上传", async (method) => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      await login(2);
      cloud.mocks[method].mockRejectedValueOnce(new Error("network"));
      await browser.sync();
      later();
      await browser.save(code("2.0"));
      await browser.sync();
      expect(cloud.code()).toBe(code("2.0"));
      expect(notify).not.toHaveBeenCalled();
    });

    it.each(["同步", "保存"])("%s读取列表时换了账号，不应用其中的旧代码覆盖本机", async (route) => {
      await browser.save(code("2.0"));
      await browser.sync();
      later();
      const list = cloud.mocks.list.getMockImplementation()!;
      cloud.mocks.list.mockImplementationOnce(async () => {
        await login(2);
        cloud.putScript(code("1.0"), 1000);
        return list();
      });
      if (route === "保存") await browser.save(code("2.0"));
      await browser.sync();
      expect(await browser.code()).toBe(code("2.0"));
      expect(cloud.code()).toBe(code("1.0"));
    });

    it("没有变化的脚本不应重新上传", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      cloud.uploads.length = 0;
      await login(2);
      later();
      await browser.sync();
      expect(cloud.uploads).not.toContain(USER_JS);
      expect(notify).not.toHaveBeenCalled();
    });

    it("改回原代码后换用另一个账号，不应用其中的旧代码覆盖本机", async () => {
      await browser.save(code("2.0"));
      await browser.sync();
      later();
      await browser.write(code("3.0"));
      cloud.putScript(code("1.0"), 1000);
      await login(2);
      later();
      await browser.sync();
      await browser.write(code("2.0"));
      cloud.putScript(code("1.0"), 1001);
      await browser.sync();
      expect(await browser.code()).toBe(code("2.0"));
      expect(cloud.code()).toBe(code("1.0"));
    });
  });

  it("更换 WebDAV 访问令牌后，不应用其他账号的旧代码覆盖本机", async () => {
    const useToken = (accessToken: string) =>
      browser.configure({ params: { webdav: { authType: "token", url: "https://a.test", accessToken } } });
    useToken("a");
    await browser.save(code("2.0"));
    await browser.sync();
    cloud.putScript(code("1.0"), 1000);
    useToken("b");
    later();
    await browser.sync();
    expect(await browser.code()).toBe(code("2.0"));
    expect(cloud.code()).toBe(code("1.0"));
  });

  it.each(["同步", "再次保存"])("离线安装的脚本%s时发现冲突，其他设备删除后不应自动恢复到云端", async (route) => {
    cloud.putScript(code("2.0"));
    later();
    vi.mocked(browser.service.buildFileSystem).mockRejectedValueOnce(new Error("offline"));
    await browser.save(code("1.0"));
    later();
    if (route === "同步") await browser.sync();
    else await browser.save(code("1.1"));
    expect(notify).toHaveBeenCalledTimes(1);
    later();
    cloud.files.delete(USER_JS);
    cloud.put(META_JSON, TOMBSTONE);
    await browser.sync();
    expect(cloud.files.has(USER_JS)).toBe(false);
    expect(await browser.code()).toBe(code(route === "同步" ? "1.0" : "1.1"));
  });

  it("没有同步记录的冲突脚本，其他设备删除后不应自动恢复到云端", async () => {
    cloud.putScript(code("2.0"));
    later();
    await browser.save(code("1.0"));
    expect(notify).toHaveBeenCalledTimes(1);
    later();
    cloud.files.delete(USER_JS);
    cloud.put(META_JSON, TOMBSTONE);
    await browser.sync();
    expect(cloud.files.has(USER_JS)).toBe(false);
    expect(await browser.code()).toBe(code("1.0"));
  });

  it("冲突期间偶尔下载失败，不应重复通知", async () => {
    await syncedThenCloudUpdated();
    await browser.save(code("3.0"));
    const open = cloud.mocks.open.getMockImplementation()!;
    for (let i = 0; i < 2; i++) {
      cloud.mocks.open.mockImplementation(async (file) => {
        if (file.name === USER_JS) throw new Error("network");
        return open(file);
      });
      await browser.sync();
      cloud.mocks.open.mockImplementation(open);
      await browser.sync();
    }
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("云端删除失败后重新安装同一脚本，应能继续上传", async () => {
    await browser.save(code("1.0"));
    await browser.sync();
    later();
    vi.mocked(browser.service.buildFileSystem).mockRejectedValueOnce(new Error("offline"));
    await browser.save(code("2.0"));
    cloud.put(USER_JS, code("1.0"));
    cloud.mocks.delete.mockRejectedValueOnce(new Error("network"));
    await browser.remove();
    if (digestType === "etag") cloud.put(USER_JS, code("1.0"));
    await browser.save(code("3.0"));
    expect(cloud.code()).toBe(code("3.0"));
  });

  describe("更新后首次同步的下载期间", () => {
    // 只有旧版本的摘要记录，云端较新；读取代码文件时触发本机操作
    const duringDownload = async (act: () => Promise<unknown>) => {
      await browser.write(code("1.0"));
      await browser.service.storage.set("file_digest", { [USER_JS]: "etag-before-update" });
      later();
      cloud.putScript(code("2.0"));
      const open = cloud.mocks.open.getMockImplementation()!;
      let acted = false;
      cloud.mocks.open.mockImplementation(async (file) => ({
        read: async () => {
          if (file.name === USER_JS && !acted) {
            acted = true;
            await act();
          }
          return (await open(file)).read();
        },
      }));
      await browser.sync();
    };

    it("本机保存的修改不应丢失", async () => {
      await duringDownload(() => browser.write(code("3.0")));
      expect(await browser.code()).toBe(code("3.0"));
      expect(cloud.code()).toBe(code("2.0"));
    });

    it("本机删除的脚本不应被重新安装", async () => {
      await duringDownload(() => browser.scriptService.deleteScript(UUID));
      expect(await browser.code()).toBeUndefined();
    });
  });

  it("首次拉取失败的脚本，应保留云端的关闭状态", async () => {
    cloud.putScript(code("1.0"));
    const status = { enable: false, sort: 0, updatetime: now };
    cloud.put("scriptcat-sync.json", JSON.stringify({ version: "1", status: { scripts: { [UUID]: status } } }));
    const open = cloud.mocks.open.getMockImplementation()!;
    cloud.mocks.open.mockImplementation(async (file) => {
      if (file.name === USER_JS) throw new Error("network");
      return open(file);
    });
    await browser.sync();
    cloud.mocks.open.mockImplementation(open);
    later();
    await browser.sync();
    expect(await browser.code()).toBe(code("1.0"));
    expect(await browser.enabled()).toBe(false);
  });

  describe("删除与恢复", () => {
    it("本机删除脚本后不应被恢复", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      await browser.remove();
      await browser.sync();
      expect(cloud.files.has(USER_JS)).toBe(false);
      expect(await browser.code()).toBeUndefined();
    });

    it("另一台设备删除后，本机开关过脚本也应删除", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      cloud.files.delete(USER_JS);
      cloud.put(META_JSON, TOMBSTONE);
      later();
      await browser.toggle(false);
      await browser.sync();
      expect(await browser.code()).toBeUndefined();
      expect(cloud.files.has(USER_JS)).toBe(false);
    });

    it("恢复已删除的脚本应重新上传，之后仍能正常拉取", async () => {
      await browser.save(code("1.0"));
      await browser.sync();
      later();
      await browser.remove();
      later();
      await browser.save(code("1.0"), 1000);
      await browser.sync();
      expect(cloud.code()).toBe(code("1.0"));
      later();
      cloud.putScript(code("2.0"));
      await browser.sync();
      expect(await browser.code()).toBe(code("2.0"));
    });

    it("恢复旧备份时云端没有未拉取的更新，应上传旧版本", async () => {
      await browser.save(code("2.0"));
      await browser.sync();
      later();
      await browser.save(code("1.0"), 1000);
      await browser.sync();
      expect(cloud.code()).toBe(code("1.0"));
      expect(await browser.code()).toBe(code("1.0"));
    });
  });

  it("换用另一个云端后，不应因旧记录而用其中的旧代码覆盖本机", async () => {
    await browser.save(code("2.0"));
    await browser.sync();
    cloud.putScript(code("1.0"), 1000);
    browser.configure({ params: { webdav: { url: "https://b.test" } } });
    later();
    await browser.sync();
    expect(await browser.code()).toBe(code("2.0"));
    expect(cloud.code()).toBe(code("1.0"));
  });
});
