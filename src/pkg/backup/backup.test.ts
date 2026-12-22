import { createJSZip } from "@App/pkg/utils/jszip-x";
import BackupExport from "./export";
import { parseBackupZipFile } from "./utils";
import type { BackupData, ResourceBackup, ScriptData, SubscribeData } from "./struct";
import { describe, expect, it } from "vitest";
import ZipFileSystem from "@Packages/filesystem/zip/zip";

const ts0 = Date.now() - 5000;
describe.concurrent("backup", () => {
  it.concurrent("empty", async () => {
    const zipFile = createJSZip();
    const fs = new ZipFileSystem(zipFile);
    await new BackupExport(fs).export({
      script: [],
      subscribe: [],
    });
    const resp = await parseBackupZipFile(zipFile);
    expect(resp).toEqual({
      script: [],
      subscribe: [],
    });
  });

  it.concurrent("export and import script - basic", async () => {
    const zipFile = createJSZip();
    const fs = new ZipFileSystem(zipFile);
    const data: BackupData = {
      script: [
        {
          code: `// ==UserScript==
          // @name         New Userscript
          // @namespace    https://bbs.tampermonkey.net.cn/
          // @version      0.1.0
          // @description  try to take over the world!
          // @author       You
          // @match        {{match}}
          // ==/UserScript==
          
          console.log('hello world')`,
          options: {
            options: {},
            meta: {
              name: "test",
              modified: 1,
              file_url: "",
            },
            settings: {
              enabled: true,
              position: 1,
            },
          },
          resources: [
            {
              meta: { name: "test1", mimetype: "text/plain" },
              base64: "data:text/plain;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          requires: [
            {
              meta: { name: "test2", mimetype: "text/plain" },
              base64: "data:text/plain;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          requiresCss: [
            {
              meta: { name: "test3", mimetype: "application/javascript" },
              base64: "data:application/javascript;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          storage: {
            ts: ts0 + 1,
            data: {
              num: 1,
              str: "data",
              bool: false,
            },
          },
          lastModificationDate: expect.any(Number),
        },
      ],
      subscribe: [
        {
          source: `// ==UserSubscribe==
          // @name         New Usersubscribe
          // @namespace    https://bbs.tampermonkey.net.cn/
          // @version      0.1.0
          // @description  try to take over the world!
          // @author       You
          // ==/UserSubscribe==
          
          console.log('hello world')`,
          options: {
            meta: {
              name: "test",
              modified: 1,
              url: "",
            },
          },
          lastModificationDate: expect.any(Number),
        },
      ],
    } as unknown as BackupData;
    await new BackupExport(fs).export(data);
    expect(data.script[0].storage.data.num).toEqual("n1");
    expect(data.script[0].storage.data.str).toEqual("sdata");
    expect(data.script[0].storage.data.bool).toEqual("bfalse");
    const resp = await parseBackupZipFile(zipFile);
    data.script[0].storage.data.num = 1;
    data.script[0].storage.data.str = "data";
    data.script[0].storage.data.bool = false;
    expect(resp).toEqual(data);
  });

  it.concurrent("export and import script - name and version only", async () => {
    const zipFile = createJSZip();
    const fs = new ZipFileSystem(zipFile);
    const data: BackupData = {
      script: [
        {
          code: `// ==UserScript==
          // @name         New Userscript
          // @version      1
          // ==/UserScript==
          
          console.log('hello world')`,
          options: {
            options: {},
            meta: {
              name: "test",
              modified: 1,
              file_url: "",
            },
            settings: {
              enabled: true,
              position: 1,
            },
          },
          resources: [
            {
              meta: { name: "test1", mimetype: "text/plain" },
              base64: "data:text/plain;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          requires: [
            {
              meta: { name: "test2", mimetype: "text/plain" },
              base64: "data:text/plain;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          requiresCss: [
            {
              meta: { name: "test3", mimetype: "application/javascript" },
              base64: "data:application/javascript;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          storage: {
            ts: ts0 + 2,
            data: {
              num: 1,
              str: "data",
              bool: false,
            },
          },
          lastModificationDate: expect.any(Number),
        },
      ],
      subscribe: [],
    } as unknown as BackupData;
    await new BackupExport(fs).export(data);
    expect(data.script[0].storage.data.num).toEqual("n1");
    expect(data.script[0].storage.data.str).toEqual("sdata");
    expect(data.script[0].storage.data.bool).toEqual("bfalse");
    const resp = await parseBackupZipFile(zipFile);
    data.script[0].storage.data.num = 1;
    data.script[0].storage.data.str = "data";
    data.script[0].storage.data.bool = false;
    expect(resp).toEqual(data);
  });

  it.concurrent("export and import script - 2 scripts", async () => {
    const zipFile = createJSZip();
    const fs = new ZipFileSystem(zipFile);
    const data: BackupData = {
      script: [
        {
          code: `// ==UserScript==
          // @name         New Userscript 1
          // @version      1
          // ==/UserScript==
          
          console.log('hello world')`,
          options: {
            options: {},
            meta: {
              name: "test01", // 不能重复
              modified: 1,
              file_url: "",
            },
            settings: {
              enabled: true,
              position: 1,
            },
          },
          resources: [
            {
              meta: { name: "test1", mimetype: "text/plain" },
              base64: "data:text/plain;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          requires: [
            {
              meta: { name: "test2", mimetype: "text/plain" },
              base64: "data:text/plain;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          requiresCss: [
            {
              meta: { name: "test3", mimetype: "application/javascript" },
              base64: "data:application/javascript;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          storage: {
            ts: ts0 + 3,
            data: {
              num: 1,
              str: "data",
              bool: false,
            },
          },
          lastModificationDate: expect.any(Number),
        },
        {
          code: `// ==UserScript==
          // @name         New Userscript 2
          // @version      1
          // ==/UserScript==
          
          console.log('hello world')`,
          options: {
            options: {},
            meta: {
              name: "test02", // 不能重复
              modified: 1,
              file_url: "",
            },
            settings: {
              enabled: true,
              position: 1,
            },
          },
          resources: [
            {
              meta: { name: "test1", mimetype: "text/plain" },
              base64: "data:text/plain;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          requires: [
            {
              meta: { name: "test2", mimetype: "text/plain" },
              base64: "data:text/plain;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          requiresCss: [
            {
              meta: { name: "test3", mimetype: "application/javascript" },
              base64: "data:application/javascript;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          storage: {
            ts: ts0 + 4,
            data: {},
          },
          lastModificationDate: expect.any(Number),
        },
      ],
      subscribe: [],
    } as unknown as BackupData;
    await new BackupExport(fs).export(data);
    expect(data.script[0].storage.data.num).toEqual("n1");
    expect(data.script[0].storage.data.str).toEqual("sdata");
    expect(data.script[0].storage.data.bool).toEqual("bfalse");
    const resp = await parseBackupZipFile(zipFile);
    data.script[0].storage.data.num = 1;
    data.script[0].storage.data.str = "data";
    data.script[0].storage.data.bool = false;
    expect(resp).toEqual(data);
  });

  it.concurrent("export and import script - 30 scripts + 20 subscribes", async () => {
    const zipFile = createJSZip();
    const fs = new ZipFileSystem(zipFile);
    const data: BackupData = {
      script: Array.from({ length: 30 }, (v, i) => {
        return {
          code: `// ==UserScript==
          // @name         New Userscript ${i}
          // @version      1
          // ==/UserScript==
          
          console.log('hello world')`,
          options: {
            options: {},
            meta: {
              name: `test_${i}`, // 不能重复
              modified: 1,
              file_url: "",
            },
            settings: {
              enabled: true,
              position: 1,
            },
          },
          resources: [
            {
              meta: { name: "test1", mimetype: "text/plain" },
              base64: "data:text/plain;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          requires: [
            {
              meta: { name: "test2", mimetype: "text/plain" },
              base64: "data:text/plain;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          requiresCss: [
            {
              meta: { name: "test3", mimetype: "application/javascript" },
              base64: "data:application/javascript;base64,aGVsbG8gd29ybGQ=",
              source: "hello world",
            },
          ],
          storage: {
            ts: ts0 + 5,
            data: {},
          },
          lastModificationDate: expect.any(Number),
        };
      }),
      subscribe: Array.from({ length: 20 }, (v, i) => {
        return {
          source: `// ==UserSubscribe==
          // @name         New Usersubscribe
          // @namespace    https://bbs.tampermonkey.net.cn/
          // @version      0.1.0
          // @description  try to take over the world!
          // @author       You
          // ==/UserSubscribe==
          
          console.log('hello world')`,
          options: {
            meta: {
              name: `test_${i}`, // 不能重复
              modified: 1,
              url: "",
            },
          },
          lastModificationDate: expect.any(Number),
        };
      }),
    } as unknown as BackupData;
    await new BackupExport(fs).export(data);
    const resp = await parseBackupZipFile(zipFile);
    expect(resp).toEqual(data);
  });
});

describe("备份内容完整性", () => {
  const backupScript = (name: string, code: string, resources: ResourceBackup[] = []) =>
    ({
      code,
      options: { options: {}, meta: { name, modified: 1, file_url: "" }, settings: { enabled: true, position: 1 } },
      resources,
      requires: [],
      requiresCss: [],
      storage: { ts: ts0, data: { from: code } },
      lastModificationDate: ts0,
    }) as unknown as ScriptData;

  const roundTrip = async (script: ScriptData[]) => {
    const zipFile = createJSZip();
    await new BackupExport(new ZipFileSystem(zipFile)).export({ script, subscribe: [] });
    return parseBackupZipFile(zipFile);
  };

  it("同名脚本应全部保留，数据各归各的", async () => {
    // "a/b" 与 "a:b" 替换特殊字符后也同名；"A_B" 在不区分大小写的网盘上同名
    const names = ["a_b", "a_b", "a/b", "a:b", "A_B"];
    const resp = await roundTrip(names.map((name, i) => backupScript(name, `code${i}`)));
    expect(resp.script.map((s) => [s.options!.meta.name, s.code, s.storage.data.from])).toEqual(
      names.map((name, i) => [name, `code${i}`, `code${i}`])
    );
  });

  it("后缀与另一脚本的原名相同时也不应冲突", async () => {
    const resp = await roundTrip(["a", "a", "a (2)"].map((name, i) => backupScript(name, `code${i}`)));
    expect(resp.script.map((s) => s.code).sort()).toEqual(["code0", "code1", "code2"]);
  });

  it("同名订阅应全部保留", async () => {
    const zipFile = createJSZip();
    const subscribe = ["one", "two"].map((source) => ({
      source,
      options: { meta: { name: "sub", modified: 1, url: `https://${source}.test/` } },
    })) as unknown as SubscribeData[];
    await new BackupExport(new ZipFileSystem(zipFile)).export({ script: [], subscribe });
    const resp = await parseBackupZipFile(zipFile);
    expect(resp.subscribe.map((s) => s.source)).toEqual(["one", "two"]);
  });

  it("同类型的多个资源导入后内容应与各自的网址对应", async () => {
    const resource = (name: string): ResourceBackup => ({
      meta: { name, url: `https://a.test/${name}`, ts: 1, mimetype: "text/javascript" },
      source: `from ${name}`,
      base64: "",
    });
    const names = ["one.js", "two.js", "three.js"];
    const resp = await roundTrip([backupScript("s", "code", names.map(resource))]);
    expect(Object.fromEntries(resp.script[0].resources.map((r) => [r.meta.name, r.source]))).toEqual(
      Object.fromEntries(names.map((name) => [name, `from ${name}`]))
    );
  });

  it("不同网址下文件名相同的资源应全部保留", async () => {
    const resource = (host: string): ResourceBackup => ({
      meta: { name: "index.js", url: `https://${host}/index.js`, ts: 1, mimetype: "text/javascript" },
      source: `from ${host}`,
      base64: "",
    });
    const resp = await roundTrip([backupScript("s", "code", [resource("one.test"), resource("two.test")])]);
    expect(resp.script[0].resources.map((r) => [r.meta.url, r.source])).toEqual([
      ["https://one.test/index.js", "from one.test"],
      ["https://two.test/index.js", "from two.test"],
    ]);
  });
});
