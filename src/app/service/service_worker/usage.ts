import type { IMessageQueue } from "@Packages/message/message_queue";
import type { TInstallScript } from "../queue";
import { usage, watchUsagePermission } from "@App/pkg/usage";

// opt-in usage counts: a brand-new script the user installed is the core action. updates, sync,
// subscriptions and system installs are not counted; the tracker sends nothing while the switch is off
export function initUsage(mq: Pick<IMessageQueue, "subscribe">): void {
  watchUsagePermission();
  mq.subscribe<TInstallScript>("installScript", ({ update, upsertBy }) => {
    if (update || upsertBy !== "user") return;
    void usage().track("userscript-installed");
  });
}
