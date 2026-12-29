// Popup: bat/tat chan quang cao + debug + nut tai lai trang YouTube.

(function () {
  'use strict';

  var enableToggle = document.getElementById('enableToggle');
  var debugToggle = document.getElementById('debugToggle');
  var statusText = document.getElementById('statusText');
  var reloadBtn = document.getElementById('reloadBtn');

  function setStatus(enabled) {
    if (enabled) {
      statusText.textContent = 'Dang bat';
      statusText.classList.add('active');
    } else {
      statusText.textContent = 'Dang tat';
      statusText.classList.remove('active');
    }
  }

  chrome.storage.local.get(['enabled', 'debug'], function (items) {
    var enabled = items.enabled !== false;
    enableToggle.checked = enabled;
    debugToggle.checked = items.debug === true;
    setStatus(enabled);
  });

  enableToggle.addEventListener('change', function () {
    var enabled = enableToggle.checked;
    chrome.storage.local.set({ enabled: enabled }, function () {
      setStatus(enabled);
    });
  });

  debugToggle.addEventListener('change', function () {
    chrome.storage.local.set({ debug: debugToggle.checked });
  });

  reloadBtn.addEventListener('click', function () {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      if (tabs && tabs[0]) {
        chrome.tabs.reload(tabs[0].id);
      }
    });
  });
})();
