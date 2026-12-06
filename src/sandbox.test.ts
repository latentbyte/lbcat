import { describe, expect, it, vi } from "vitest";

const { absorbRuntimeBroadcasts } = vi.hoisted(() => ({ absorbRuntimeBroadcasts: vi.fn() }));
vi.mock("./app/service/sandbox/runtime-broadcast", () => ({ absorbRuntimeBroadcasts }));
vi.mock("./app/service/sandbox", () => ({
  SandboxManager: class {
    initManager() {}
  },
}));

import "./sandbox";

describe("sandbox entry", () => {
  it("absorbs runtime broadcasts so Firefox does not log an uncaught rejection", () => {
    expect(absorbRuntimeBroadcasts).toHaveBeenCalledTimes(1);
  });
});
