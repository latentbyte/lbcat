import { vi } from "vitest";

// jsdom 内部的实现对象：包装对象上以 Symbol("impl") 为键保存
type Impl = { isTrusted: boolean; _attached: boolean; _dispatch: (event: Impl) => boolean };
const impl = (wrapper: object): Impl => {
  const symbol = Object.getOwnPropertySymbols(wrapper).find((item) => item.description === "impl");
  if (!symbol) throw new Error("not a jsdom wrapper");
  return (wrapper as Record<symbol, Impl>)[symbol];
};

// 截获 attachShadow 创建的 shadow root（封闭模式下页面和测试都拿不到），返回最近一次的 root。
// jsdom 只给文档树里的 iframe 建浏览上下文，shadow tree 里的不加载；把 root 标记为已挂载，让放进去的 iframe 像浏览器里一样加载。
// 需在 afterEach 里 vi.restoreAllMocks() 还原
export function captureShadowRoots(): () => ShadowRoot | undefined {
  let last: ShadowRoot | undefined;
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element, init) {
    last = attach.call(this, init);
    impl(last)._attached = true;
    return last;
  });
  return () => last;
}

// jsdom 里脚本派发的事件都不可信；模拟人工操作时把事件标为可信，再绕过会重置 isTrusted 的 dispatchEvent 直接派发
export function dispatchTrusted(target: EventTarget, event: Event): void {
  const inner = impl(event);
  inner.isTrusted = true;
  impl(target)._dispatch(inner);
}

export function trustedClick(target: Element): void {
  const { MouseEvent } = target.ownerDocument.defaultView as unknown as { MouseEvent: typeof globalThis.MouseEvent };
  dispatchTrusted(target, new MouseEvent("click", { bubbles: true, composed: true, cancelable: true, button: 0 }));
}
