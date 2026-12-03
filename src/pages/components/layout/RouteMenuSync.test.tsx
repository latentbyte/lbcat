import { act, render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { RouteMenuSync } from "./RouteMenuSync";

const routes = ["/", "/setting"];

describe("侧边栏菜单高亮跟随路由", () => {
  it("不经菜单点击的跳转也会更新选中项", async () => {
    const onRoute = vi.fn();
    const router = createMemoryRouter([{ path: "*", element: <RouteMenuSync routes={routes} onRoute={onRoute} /> }], {
      initialEntries: ["/?userConfig=abc"],
    });
    render(<RouterProvider router={router} />);
    expect(onRoute).toHaveBeenLastCalledWith("/");

    await act(() => router.navigate("/setting"));
    expect(onRoute).toHaveBeenLastCalledWith("/setting");
  });

  it("没有菜单项的页面保留上一个选中项", async () => {
    const onRoute = vi.fn();
    const router = createMemoryRouter([{ path: "*", element: <RouteMenuSync routes={routes} onRoute={onRoute} /> }]);
    render(<RouterProvider router={router} />);

    await act(() => router.navigate("/script/editor/abc"));
    expect(onRoute).toHaveBeenCalledTimes(1);
    expect(onRoute).toHaveBeenLastCalledWith("/");
  });
});
