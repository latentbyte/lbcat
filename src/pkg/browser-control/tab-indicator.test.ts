import { describe, expect, it, vi } from "vitest";
import type { TabIndicator } from "./agent-window";
import {
  type OverlayCorner,
  presentIndicator,
  renderAgentOverlay,
  TabIndicatorController,
  type TabIndicatorDependencies,
} from "./tab-indicator";

function owned(sessionId: string, label?: string, paused = false): TabIndicator {
  return { kind: "owned", sessionId, label, paused, expiresAt: 5000 };
}

function controller(store: { tabs: number[] } = { tabs: [] }) {
  const deps = {
    setBadge: vi.fn<TabIndicatorDependencies["setBadge"]>(async () => {}),
    setOverlay: vi.fn<TabIndicatorDependencies["setOverlay"]>(async () => {}),
    loadPaintedTabs: vi.fn<TabIndicatorDependencies["loadPaintedTabs"]>(async () => [...store.tabs]),
    savePaintedTabs: vi.fn<TabIndicatorDependencies["savePaintedTabs"]>(async (tabIds) => {
      store.tabs = tabIds;
    }),
  };
  const instance = new TabIndicatorController(deps, { text: "●", color: "#4CAF50", title: "connected" });
  return { deps, instance };
}

describe("代理标签标识", () => {
  it("按任务标签生成缩写、稳定颜色与说明", () => {
    const first = presentIndicator(owned("abc-123", "claude fix login"));
    expect(first).toMatchObject({ text: "CF", label: "claude fix login" });
    expect(first.title).toContain("claude fix login");
    expect(presentIndicator(owned("abc-123", "other")).color).toBe(first.color);
    expect(presentIndicator(owned("abcdef12-9"))).toMatchObject({ text: "AB", label: "agent abcdef12" });
    expect(presentIndicator(owned("abc-123", "codex", true))).toMatchObject({ color: "#9E9E9E" });
    expect(presentIndicator(owned("abc-123", "codex", true)).title).toContain("paused");
    expect(presentIndicator({ kind: "off" })).toMatchObject({ text: "OFF" });
  });

  it("仅更新变化的标签并在移除时恢复全局徽标", () => {
    const { deps, instance } = controller();
    instance.apply(new Map([[1, owned("s1", "claude")]]));
    expect(deps.setBadge).toHaveBeenCalledWith(1, expect.objectContaining({ text: "CL" }));
    expect(deps.setOverlay).toHaveBeenCalledWith(1, expect.objectContaining({ label: "claude" }));
    deps.setBadge.mockClear();
    deps.setOverlay.mockClear();
    instance.apply(new Map([[1, owned("s1", "claude")]]));
    expect(deps.setBadge).not.toHaveBeenCalled();
    instance.apply(new Map());
    expect(deps.setBadge).toHaveBeenCalledWith(1, { text: "●", color: "#4CAF50", title: "connected" });
    expect(deps.setOverlay).toHaveBeenCalledWith(1, null);
  });

  it("关闭访问的标签只显示徽标而不在页面绘制边框", () => {
    const { deps, instance } = controller();
    instance.apply(new Map([[2, { kind: "off" }]]));
    expect(deps.setBadge).toHaveBeenCalledWith(2, expect.objectContaining({ text: "OFF" }));
    expect(deps.setOverlay).toHaveBeenCalledWith(2, null);
  });

  it("页面导航后重新绘制当前标识", () => {
    const { deps, instance } = controller();
    instance.apply(new Map([[1, owned("s1", "claude")]]));
    deps.setOverlay.mockClear();
    instance.refresh(1);
    instance.refresh(9);
    expect(deps.setOverlay).toHaveBeenCalledTimes(1);
    expect(deps.setOverlay).toHaveBeenCalledWith(1, expect.objectContaining({ label: "claude" }));
  });

  it("全局徽标变化时同步已恢复默认的标签颜色而不覆盖代理标签", () => {
    const { deps, instance } = controller();
    instance.apply(
      new Map([
        [1, owned("s1")],
        [2, owned("s2")],
      ])
    );
    instance.apply(new Map([[2, owned("s2")]]));
    deps.setBadge.mockClear();
    instance.setDefaults({ text: "×", color: "#F44336", title: "disconnected" });
    expect(deps.setBadge).toHaveBeenCalledTimes(1);
    expect(deps.setBadge).toHaveBeenCalledWith(1, { text: "×", color: "#F44336", title: "disconnected" });
  });

  it("标签关闭后不再跟踪", () => {
    const { deps, instance } = controller();
    instance.apply(new Map([[1, owned("s1")]]));
    instance.forget(1);
    deps.setBadge.mockClear();
    instance.apply(new Map());
    instance.setDefaults({ text: "×", color: "#F44336", title: "disconnected" });
    expect(deps.setBadge).not.toHaveBeenCalled();
  });

  it("返回最早的租约到期时间用于刷新", () => {
    const { instance } = controller();
    expect(instance.nextExpiry()).toBeUndefined();
    instance.apply(
      new Map<number, TabIndicator>([
        [1, { ...owned("s1"), expiresAt: 900 } as TabIndicator],
        [2, owned("s2")],
        [3, { kind: "off" }],
      ])
    );
    expect(instance.nextExpiry()).toBe(900);
  });

  it("暂停的租约不会到期，不参与刷新计时", () => {
    const { instance } = controller();
    instance.apply(
      new Map<number, TabIndicator>([[1, { ...owned("s1"), paused: true, expiresAt: 900 } as TabIndicator]])
    );
    expect(instance.nextExpiry()).toBeUndefined();
  });
});

