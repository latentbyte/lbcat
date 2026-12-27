import { describe, expect, it, vi } from "vitest";

const usageSpies = vi.hoisted(() => ({
  trackAppActive: vi.fn(async () => false),
}));

vi.mock("react-dom/client", () => ({
  default: { createRoot: vi.fn(() => ({ render: vi.fn() })) },
}));
vi.mock("@App/pkg/usage", () => ({
  usage: () => usageSpies,
}));
vi.mock("@App/app/logger/core.ts", () => ({
  default: class {
    logger() {
      return { debug: vi.fn() };
    }
  },
}));
vi.mock("@App/app/logger/db_writer.ts", () => ({ default: class {} }));
vi.mock("@App/app/repo/logger.ts", () => ({ LoggerDAO: class {} }));
vi.mock("@App/pkg/utils/monaco-editor", () => ({ registerEditor: vi.fn() }));
vi.mock("@App/app/migrate.ts", () => ({ default: vi.fn() }));
vi.mock("@App/locales/locales", () => ({}));
vi.mock("../components/layout/MainLayout.tsx", () => ({
  default: ({ children }: { children?: unknown }) => children,
}));
vi.mock("../components/layout/Sider.tsx", () => ({ default: () => null }));
vi.mock("../store/AppContext.tsx", () => ({
  AppProvider: ({ children }: { children?: unknown }) => children,
}));

// 静态导入：编译整个设置页依赖图的耗时计入文件加载，不占用单个测试的超时时间
import "./main.tsx";

describe("options entrypoint", () => {
  it("records app-active on open", () => {
    expect(usageSpies.trackAppActive).toHaveBeenCalledTimes(1);
  });
});
