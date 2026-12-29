// MAIN-world script. Chay cung world voi trang YouTube ngay tu document_start.
// Nhiem vu: chan ad data tai nguon truoc khi player/UI YouTube khoi tao:
//   1. Patch JSON.parse / JSON.stringify de loc ad fields trong JSON InnerTube.
//   2. Patch window.fetch de loc /youtubei/v1/player, /next, /browse, /search.
//   3. Patch XMLHttpRequest de loc cac response tuong tu.
//   4. Intercept ytInitialPlayerResponse / ytInitialData truoc khi app doc.
//   5. Lock google_ad_status = 1 + chan thuoc tinh "tizentube".
//   6. DOM: an overlay quang cao, auto-skip ad video (che do can thiep DOM).
//   Dung 100% ES5 de chay duoc trong moi Chrome >= 116 va WebView cu.

(function () {
  'use strict';

  if (window.__cqc_main_installed) return;
  window.__cqc_main_installed = true;

  var ENABLED = true;

  // --- helpers ---

  var nativeParse = JSON.parse;
  var nativeStringify = JSON.stringify;
  var nativeFetch = window.fetch;
  var nativeXhrOpen = XMLHttpRequest.prototype.open;

  function isObj(v) {
    return v !== null && typeof v === 'object';
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function eachProp(obj, fn) {
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      fn(keys[i], obj[keys[i]]);
    }
  }

  function clone(obj) {
    try {
      return JSON.parse(JSON.stringify(obj));
    } catch (e) {
      return obj;
    }
  }

  function debounce(fn, ms) {
    var t = null;
    return function () {
      var args = arguments;
      var self = this;
      if (t) clearTimeout(t);
      t = setTimeout(function () {
        t = null;
        fn.apply(self, args);
      }, ms || 150);
    };
  }

  // --- cau hinh doc tu storage (ISOLATED world se ghi sessionStorage) ---

  function readConfig() {
    var storage = configStore();
    if (!storage) return {};
    try {
      var raw = storage.getItem('cqc-config');
      if (raw) return nativeParse(raw);
    } catch (e) {}
    return {};
  }

  function configStore() {
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage) return sessionStorage;
    } catch (e) {}
    try {
      if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
    } catch (e) {}
    return null;
  }

  function config(key, def) {
    var c = readConfig();
    return key in c ? c[key] : def;
  }

  function syncStorage() {
    try {
      var data = readConfig();
      ENABLED = !('enabled' in data) || data.enabled !== false;
    } catch (e) {}
  }

  // --- nhan dien payload InnerTube ---

  var AD_FIELDS = ['adPlacements', 'adSlots', 'playerAds', 'paidContentOverlay'];

  var YT_MARKERS = [
    'adPlacements', 'adSlots', 'playerAds', 'streamingData', 'contents',
    'playbackContext', 'responseContext', 'videoDetails', 'playerResponse',
    'singleColumnWatchNextResults', 'engagementPanels', 'playerOverlays',
    'continuationContents'
  ];

  function looksLikeInnerTube(obj) {
    if (!isObj(obj)) return false;
    if (hasOwn(obj, 'responseContext')) return true;
    for (var i = 0; i < YT_MARKERS.length; i++) {
      if (hasOwn(obj, YT_MARKERS[i])) return true;
    }
    // Shorts feed: { entries: [ { command: { reelWatchEndpoint } } ] }
    if (Array.isArray(obj.entries) && obj.entries.length > 0) {
      for (var j = 0; j < obj.entries.length && j < 5; j++) {
        var e = obj.entries[j];
        if (isObj(e) && isObj(e.command) && isObj(e.command.reelWatchEndpoint)) {
          return true;
        }
      }
    }
    return false;
  }

  // Cac renderer quang cao trong feed/search/watch cua YouTube web.
  var AD_RENDERERS = [
    'adSlotRenderer',
    'displayAdRenderer',
    'promotedSparklesWebRenderer',
    'promotedSparklesTextSearchRenderer',
    'promotedVideoRenderer',
    'compactPromotedVideoRenderer',
    'compactPromoRenderer',
    'statementBannerRenderer',
    'bannerPromoRenderer',
    'brandVideoShelfRenderer',
    'brandVideoSingletonRenderer',
    'videoMastheadAdV3Renderer'
  ];

  function isAdEntry(entry) {
    return isObj(entry) && isObj(entry.command) &&
      isObj(entry.command.reelWatchEndpoint) &&
      isObj(entry.command.reelWatchEndpoint.adClientParams) &&
      entry.command.reelWatchEndpoint.adClientParams.isAd;
  }

  function adRendererOf(obj) {
    if (!isObj(obj)) return null;
    for (var i = 0; i < AD_RENDERERS.length; i++) {
      if (hasOwn(obj, AD_RENDERERS[i])) return AD_RENDERERS[i];
    }
    return null;
  }

  // Feed/search/watch boc quang cao trong wrapper, vi du
  // {richItemRenderer:{content:{displayAdRenderer:{...}}}}.
  // Doi chieu sau toi da 3 cap, chi di theo key *Renderer hoac "content".
  function isWrappedAd(item, depth) {
    if (!isObj(item)) return false;
    if (adRendererOf(item)) return true;
    if (depth >= 3) return false;
    var keys = Object.keys(item);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k !== 'content' && !/Renderer$/.test(k)) continue;
      if (isWrappedAd(item[k], depth + 1)) return true;
    }
    return false;
  }

  // Pre-check re cho moi response InnerTube (player, next, browse, feed, shorts).
  // Quet toan chuoi de khong bo sot response lon co marker nam sau 8000 ky tu.
  function looksLikePlayerResponse(text) {
    if (typeof text !== 'string' || text.length < 20) return false;
    return text.indexOf('responseContext') !== -1 ||
      text.indexOf('streamingData') !== -1 ||
      text.indexOf('adPlacements') !== -1 ||
      text.indexOf('adSlots') !== -1 ||
      text.indexOf('playerAds') !== -1 ||
      text.indexOf('playerResponse') !== -1 ||
      text.indexOf('richItemRenderer') !== -1 ||
      text.indexOf('richGridRenderer') !== -1 ||
      text.indexOf('tileRenderer') !== -1 ||
      text.indexOf('sectionListRenderer') !== -1 ||
      text.indexOf('reelWatchEndpoint') !== -1 ||
      text.indexOf('adSlotRenderer') !== -1;
  }

  // --- loc ad trong object ---

  function stripAdFields(r) {
    var changed = false;
    if (hasOwn(r, 'adPlacements') && r.adPlacements && r.adPlacements.length) {
      r.adPlacements = [];
      changed = true;
    }
    if (hasOwn(r, 'adSlots') && r.adSlots && r.adSlots.length) {
      r.adSlots = [];
      changed = true;
    }
    if (hasOwn(r, 'playerAds') && r.playerAds) {
      r.playerAds = false;
      changed = true;
    }
    if (hasOwn(r, 'paidContentOverlay') && r.paidContentOverlay) {
      r.paidContentOverlay = null;
      changed = true;
    }
    return changed;
  }

  // Quet sau toan bo cay JSON: xoa ad fields o moi cap, loc ad renderer
  // (ke ca khi bi boc trong richItemRenderer.content...), loc Shorts ad.
  function cleanPlayerResponse(obj, depth) {
    var changed = false;
    if (!isObj(obj)) return changed;
    if (depth > 20) return changed;
    if (stripAdFields(obj)) changed = true;

    var keys = Object.keys(obj);
    for (var k = 0; k < keys.length; k++) {
      var val = obj[keys[k]];

      if (Array.isArray(val)) {
        for (var i = val.length - 1; i >= 0; i--) {
          if (isWrappedAd(val[i], 0) || isAdEntry(val[i])) {
            val.splice(i, 1);
            changed = true;
          } else if (cleanPlayerResponse(val[i], depth + 1)) {
            changed = true;
          }
        }
      } else if (isObj(val)) {
        if (cleanPlayerResponse(val, depth + 1)) changed = true;
      }
    }
    return changed;
  }

  function scrubRoot(r) {
    var changed = cleanPlayerResponse(r, 0);
    if (changed) log('scrubbed');
    return changed;
  }

  function maybeScrub(text) {
    if (!ENABLED) return text;
    try {
      var parsed = nativeParse(text);
      if (!looksLikeInnerTube(parsed)) return text;
      scrubRoot(parsed);
      return nativeStringify(parsed);
    } catch (e) {
      log('maybeScrub error', e);
      return text;
    }
  }

  function maybeScrubObj(obj) {
    if (!ENABLED) return obj;
    try {
      if (!looksLikeInnerTube(obj)) return obj;
      scrubRoot(obj);
    } catch (e) {
      log('maybeScrubObj error', e);
    }
    return obj;
  }

  syncStorage();

  // --- 1. JSON.parse / stringify ---

  JSON.parse = function (text, reviver) {
    try {
      if (ENABLED && typeof text === 'string' && looksLikePlayerResponse(text)) {
        var r = nativeParse.call(this, text, reviver);
        if (looksLikeInnerTube(r)) {
          scrubRoot(r);
          return r;
        }
        return r;
      }
    } catch (e) {
      log('JSON.parse hook error', e);
    }
    return nativeParse.call(this, text, reviver);
  };

  JSON.stringify = function (value, replacer, space) {
    try {
      if (ENABLED && isObj(value) && isObj(value.playbackContext) &&
          isObj(value.playbackContext.contentPlaybackContext)) {
        var cpc = value.playbackContext.contentPlaybackContext;
        if (!cpc.isInlinePlaybackNoAd) {
          var had = hasOwn(cpc, 'isInlinePlaybackNoAd');
          var old = cpc.isInlinePlaybackNoAd;
          cpc.isInlinePlaybackNoAd = true;
          try {
            return nativeStringify.call(this, value, replacer, space);
          } finally {
            if (had) cpc.isInlinePlaybackNoAd = old;
            else delete cpc.isInlinePlaybackNoAd;
          }
        }
      }
    } catch (e) {
      log('JSON.stringify hook error', e);
    }
    return nativeStringify.apply(this, arguments);
  };

  window.JSON.parse = JSON.parse;
  window.JSON.stringify = JSON.stringify;

  // --- 2. fetch: loc /youtubei/v1/* ---

  var YT_API_FRAGMENTS = [
    '/youtubei/v1/player', '/youtubei/v1/next', '/youtubei/v1/browse',
    '/youtubei/v1/search', '/youtubei/v1/guide', '/youtubei/v1/reel/',
    '/youtubei/v1/shorts/'
  ];

  function isYtApi(url) {
    if (typeof url !== 'string') return false;
    for (var i = 0; i < YT_API_FRAGMENTS.length; i++) {
      if (url.indexOf(YT_API_FRAGMENTS[i]) !== -1) return true;
    }
    return false;
  }

  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    if (ENABLED && isYtApi(url)) {
      return nativeFetch.apply(this, arguments).then(function (resp) {
        try {
          var clone = resp.clone();
          return clone.text().then(function (text) {
            if (!looksLikePlayerResponse(text)) return resp;
            var cleaned = maybeScrub(text);
            if (cleaned === text) return resp;
            var headers = new Headers(resp.headers);
            headers.delete('content-length');
            headers.delete('content-encoding');
            var out = new Response(cleaned, {
              status: resp.status,
              statusText: resp.statusText,
              headers: headers
            });
            try {
              Object.defineProperty(out, 'url', { value: resp.url });
              Object.defineProperty(out, 'redirected', { value: resp.redirected });
              Object.defineProperty(out, 'type', { value: resp.type });
            } catch (e) {}
            return out;
          });
        } catch (e) {
          log('fetch hook error', e);
          return resp;
        }
      });
    }
    return nativeFetch.apply(this, arguments);
  };

  // --- 3. XMLHttpRequest: loc qua getter prototype ---
  // Phai patch getter o prototype (khong phai listener) vi trang YouTube gan
  // listener readystatechange/load truoc khi goi send(), nen listener cua ta
  // se chay sau va khong kip: getter dam bao moi lan doc responseText/response
  // deu nhan du lieu da loc, du theo thu tu listener nao.

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__cqcUrl = typeof url === 'string' ? url : '';
    return nativeXhrOpen.apply(this, arguments);
  };

  try {
    var responseTextDesc = Object.getOwnPropertyDescriptor(
      XMLHttpRequest.prototype, 'responseText'
    );
    if (responseTextDesc && responseTextDesc.get) {
      Object.defineProperty(XMLHttpRequest.prototype, 'responseText', {
        configurable: true,
        enumerable: responseTextDesc.enumerable,
        get: function () {
          var val = responseTextDesc.get.call(this);
          try {
            var url = this.__cqcUrl || '';
            if (ENABLED && typeof val === 'string' && isYtApi(url) &&
                looksLikePlayerResponse(val)) {
              if (this.__cqcCleanedSrc === val && typeof this.__cqcCleaned === 'string') {
                return this.__cqcCleaned;
              }
              var cleaned = maybeScrub(val);
              this.__cqcCleanedSrc = val;
              this.__cqcCleaned = cleaned;
              return cleaned;
            }
          } catch (e) {
            log('responseText getter error', e);
          }
          return val;
        }
      });
    }
  } catch (e) {
    log('responseText patch failed', e);
  }

  try {
    var responseDesc = Object.getOwnPropertyDescriptor(
      XMLHttpRequest.prototype, 'response'
    );
    if (responseDesc && responseDesc.get) {
      Object.defineProperty(XMLHttpRequest.prototype, 'response', {
        configurable: true,
        enumerable: responseDesc.enumerable,
        get: function () {
          var val = responseDesc.get.call(this);
          try {
            var url = this.__cqcUrl || '';
            if (ENABLED && isYtApi(url)) {
              if (typeof val === 'string') {
                if (looksLikePlayerResponse(val)) {
                  if (this.__cqcCleanedSrc === val && typeof this.__cqcCleaned === 'string') {
                    return this.__cqcCleaned;
                  }
                  var cleaned = maybeScrub(val);
                  this.__cqcCleanedSrc = val;
                  this.__cqcCleaned = cleaned;
                  return cleaned;
                }
              } else if (isObj(val) && looksLikeInnerTube(val)) {
                scrubRoot(val);
              }
            }
          } catch (e) {
            log('response getter error', e);
          }
          return val;
        }
      });
    }
  } catch (e) {
    log('response patch failed', e);
  }

  // --- 4. ytInitialPlayerResponse / ytInitialData interception ---

  function interceptGlobal(key, cleaner) {
    try {
      var existing = window[key];
      Object.defineProperty(window, key, {
        configurable: true,
        enumerable: true,
        get: function () {
          return window['__cqc_' + key];
        },
        set: function (v) {
          try {
            window['__cqc_' + key] = ENABLED ? cleaner(v) : v;
          } catch (e) {
            log('intercept ' + key + ' error', e);
            window['__cqc_' + key] = v;
          }
        }
      });
      if (existing !== undefined) {
        window[key] = existing;
      }
    } catch (e) {
      log('defineProperty ' + key + ' failed', e);
      // Fallback: property khong cau hinh duoc -> loc tai cho neu la object.
      try {
        if (ENABLED && isObj(window[key])) cleaner(window[key]);
      } catch (e2) {}
    }
  }

  interceptGlobal('ytInitialPlayerResponse', function (v) {
    if (isObj(v)) return maybeScrubObj(v);
    return v;
  });

  interceptGlobal('ytInitialData', function (v) {
    if (isObj(v)) return maybeScrubObj(v);
    return v;
  });

  // --- 5. google_ad_status lock ---

  try {
    if (!('google_ad_status' in window)) {
      window.google_ad_status = 1;
    }
    Object.defineProperty(window, 'google_ad_status', {
      configurable: false,
      enumerable: true,
      get: function () {
        return 1;
      },
      set: function (v) {
        log('blocked google_ad_status overwrite', v);
      }
    });
  } catch (e) {
    try { window.google_ad_status = 1; } catch (e2) {}
  }

  // Ho tro idempotent khi script duoc inject lai trong cung trang
  // (guard __cqc_main_installed o dau IIFE).

  // Poll nhe cho config thay doi tu popup (enabled + debug).
  var pollTimer = setInterval(function () {
    syncStorage();
  }, 1500);

  // --- 6. DOM: overlay ads + auto-skip ad video ---

  // Khong hide '.ad-showing' vi do la class tren khung player (#movie_player),
  // hide no se lam mat player. Chi dung no nhu tin hieu phat hien quang cao.
  var AD_SELECTORS = [
    '.ytp-ad-module',
    '.ytp-ad-overlay-container',
    '.ytp-ad-image-overlay',
    '.ytp-ad-text-overlay',
    '.ytp-ad-player-overlay',
    '.ytp-ad-player-overlay-layout',
    '.ytp-ad-progress',
    '.ytp-ad-survey',
    '.ytp-ad-survey-questions',
    '.ytp-ad-skip-button',
    '#player-ads',
    'ytd-display-ad-renderer',
    'ytd-banner-promo-renderer',
    'ytd-video-masthead-ad-v3-renderer',
    'ytd-promoted-video-renderer',
    'ytd-companion-slot-renderer',
    'ad-slot-renderer'
  ];

  function isAdActive() {
    return !!document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting, .ad-showing, .ad-interrupting');
  }

  function purgeDomAds() {
    if (!ENABLED) return;
    try {
      for (var i = 0; i < AD_SELECTORS.length; i++) {
        var nodes = document.querySelectorAll(AD_SELECTORS[i]);
        for (var j = 0; j < nodes.length; j++) {
          var node = nodes[j];
          if (node.style) {
            if (node.classList && node.classList.contains('ytp-ad-skip-button')) {
              node.style.display = 'none';
            } else {
              node.style.display = 'none';
              node.style.pointerEvents = 'none';
            }
          }
        }
      }

      // Auto-skip ad video
      var video = document.querySelector('#movie_player video.html5-main-video, video');
      if (video && isAdActive()) {
        try { video.playbackRate = 16; } catch (e) {}
        try { video.muted = true; } catch (e) {}
        try { video.currentTime = video.duration || 0; } catch (e) {}
      }

      // Bam nut skip neu xuat hien (va goi player.skipAd neu co)
      var player = document.getElementById('movie_player');
      if (player && typeof player.skipAd === 'function') {
        try { player.skipAd(); } catch (e) {}
      }
      var skipBtn = document.querySelector('.ytp-ad-skip-button, .ytp-skip-ad-button, button.ytp-ad-skip-button-modern');
      if (skipBtn && skipBtn.click) {
        try { skipBtn.click(); } catch (e) {}
      }
    } catch (e) {
      log('purgeDomAds error', e);
    }
  }

  var schedulePurge = debounce(function () {
    purgeDomAds();
  }, 100);

  try {
    var observer = new MutationObserver(schedulePurge);
    observer.observe(document.documentElement || document, {
      childList: true,
      subtree: true
    });
    document.addEventListener('loadedmetadata', purgeDomAds, true);
    document.addEventListener('durationchange', purgeDomAds, true);
    document.addEventListener('play', purgeDomAds, true);
  } catch (e) {
    log('observer error', e);
  }

  purgeDomAds();
  setInterval(purgeDomAds, 1000);

  // --- log ---

  function log() {
    try {
      if (config('debug', false) !== true) return;
      var args = Array.prototype.slice.call(arguments);
      args.unshift('[CQC]');
      console.log.apply(console, args);
    } catch (e) {}
  }

  log('main-world installed');
})();
