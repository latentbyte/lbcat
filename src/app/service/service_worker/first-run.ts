// a store install opens the options page once; its first-use tour starts with agent setup
export const FIRST_RUN_PAGE = "/src/options.html";

// only a fresh install opens it; updates and browser updates keep the notice-only behavior
export function openFirstRunPageOnInstall(details: chrome.runtime.InstalledDetails) {
  if (details.reason === "install") openFirstRunPage();
}

function openFirstRunPage() {
  chrome.tabs.create({ url: chrome.runtime.getURL(FIRST_RUN_PAGE) }, () => {
    const lastError = chrome.runtime.lastError;
    if (lastError) {
      console.error("chrome.runtime.lastError in chrome.tabs.create:", lastError);
    }
  });
}
