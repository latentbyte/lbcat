import type FileSystem from "@Packages/filesystem/filesystem";
import { base64ToBlob } from "../utils/utils";
import { toStorageValueStr } from "../utils/utils";
import type { BackupData, ResourceBackup, ScriptBackupData, SubscribeBackupData } from "./struct";
import { md5OfText } from "../utils/crypto";
import type { FileCreateOptions } from "@Packages/filesystem/filesystem";

export default class BackupExport {
  fs: FileSystem;

  constructor(fileSystem: FileSystem) {
    this.fs = fileSystem;
  }

  // 导出备份数据
  export(data: BackupData): Promise<void> {
    const scriptNames = this.uniqueFilenames(data.script.map((item) => item.options!.meta.name));
    const subscribeNames = this.uniqueFilenames(data.subscribe.map((item) => item.options!.meta.name));
    // 写入脚本备份
    return Promise.all([
      ...data.script.flatMap((item, i) => this.writeScript(item, scriptNames[i])),
      ...data.subscribe.flatMap((item, i) => this.writeSubscribe(item, subscribeNames[i])),
    ]).then(() => {
      return;
    });
  }

  // 将名称中的特殊字符替换为下划线。重名时追加序号，否则后写入的会覆盖先写入的；
  // 比较时忽略大小写，因为部分网盘与系统的文件名不区分大小写
  uniqueFilenames(names: string[]): string[] {
    const filenames = names.map((name) => name.replace(/[\\/\\:*?"<>|]/g, "_"));
    const originals = new Set(filenames.map((filename) => filename.toLowerCase()));
    const used = new Set<string>();
    return filenames.map((filename) => {
      let unique = filename;
      for (let i = 2; used.has(unique.toLowerCase()); i += 1) {
        const candidate = `${filename} (${i})`;
        // 序号不能占用其他脚本的原名
        if (!originals.has(candidate.toLowerCase())) unique = candidate;
      }
      used.add(unique.toLowerCase());
      return unique;
    });
  }

  writeScript(script: ScriptBackupData, filename: string): Promise<void>[] {
    // 写脚本文件
    const writeCode = script.code;

    // 写入脚本options.json
    const writeOptions = JSON.stringify(script.options);

    // 写入脚本storage.json
    // 不想兼容tm的导出规则了,直接写入storage.json
    const storage = { ...script.storage };
    const data = storage.data;
    for (const key of Object.keys(data)) {
      data[key] = toStorageValueStr(data[key]);
    }
    const wrtieStorage = JSON.stringify(storage);

    const fileOpts = { modifiedDate: script.lastModificationDate } as FileCreateOptions;
    const fileOptsStorage = { modifiedDate: storage.ts || script.lastModificationDate } as FileCreateOptions;
    return [
      // 写脚本文件
      this.fs.create(`${filename}.user.js`, fileOpts).then((fileWriter) => fileWriter.write(writeCode)),
      // 写入脚本options.json
      this.fs.create(`${filename}.options.json`, fileOpts).then((fileWriter) => fileWriter.write(writeOptions)),
      // 写入脚本storage.json
      this.fs.create(`${filename}.storage.json`, fileOptsStorage).then((fileWriter) => fileWriter.write(wrtieStorage)),
      // 写入脚本资源文件
      ...this.writeResource(filename, script.resources, "resources", fileOpts),
      ...this.writeResource(filename, script.requires, "requires", fileOpts),
      ...this.writeResource(filename, script.requiresCss, "requires.css", fileOpts),
    ];
  }

  writeResource(
    filename: string,
    resources: ResourceBackup[],
    type: "resources" | "requires" | "requires.css",
    fileOpts: FileCreateOptions
  ): Promise<void>[] {
    return resources.flatMap((item) => {
      // md5是tm的导出规则
      const md5 = md5OfText(`${type}${item.meta.url}`);
      const writeSource = item.source || base64ToBlob(item.base64);
      const writeMeta = JSON.stringify(item.meta);
      return [
        this.fs
          .create(`${filename}.user.js-${md5}-${item.meta.name}`, fileOpts)
          .then((fileWriter) => fileWriter.write(writeSource)),
        this.fs
          .create(`${filename}.user.js-${md5}-${item.meta.name}.${type}.json`, fileOpts)
          .then((fileWriter) => fileWriter.write(writeMeta)),
      ];
    });
  }

  writeSubscribe(subscribe: SubscribeBackupData, filename: string): Promise<void>[] {
    const writeSource = subscribe.source;
    const writeOptions = JSON.stringify(subscribe.options);
    return [
      // 写入订阅文件
      this.fs.create(`${filename}.user.sub.js`).then((fileWriter) => fileWriter.write(writeSource)),
      // 写入订阅options.json
      this.fs.create(`${filename}.user.sub.options.json`).then((fileWriter) => fileWriter.write(writeOptions)),
    ];
  }
}
