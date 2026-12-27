// Open the side panel when the user clicks the extension's toolbar icon.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('[Browser Agent] setPanelBehavior failed:', err));
