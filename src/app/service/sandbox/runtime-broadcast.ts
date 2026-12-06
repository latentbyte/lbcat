type RuntimeWithOnMessage = { onMessage?: { addListener(callback: () => undefined): void } };

// Firefox has no manifest "sandbox" pages, so sandbox.html runs as an ordinary extension frame inside the event page.
// Every MessageQueue.publish broadcast (runtime.sendMessage) then reaches this frame. While the frame has no
// runtime.onMessage listener, Firefox logs "uncaught exception: Object { message }" from its own messaging code
// (first seen at startup on the setSandboxLanguage broadcast). A no-op listener makes that error go away.
// Chrome sandbox pages have no extension APIs, so this is a no-op there.
export function absorbRuntimeBroadcasts(runtime: RuntimeWithOnMessage | undefined = globalThis.chrome?.runtime) {
  runtime?.onMessage?.addListener(() => undefined);
}