describe("服务进程重启后的徽标", () => {
  it("重启后清除停机期间结束的租约留在页面上的边框，仍有租约的标签不清除", async () => {
    const { deps, instance } = controller({ tabs: [1, 2] });
    await instance.resume();
    expect(deps.setOverlay).not.toHaveBeenCalled();
    instance.apply(new Map([[2, owned("s2")]]));
    expect(deps.setOverlay).toHaveBeenCalledWith(1, null);
    expect(deps.setOverlay).not.toHaveBeenCalledWith(2, null);
    expect(deps.setOverlay).toHaveBeenLastCalledWith(2, expect.objectContaining({ paused: false }));
    deps.setOverlay.mockClear();
    instance.apply(new Map());
    expect(deps.setOverlay).toHaveBeenCalledTimes(1);
    expect(deps.setOverlay).toHaveBeenCalledWith(2, null);
  });

  it("标识先于恢复记录到达时，恢复直接清除已无标识标签的边框", async () => {
    const { deps, instance } = controller({ tabs: [1, 2] });
    instance.apply(new Map([[2, owned("s2")]]));
    deps.setOverlay.mockClear();
    await instance.resume();
    expect(deps.setOverlay).toHaveBeenCalledTimes(1);
    expect(deps.setOverlay).toHaveBeenCalledWith(1, null);
  });

  it("重启后把上次留下标签专属徽标的标签恢复为当前全局徽标", async () => {
    const store = { tabs: [] as number[] };
    const before = controller(store);
    await before.instance.resume();
    before.instance.apply(
      new Map([
        [1, owned("s1")],
        [2, owned("s2")],
      ])
    );
    before.instance.apply(new Map([[2, owned("s2")]]));
    before.instance.setNotes(new Map([[3, 1]]));
    expect(store.tabs.sort()).toEqual([1, 2, 3]);

    // 重启：内存状态丢失，浏览器仍保留各标签的专属徽标；标签 2 的租约在停机期间结束
    const after = controller(store);
    after.instance.setDefaults({ text: "×", color: "#F44336", title: "disconnected" });
    after.instance.setNotes(new Map([[3, 1]]));
    after.deps.setBadge.mockClear();
    await after.instance.resume();
    expect(after.deps.setBadge).toHaveBeenCalledTimes(2);
    expect(after.deps.setBadge).toHaveBeenCalledWith(1, { text: "×", color: "#F44336", title: "disconnected" });
    expect(after.deps.setBadge).toHaveBeenCalledWith(2, { text: "×", color: "#F44336", title: "disconnected" });
    expect(store.tabs.sort()).toEqual([1, 2, 3]);

    after.deps.setBadge.mockClear();
    after.instance.setDefaults({ text: "●", color: "#4CAF50", title: "connected" });
    expect(after.deps.setBadge).toHaveBeenCalledWith(1, { text: "●", color: "#4CAF50", title: "connected" });
    expect(after.deps.setBadge).toHaveBeenCalledWith(2, { text: "●", color: "#4CAF50", title: "connected" });
  });

  it("读取旧记录期间绘制的标签不会被覆盖或重复恢复", async () => {
    const store = { tabs: [1, 2] };
    const { deps, instance } = controller(store);
    let release!: () => void;
    deps.loadPaintedTabs.mockImplementationOnce(
      () => new Promise<number[]>((resolve) => (release = () => resolve([...store.tabs])))
    );
    const resumed = instance.resume();
    instance.apply(new Map([[2, owned("s2", "claude")]]));
    expect(deps.savePaintedTabs).not.toHaveBeenCalled();
    deps.setBadge.mockClear();
    release();
    await resumed;
    expect(deps.setBadge).toHaveBeenCalledTimes(1);
    expect(deps.setBadge).toHaveBeenCalledWith(1, { text: "●", color: "#4CAF50", title: "connected" });
    expect(store.tabs.sort()).toEqual([1, 2]);
  });

  it("重启前已关闭的标签不再跟踪", async () => {
    const store = { tabs: [7] };
    const { deps, instance } = controller(store);
    deps.setBadge.mockRejectedValueOnce(new Error("No tab with id: 7"));
    await instance.resume();
    expect(store.tabs).toEqual([]);
    deps.setBadge.mockClear();
    instance.setDefaults({ text: "×", color: "#F44336", title: "disconnected" });
    expect(deps.setBadge).not.toHaveBeenCalled();
  });

  it("标签关闭后从记录中移除", async () => {
    const store = { tabs: [] as number[] };
    const { instance } = controller(store);
    await instance.resume();
    instance.apply(new Map([[1, owned("s1")]]));
    expect(store.tabs).toEqual([1]);
    instance.forget(1);
    expect(store.tabs).toEqual([]);
  });
});

