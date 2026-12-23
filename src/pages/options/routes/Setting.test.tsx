import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const defaults: Record<string, unknown> = {
  editor_config: "",
  cloud_sync: { enable: false, syncDelete: false, syncStatus: false, filesystem: "webdav", params: {} },
  language: "en-US",
  menu_expand_num: 5,
  check_script_update_cycle: 0,
  update_disable_script: false,
  silence_update_script: false,
  enable_eslint: false,
  eslint_config: "",
  blacklist: "",
  badge_number_type: "none",
  badge_background_color: "#4e5969",
  badge_text_color: "#ffffff",
  script_menu_display_type: "all",
  favicon_service: "google",
  editor_type_definition: "",
};

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("i18next", () => ({ default: { store: { data: {} } } }));
vi.mock("prettier/standalone", () => ({ default: { format: vi.fn(async () => "") } }));
vi.mock("prettier/parser-babel", () => ({}));
vi.mock("prettier/plugins/estree", () => ({ default: {} }));
vi.mock("./utils", () => ({
  useSystemConfig: (key: string) => [defaults[key], vi.fn(), vi.fn()],
}));
vi.mock("@App/pages/store/global", () => ({
  systemConfig: {},
  subscribeMessage: () => vi.fn(),
}));
vi.mock("@App/app/logger/logger", () => ({ default: { E: (e: unknown) => e } }));
vi.mock("@Packages/filesystem/factory", () => ({ default: {} }));
vi.mock("@App/pages/components/RuntimeSetting", () => ({ default: () => null }));
vi.mock("@App/pages/components/BrowserControlStatusCard", () => ({ default: () => null }));
vi.mock("@App/pages/components/DomainRulesCard", () => ({ default: () => null }));
vi.mock("@App/pages/components/SyncConflictsCard", () => ({ default: () => null }));
vi.mock("@App/pages/components/FileSystemParams", () => ({
  default: ({ children }: { children?: unknown }) => children ?? null,
}));
vi.mock("@App/pages/components/CustomTrans", () => ({ default: () => null }));
vi.mock("@App/pages/components/UsageCard", () => ({
  default: () => <div data-testid="usage-card" />,
}));
vi.mock("@App/app/repo/favicon", () => ({ FaviconDAO: class {} }));
vi.mock("@App/pages/store/favicons", () => ({ clearFaviconMemoryCache: vi.fn() }));
vi.mock("@App/app/service/service_worker/regular_updatecheck", () => ({ initRegularUpdateCheck: vi.fn() }));
vi.mock("@App/pkg/utils/match", () => ({ blackListSelfCheck: vi.fn(() => ({ ok: true })) }));
vi.mock("@App/pkg/utils/utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  obtainBlackList: vi.fn(() => []),
}));

import Setting from "./Setting";

describe("设置页", () => {
  afterEach(cleanup);

  it("renders the usage card", async () => {
    render(<Setting />);
    expect(await screen.findByTestId("usage-card")).toBeInTheDocument();
  });
});
