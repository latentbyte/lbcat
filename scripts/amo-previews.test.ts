import { describe, expect, it } from "vitest";
import {
  fullPlan,
  inShotOrder,
  loadShots,
  parseCaptions,
  planSteps,
  pngSize,
  type Preview,
  type Shot,
} from "./amo-previews.ts";

const shots: Shot[] = [
  { position: 0, file: "a.png", caption: "A" },
  { position: 1, file: "b.png", caption: "B" },
];
const old: Preview[] = [
  { id: 1, position: 0, caption: { "en-US": "old 1" } },
  { id: 2, position: 1, caption: { "en-US": "old 2" } },
];
const kinds = (steps: ReturnType<typeof planSteps>) =>
  steps.map((s) => (s.kind === "delete" ? `delete ${s.preview.id}` : `${s.kind} ${s.shot.caption}`));

describe("AMO 预览图替换计划", () => {
  it("先上传全部新图，再删除旧图", () => {
    expect(kinds(fullPlan(old, shots))).toEqual([
      "upload A",
      "caption A",
      "upload B",
      "caption B",
      "delete 1",
      "delete 2",
    ]);
  });

  it("还有新图未上传时不删除旧图", () => {
    const partial = [...old, { id: 3, position: 0, caption: { "en-US": "A" } }];
    expect(kinds(planSteps(partial, shots))).toEqual(["upload B"]);
  });

  it("上传后标题未写入的空白预览只补标题", () => {
    const blank = [...old, { id: 3, position: 0, caption: null }];
    expect(kinds(fullPlan(blank, shots))).toEqual(["caption A", "upload B", "caption B", "delete 1", "delete 2"]);
  });

  it("重复的新图只保留一张", () => {
    const doubled = [
      { id: 3, position: 0, caption: { "en-US": "A" } },
      { id: 4, position: 0, caption: { "en-US": "A" } },
      { id: 5, position: 1, caption: { "en-US": "B" } },
    ];
    expect(kinds(planSteps(doubled, shots))).toEqual(["delete 4"]);
  });

  it("已完成时无需写入且顺序正确", () => {
    const done = [
      { id: 5, position: 1, caption: { "en-US": "B" } },
      { id: 3, position: 0, caption: { "en-US": "A" } },
    ];
    expect(fullPlan(done, shots)).toEqual([]);
    expect(inShotOrder(done, shots)).toBe(true);
    expect(inShotOrder([...done, ...old], shots)).toBe(false);
  });
});

describe("商店截图读取", () => {
  it("从 compose.html 的 CAPTIONS 读取标题", () => {
    const html = `const CAPTIONS = {\n  1: "First, shot.",\n  2: "Second",\n  tile: "Tile",\n};`;
    expect([...parseCaptions(html)]).toEqual([
      [1, "First, shot."],
      [2, "Second"],
    ]);
  });

  it("读取 PNG 尺寸并拒绝非 PNG", () => {
    const header = new Uint8Array(24);
    header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(header.buffer).setUint32(16, 1280);
    new DataView(header.buffer).setUint32(20, 800);
    expect(pngSize(header)).toEqual({ width: 1280, height: 800 });
    expect(() => pngSize(new Uint8Array(24))).toThrow();
  });

  it("仓库中的 5 张截图按顺序带标题且为 1280x800", () => {
    const loaded = loadShots();
    expect(loaded.map((s) => s.position)).toEqual([0, 1, 2, 3, 4]);
    expect(loaded[0].caption).toBe("Your coding agent works in one window you pick, with your logins.");
    expect(loaded[4].file).toMatch(/lbcat-shot-5-userscript-manager\.png$/);
  });
});
