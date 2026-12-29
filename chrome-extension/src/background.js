// Service worker: thiet lap mac dinh + badge hien trang thai bat/tat.

chrome.runtime.onInstalled.addListener(function () {
  chrome.storage.local.get(['enabled', 'debug'], function (items) {
    var updates = {};
    if (typeof items.enabled !== 'boolean') updates.enabled = true;
    if (typeof items.debug !== 'boolean') updates.debug = false;
    if (Object.keys(updates).length > 0) {
      chrome.storage.local.set(updates);
    }
    var enabled = items.enabled !== false;
    updateBadge(enabled);
    syncRuleset(enabled);
  });
});

chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== 'local') return;
  if ('enabled' in changes) {
    var enabled = changes.enabled.newValue !== false;
    updateBadge(enabled);
    syncRuleset(enabled);
  }
});

function updateBadge(enabled) {
  try {
    chrome.action.setBadgeText({ text: enabled ? '' : 'OFF' });
    chrome.action.setBadgeBackgroundColor({ color: '#555555' });
  } catch (e) {}
}

function syncRuleset(enabled) {
  try {
    chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds: enabled ? ['block_youtube_ads'] : [],
      disableRulesetIds: enabled ? [] : ['block_youtube_ads']
    });
  } catch (e) {}
}
