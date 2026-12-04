import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import process from "node:process";

describe("发布版本号", () => {
  // spawns node; exceeds the 500ms CLI timeout under parallel load
  it("应使用标准语义版本且不添加四段版本或预发布标签", { timeout: 10_000 }, () => {
    const root = mkdtempSync(join(tmpdir(), "lbcat-version-"));
    try {
      mkdirSync(join(root, "src"));
      writeFileSync(join(root, "package.json"), JSON.stringify({ name: "lbcat", version: "4.0.0-az" }));
      writeFileSync(join(root, "src/manifest.json"), JSON.stringify({ version: "4.0.0", version_name: "4.0.0-az" }));
      const goVersion = join(root, "backend/browser-control/internal/protocol/version.go");
      mkdirSync(dirname(goVersion), { recursive: true });
      writeFileSync(goVersion, 'package protocol\n\nconst Version = "4.0.0"\n\nconst MinExtensionVersion = "4.0.0"\n');
      execFileSync(process.execPath, [resolve("scripts/set-version.mjs"), "4.1.0"], { cwd: root });
      expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version).toBe("4.1.0");
      const manifest = JSON.parse(readFileSync(join(root, "src/manifest.json"), "utf8"));
      expect(manifest.version).toBe("4.1.0");
      expect(manifest.name).toBe("LBcat");
      expect(manifest).not.toHaveProperty("version_name");
      expect(readFileSync(goVersion, "utf8")).toBe(
        'package protocol\n\nconst Version = "4.1.0"\n\nconst MinExtensionVersion = "4.0.0"\n'
      );
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  it("Browser Control 的 Go 版本号应与 package.json 一致", () => {
    const { version } = JSON.parse(readFileSync("package.json", "utf8"));
    const goSource = readFileSync("backend/browser-control/internal/protocol/version.go", "utf8");
    expect(goSource).toContain(`const Version = "${version}"`);
  });
});
