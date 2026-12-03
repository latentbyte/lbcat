import { act, cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import type { CallBackProps, Props as JoyrideProps } from "react-joyride";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initLanguage } from "@App/locales/locales";
import SiderGuide, { type GuideStep } from "./SiderGuide";

let joyride: JoyrideProps;
vi.mock("react-joyride", () => ({
  default: (props: JoyrideProps) => {
    joyride = props;
    return null;
  },
  STATUS: { FINISHED: "finished", SKIPPED: "skipped" },
}));
vi.mock("@App/pages/store/AppContext", () => ({ useAppContext: () => ({ setGuideMode: vi.fn() }) }));

function CurrentPath() {
  return <div data-testid="path">{useLocation().pathname}</div>;
}

function renderGuide() {
  render(
    <MemoryRouter initialEntries={["/"]}>
      <SiderGuide />
      <CurrentPath />
      <Routes>
        <Route path="/" element={<div className="menu-script" />} />
        <Route path="/setting" element={<div className="browser-control-status" />} />
      </Routes>
    </MemoryRouter>
  );
}

const steps = () => joyride.steps as GuideStep[];

function step(action: "next" | "prev", index: number) {
  act(() => joyride.callback!({ action, index, lifecycle: "complete", status: "running" } as CallBackProps));
}

describe("首次使用引导", () => {
  beforeAll(() => {
    initLanguage("en-US");
  });

  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal("chrome", { extension: { inIncognitoContext: false } });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("首次打开选项页时自动开始，并在欢迎后先介绍 Agent 设置", () => {
    renderGuide();

    expect(joyride.run).toBe(true);
    expect(steps()[0].content).toMatch(/coding agents/);
    expect(steps()[1]).toMatchObject({ route: "/setting", target: ".browser-control-status" });
    render(<>{steps()[1].content}</>);
    expect(screen.getByRole("link", { name: "set up agent control" })).toHaveAttribute(
      "href",
      "https://github.com/latentbyte/lbcat#install"
    );
  });

  it("下一步和上一步都会切到目标所在的页面，并把目标滚到可见处", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderGuide();

    step("next", 0);
    expect(screen.getByTestId("path")).toHaveTextContent("/setting");
    expect(joyride.stepIndex).toBe(1);
    expect(scrollIntoView.mock.contexts.at(-1)).toHaveClass("browser-control-status");

    step("next", 1);
    expect(screen.getByTestId("path")).toHaveTextContent(/^\/$/);
    expect(joyride.stepIndex).toBe(2);

    step("prev", 2);
    expect(screen.getByTestId("path")).toHaveTextContent("/setting");
    expect(joyride.stepIndex).toBe(1);
  });

  it("跳过后可以从帮助菜单再次打开引导", () => {
    const guide = createRef<{ open: () => void }>();
    render(
      <MemoryRouter>
        <SiderGuide ref={guide} />
      </MemoryRouter>
    );
    step("next", 0);

    act(() =>
      joyride.callback!({ action: "skip", index: 1, lifecycle: "complete", status: "skipped" } as CallBackProps)
    );
    expect(joyride.run).toBe(false);
    expect(joyride.stepIndex).toBe(0);

    act(() => guide.current!.open());
    expect(joyride.run).toBe(true);
  });

  it("已经看过引导时不会自动开始", () => {
    localStorage.setItem("firstUse", "false");
    renderGuide();

    expect(joyride.run).toBe(false);
  });
});
