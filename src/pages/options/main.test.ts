import { beforeEach, describe, expect, it, vi } from "vitest";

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

describe("options entrypoint", () => {
  beforeEach(() => {
    vi.resetModules();
    usageSpies.trackAppActive.mockClear();
  });

  it("records app-active on open", async () => {
    await import("./main.tsx");
    expect(usageSpies.trackAppActive).toHaveBeenCalledTimes(1);
  });
});
