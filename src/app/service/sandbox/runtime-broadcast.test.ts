import { describe, expect, it, vi } from "vitest";
import { absorbRuntimeBroadcasts } from "./runtime-broadcast";

describe("absorbRuntimeBroadcasts", () => {
  it("registers a no-op runtime.onMessage listener when the frame has extension APIs (Firefox)", () => {
    const addListener = vi.fn();
    absorbRuntimeBroadcasts({ onMessage: { addListener } });
    expect(addListener).toHaveBeenCalledTimes(1);
    const listener = addListener.mock.calls[0][0];
    // returns undefined: no async response is claimed, so the broadcast sender sees no reply
    expect(listener({ msgQueue: "setSandboxLanguage" }, {}, vi.fn())).toBeUndefined();
  });

  it("does nothing in a Chrome sandbox page without runtime messaging", () => {
    expect(() => absorbRuntimeBroadcasts(undefined)).not.toThrow();
    expect(() => absorbRuntimeBroadcasts({})).not.toThrow();
  });
});
