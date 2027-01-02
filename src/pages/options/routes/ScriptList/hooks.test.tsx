import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Script } from "@App/app/repo/scripts";

const handlers = vi.hoisted(() => ({}) as Record<string, (msg: any) => void>);

vi.mock("@App/app/cache", () => ({
  cacheInstance: {
    tx: async (_key: string, cb: (value: undefined, tx: { set: () => void; del: () => void }) => unknown) =>
      cb(undefined, { set: () => {}, del: () => {} }),
  },
}));
vi.mock("@App/pages/store/global", () => ({
  systemConfig: { getFaviconService: vi.fn().mockResolvedValue("google") },
  subscribeMessage: vi.fn((topic: string, handler: (msg: any) => void) => {
    handlers[topic] = handler;
    return () => {};
  }),
}));
vi.mock("@App/pages/store/features/script", () => ({
  fetchScriptList: vi.fn(),
  fetchScript: vi.fn(),
}));
vi.mock("@App/pages/store/favicons", () => ({ loadScriptFavicons: vi.fn() }));
vi.mock("@App/app/repo/favicon", () => ({
  FaviconDAO: class {
    delete = vi.fn().mockResolvedValue(undefined);
  },
}));

import { fetchScript, fetchScriptList } from "@App/pages/store/features/script";
import { loadScriptFavicons } from "@App/pages/store/favicons";
import { useScriptDataManagement } from "./hooks";

const fav = (host: string) => ({ match: `*://${host}/*`, website: `https://${host}`, icon: `blob:${host}` });

const asyncResults = (result: { uuid: string; fav: ReturnType<typeof fav>[] }) =>
  async function* () {
    yield { chunkResults: [result], pendingCount: 0 };
  };

describe("useScriptDataManagement", () => {
  beforeEach(() => {
    vi.mocked(fetchScriptList).mockReset();
    vi.mocked(fetchScript).mockReset();
    vi.mocked(loadScriptFavicons).mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("脚本更新后刷新图标和站点链接", async () => {
    const oldScript = {
      uuid: "u1",
      metadata: { match: ["*://old.example/*"] },
    } as unknown as Script;
    const newScript = {
      ...oldScript,
      updatetime: 2,
      metadata: { match: ["*://new.example/*"] },
    } as unknown as Script;
    vi.mocked(fetchScriptList).mockResolvedValue([oldScript]);
    vi.mocked(fetchScript).mockResolvedValue(newScript);
    vi.mocked(loadScriptFavicons)
      .mockImplementationOnce(asyncResults({ uuid: "u1", fav: [fav("old.example")] }) as never)
      .mockImplementationOnce(asyncResults({ uuid: "u1", fav: [fav("new.example")] }) as never);

    const { result } = renderHook(() => useScriptDataManagement());
    await waitFor(() => expect(result.current.scriptList[0]?.favorite).toEqual([fav("old.example")]));

    await act(async () => {
      handlers.installScript?.({ script: { uuid: "u1" }, update: true, upsertBy: "user" });
    });

    await waitFor(() => expect(result.current.scriptList[0]?.favorite).toEqual([fav("new.example")]), {
      timeout: 1000,
    });
  });
});