describe("页面便签徽标", () => {
  it("未读便签数量优先显示在徽标上且保留代理说明", () => {
    const { deps, instance } = controller();
    instance.apply(new Map([[1, owned("s1", "claude")]]));
    deps.setBadge.mockClear();
    deps.setOverlay.mockClear();
    instance.setNotes(new Map([[1, 2]]));
    expect(deps.setBadge).toHaveBeenCalledWith(1, {
      text: "2",
      color: "#F57C00",
      title: "2 agent notes need attention\nAgent: claude",
    });
    expect(deps.setOverlay).not.toHaveBeenCalled();
    instance.setNotes(new Map());
    expect(deps.setBadge).toHaveBeenLastCalledWith(1, expect.objectContaining({ text: "CL" }));
  });

  it("仅有便签的标签在便签清空后恢复全局徽标", () => {
    const { deps, instance } = controller();
    instance.setNotes(new Map([[3, 12]]));
    expect(deps.setBadge).toHaveBeenCalledWith(3, expect.objectContaining({ text: "9+" }));
    expect(deps.setOverlay).not.toHaveBeenCalled();
    instance.setNotes(new Map([[3, 12]]));
    expect(deps.setBadge).toHaveBeenCalledTimes(1);
    instance.setNotes(new Map());
    expect(deps.setBadge).toHaveBeenLastCalledWith(3, { text: "●", color: "#4CAF50", title: "connected" });
    deps.setBadge.mockClear();
    instance.setDefaults({ text: "×", color: "#F44336", title: "disconnected" });
    expect(deps.setBadge).toHaveBeenCalledWith(3, { text: "×", color: "#F44336", title: "disconnected" });
  });

  it("代理离开标签后仍显示便签数量", () => {
    const { deps, instance } = controller();
    instance.apply(new Map([[1, owned("s1", "claude")]]));
    instance.setNotes(new Map([[1, 1]]));
    instance.apply(new Map());
    expect(deps.setBadge).toHaveBeenLastCalledWith(1, {
      text: "1",
      color: "#F57C00",
      title: "1 agent note needs attention",
    });
    expect(deps.setOverlay).toHaveBeenLastCalledWith(1, null);
  });

  it("导航后重绘便签徽标", () => {
    const { deps, instance } = controller();
    instance.setNotes(new Map([[4, 1]]));
    deps.setBadge.mockClear();
    instance.refresh(4);
    expect(deps.setBadge).toHaveBeenCalledWith(4, expect.objectContaining({ text: "1" }));
    expect(deps.setOverlay).not.toHaveBeenCalled();
  });
});

