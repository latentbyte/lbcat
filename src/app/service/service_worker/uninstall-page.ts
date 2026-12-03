import { PRODUCT_PAGE } from "./product-page";

// opened by the browser after the extension is removed; the marker lets the site count uninstalls
export const UNINSTALL_PAGE = `${PRODUCT_PAGE}?from=uninstall`;

export function setUninstallPage() {
  chrome.runtime.setUninstallURL(UNINSTALL_PAGE, () => {
    const lastError = chrome.runtime.lastError;
    if (lastError) {
      console.error("chrome.runtime.lastError in chrome.runtime.setUninstallURL:", lastError);
    }
  });
}
