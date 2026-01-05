async function injectIfNeeded(tabId) {
  try {
    // ping content; if it throws, we’ll inject
    await chrome.tabs.sendMessage(tabId, { type: "INBOXIQ_PING" });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"]
    });
  }
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;
  // Don't try on restricted pages
  const url = tab.url || "";
  if (/^chrome:|^chrome-extension:|^chromewebstore:|^edge:/.test(url)) {
    console.warn("InboxIQ: cannot inject on this page.");
    return;
  }
  await injectIfNeeded(tab.id);
  chrome.tabs.sendMessage(tab.id, { type: "INBOXIQ_TOGGLE_PANEL" }).catch(()=>{});
});
