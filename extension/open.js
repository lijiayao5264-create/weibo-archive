async function openArchive() {
  const url = chrome.runtime.getURL('index.html');
  const existing = (await chrome.tabs.query({})).find(t => t.url === url);
  if (existing) {
    await chrome.tabs.update(existing.id, {active: true});
    await chrome.windows.update(existing.windowId, {focused: true});
  } else await chrome.tabs.create({url});
}
chrome.action.onClicked.addListener(openArchive);
chrome.runtime.onInstalled.addListener(info => { if (info.reason === 'install') openArchive(); });
