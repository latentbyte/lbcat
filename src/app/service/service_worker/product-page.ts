import { ExtVersion } from "@App/app/const";
import { t } from "@App/locales/locales";
import { InfoNotification } from "./utils";

// LBcat's page on latentbyte.com; its "What's new" section lists the notes in release-notes/
export const PRODUCT_PAGE = "https://latentbyte.com/products/lbcat";
// the marker lets the site count visits from update notices
export const RELEASE_NOTES_PAGE = `${PRODUCT_PAGE}?from=update#whats-new`;

export function notifyExtensionUpdated() {
  return InfoNotification(t("ext_update_notification"), t("ext_update_notification_desc", { version: ExtVersion }), {
    url: RELEASE_NOTES_PAGE,
  });
}