describe("代理覆盖层拖动", () => {
  const CORNER_KEY = "test.overlayCorner";
  const view = { label: "claude", color: "#E53935", paused: false };

  function render(corner?: OverlayCorner) {
    let root: ShadowRoot | undefined;
    const attach = Element.prototype.attachShadow;
    const spy = vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element, init) {
      root = attach.call(this, init);
      return root;
    });
    renderAgentOverlay(view, { stopMessage: "stop", corner, cornerKey: CORNER_KEY });
    spy.mockRestore();
    const pill = root!.querySelector<HTMLElement>("[data-pill]")!;
    return { pill };
  }

  // jsdom 不做布局，按当前锚定的角落与平移推算标签位置
  function layout(pill: HTMLElement) {
    pill.setPointerCapture = () => {};
    pill.getBoundingClientRect = () => {
      const [dx, dy] = (pill.style.transform.match(/-?[\d.]+/g) ?? ["0", "0"]).map(Number);
      const left = pill.style.left === "auto" ? window.innerWidth - 10 - 100 : 10;
      const top = pill.style.top === "auto" ? window.innerHeight - 10 - 24 : 10;
      return new DOMRect(left + dx, top + dy, 100, 24);
    };
  }

  function pointer(target: Element, type: string, x: number, y: number) {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
  }

  function anchors(pill: HTMLElement) {
    const { top, right, bottom, left } = pill.style;
    return { top, right, bottom, left };
  }

  it("默认停靠在右下角并按保存的角落渲染", () => {
    expect(anchors(render().pill)).toEqual({ top: "auto", right: "10px", bottom: "10px", left: "auto" });
    expect(anchors(render("top-left").pill)).toEqual({ top: "10px", right: "auto", bottom: "auto", left: "10px" });
  });

  it("拖过屏幕中线后吸附到最近的角落并保存", async () => {
    const { pill } = render();
    layout(pill);
    const now = vi.spyOn(performance, "now");
    now.mockReturnValue(0);
    pointer(pill, "pointerdown", 900, 740);
    now.mockReturnValue(1000);
    pointer(pill, "pointermove", 100, 100);
    now.mockReturnValue(2000);
    pointer(pill, "pointerup", 100, 100);
    now.mockRestore();
    expect(anchors(pill)).toEqual({ top: "10px", right: "auto", bottom: "auto", left: "10px" });
    expect((await chrome.storage.local.get(CORNER_KEY))[CORNER_KEY]).toBe("top-left");
  });

  it("快速甩动时按速度方向选择角落", () => {
    const { pill } = render();
    layout(pill);
    const now = vi.spyOn(performance, "now");
    now.mockReturnValue(0);
    pointer(pill, "pointerdown", 900, 740);
    now.mockReturnValue(40);
    pointer(pill, "pointermove", 900, 600);
    now.mockReturnValue(50);
    pointer(pill, "pointerup", 900, 600);
    now.mockRestore();
    expect(anchors(pill)).toEqual({ top: "10px", right: "10px", bottom: "auto", left: "auto" });
  });

  it("页面抢先注册同名自定义元素也拿不到标识的封闭 shadow root", () => {
    let internals: ElementInternals | undefined;
    customElements.define(
      "lbcat-agent-indicator",
      class extends HTMLElement {
        constructor() {
          super();
          internals = this.attachInternals();
        }
      }
    );
    render();
    expect(internals?.shadowRoot ?? null).toBeNull();
    expect(document.getElementById("lbcat-agent-indicator")!.localName).toBe("div");
  });

  it("从按钮开始的指针操作不会拖动标签", () => {
    const { pill } = render();
    layout(pill);
    const stop = pill.querySelector("button")!;
    pointer(stop, "pointerdown", 900, 740);
    pointer(pill, "pointermove", 100, 100);
    pointer(pill, "pointerup", 100, 100);
    expect(pill.style.transform).toBe("");
    expect(anchors(pill)).toEqual({ top: "auto", right: "10px", bottom: "10px", left: "auto" });
  });
});
