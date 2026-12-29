// ISOLATED-world content script. Chay cung luc voi main-world.js.
// Nhiem vu:
//   - Dong bo cau hinh (enabled, debug) tu chrome.storage sang sessionStorage
//     de main-world.js doc duoc (hai world khong chia sẻ biến trực tiếp).
//   - Go bo popup "Ad blockers violate YouTube's ToS" neu xuat hien.
//   - An banner quang cao tren trang (CSS lo phan lon; day la fallback DOM).

(function () {
  'use strict';

  var CONFIG_KEY = 'cqc-config';
  var REFRESH_MS = 4000;

  function readStored() {
    try {
      return new Promise(function (resolve) {
        chrome.storage.local.get(['enabled', 'debug'], function (items) {
          resolve(items || {});
        });
      });
    } catch (e) {
      return Promise.resolve({});
    }
  }

  function writeSession(data) {
    try {
      sessionStorage.setItem(CONFIG_KEY, JSON.stringify(data));
    } catch (e) {}
  }

  function sync() {
    readStored().then(function (items) {
      writeSession({
        enabled: items.enabled !== false,
        debug: items.debug === true
      });
    });
  }

  sync();
  setInterval(sync, REFRESH_MS);

  try {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area === 'local') sync();
    });
  } catch (e) {}

  // --- bo popup "Experiencing interruptions?" / anti-adblock ---

  // Chi xoa dialog/backdrop cua popup anti-adblock, khong xoa dialog hop le
  // (settings, share, playlist...). Popup nay luon chua yt-mealbar-promo-renderer
  // hoac ytd-enforcement-message-view-model.
  var ANTI_ADBLOCK_MARKERS = 'yt-mealbar-promo-renderer, ytd-enforcement-message-view-model';

  var ANTI_ADBLOCK_SELECTORS = [
    'tp-yt-paper-dialog:has(yt-mealbar-promo-renderer)',
    'tp-yt-paper-dialog:has(ytd-enforcement-message-view-model)',
    'yt-mealbar-promo-renderer',
    'ytd-enforcement-message-view-model'
  ];

  function hasAntiAdblockMarker(node) {
    try {
      if (!node || !node.querySelector) return false;
      return !!node.querySelector(ANTI_ADBLOCK_MARKERS);
    } catch (e) {
      return false;
    }
  }

  function removePopups() {
    try {
      var dialogRemoved = false;
      for (var i = 0; i < ANTI_ADBLOCK_SELECTORS.length; i++) {
        var nodes = document.querySelectorAll(ANTI_ADBLOCK_SELECTORS[i]);
        for (var j = 0; j < nodes.length; j++) {
          var node = nodes[j];
          if (node.tagName === 'TP-YT-PAPER-DIALOG' && !hasAntiAdblockMarker(node)) continue;
          node.remove();
          dialogRemoved = true;
        }
      }
      // Backdrop chi xoa khi khong con dialog nao khac dang mo.
      if (dialogRemoved) {
        var backdrops = document.querySelectorAll('tp-yt-iron-overlay-backdrop');
        for (var k = 0; k < backdrops.length; k++) {
          var bd = backdrops[k];
          var anyDialogLeft = document.querySelector('tp-yt-paper-dialog');
          if (!anyDialogLeft) bd.remove();
        }
      }
      // Mo khoa scroll neu popup khien trang bi khoa.
      var body = document.body;
      if (body && body.getAttribute('overflow') === 'hidden') {
        var anyDialog = document.querySelector('tp-yt-paper-dialog[opened]');
        if (!anyDialog) {
          body.removeAttribute('overflow');
        }
      }
    } catch (e) {}
  }

  function debounce(fn, ms) {
    var t = null;
    return function () {
      if (t) clearTimeout(t);
      t = setTimeout(function () { t = null; fn(); }, ms);
    };
  }

  var schedulePopups = debounce(removePopups, 150);

  try {
    var obs = new MutationObserver(schedulePopups);
    obs.observe(document.documentElement || document, { childList: true, subtree: true });
  } catch (e) {}

  removePopups();
  setInterval(removePopups, 1500);
})();
