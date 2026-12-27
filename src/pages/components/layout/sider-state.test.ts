import { describe, expect, it } from "vitest";
import { initialSiderCollapsed } from "./sider-state";

describe("选项页侧栏初始状态", () => {
  it("没有保存过选择时，手机宽度默认收起，桌面宽度默认展开", () => {
    expect(initialSiderCollapsed(undefined, 390)).toBe(true);
    expect(initialSiderCollapsed(undefined, 1440)).toBe(false);
  });

  it("用户保存过的选择优先于宽度", () => {
    expect(initialSiderCollapsed("false", 390)).toBe(false);
    expect(initialSiderCollapsed("true", 1440)).toBe(true);
  });
});
