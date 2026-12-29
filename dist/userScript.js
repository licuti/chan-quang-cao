(function () {
  'use strict';

  if (window.__cqc_tv_installed) return;
  window.__cqc_tv_installed = true;

  // Chan quang cao YouTube TV tren TV Samsung (TizenBrew module, packageType "mods").
  // TizenBrew mo https://youtube.com/tv roi inject file nay qua CDP.
  // Cach lam giong TizenTube: patch JSON.parse/JSON.stringify de xoa cac truong
  // quang cao trong response InnerTube truoc khi app YouTube TV dung.

  var nativeParse = JSON.parse;
  var nativeStringify = JSON.stringify;
  var nativeFetch = typeof window.fetch === 'function' ? window.fetch : null;
  var XHR = typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest : null;

  var debug = false;
  try {
    debug = localStorage.getItem('cqc-debug') === '1';
  } catch (e) {}

  function log() {
    if (!debug) return;
    try {
      var args = Array.prototype.slice.call(arguments);
      args.unshift('[CQC]');
      console.log.apply(console, args);
    } catch (e) {}
  }

  function isObj(v) {
    return v !== null && typeof v === 'object';
  }

  // --- 1. Loc quang cao trong response InnerTube ---

  // Quet de quy theo ten key de khong phu thuoc layout TV app thay doi.
  var AD_KEY = { adSlotRenderer: true, adPlacementRenderer: true };
  var MAX_AD_DEPTH = 20;
  var hasOwn = Object.prototype.hasOwnProperty;

  function isAdObject(v) {
    if (!isObj(v) || Array.isArray(v)) return false;
    for (var k in v) {
      if (hasOwn.call(v, k) && AD_KEY[k]) return true;
    }
    return false;
  }

  // Layout moi boc quang cao trong wrapper, vi du
  // { richItemRenderer: { content: { adSlotRenderer: {...} } } }
  // hoac { shelfRenderer: { content: { horizontalListRenderer: { items: [...] } } } }.
  // Khi nam trong mang, phai splice ca phan tu thay vi chi xoa key con.
  function isWrappedAd(item, depth) {
    if (!isObj(item) || Array.isArray(item)) return false;
    if (isAdObject(item)) return true;
    if (depth >= 3) return false;
    for (var k in item) {
      if (!hasOwn.call(item, k)) continue;
      if (k !== 'content' && !/Renderer$/.test(k)) continue;
      if (isWrappedAd(item[k], depth + 1)) return true;
    }
    return false;
  }

  function stripAdSlotsDeep(root) {
    var removed = 0;

    function walk(node, depth) {
      if (depth > MAX_AD_DEPTH || !isObj(node)) return;
      if (Array.isArray(node)) {
        for (var i = node.length - 1; i >= 0; i--) {
          if (isWrappedAd(node[i], 0)) {
            node.splice(i, 1);
            removed++;
            continue;
          }
          walk(node[i], depth + 1);
        }
      } else {
        if (stripAdFields(node)) removed++;
        for (var key in node) {
          if (!hasOwn.call(node, key)) continue;
          if (AD_KEY[key]) {
            delete node[key];
            removed++;
            continue;
          }
          walk(node[key], depth + 1);
        }
      }
    }

    walk(root, 0);
    return removed;
  }

  function stripShortsAds(r) {
    if (!isObj(r) || !Array.isArray(r.entries)) return 0;
    var before = r.entries.length;
    for (var i = r.entries.length - 1; i >= 0; i--) {
      var elm = r.entries[i];
      if (elm && elm.command && elm.command.reelWatchEndpoint &&
          elm.command.reelWatchEndpoint.adClientParams &&
          elm.command.reelWatchEndpoint.adClientParams.isAd) {
        r.entries.splice(i, 1);
      }
    }
    return before - r.entries.length;
  }

  function stripAdFields(r) {
    var changed = false;
    if (r.adPlacements && !(Array.isArray(r.adPlacements) && r.adPlacements.length === 0)) {
      r.adPlacements = [];
      changed = true;
    }
    if (r.playerAds) { r.playerAds = false; changed = true; }
    if (r.adSlots && !(Array.isArray(r.adSlots) && r.adSlots.length === 0)) {
      r.adSlots = [];
      changed = true;
    }
    if (r.paidContentOverlay) { r.paidContentOverlay = null; changed = true; }
    return changed;
  }

  var YT_MARKERS = [
    'adPlacements', 'adSlots', 'playerAds', 'streamingData', 'contents',
    'responseContext', 'videoDetails', 'playerResponse', 'continuationContents',
    'adSlotRenderer', 'adPlacementRenderer', 'richItemRenderer', 'richGridRenderer',
    'tileRenderer', 'sectionListRenderer', 'reelWatchEndpoint', 'paidContentOverlay'
  ];

  function looksLikeInnerTube(obj) {
    if (!isObj(obj)) return false;
    if (Array.isArray(obj)) {
      for (var a = 0; a < obj.length && a < 5; a++) {
        var item = obj[a];
        if (isObj(item) && (hasOwn.call(item, 'playerResponse') ||
            hasOwn.call(item, 'adPlacements') || hasOwn.call(item, 'adSlots') ||
            hasOwn.call(item, 'playerAds') || hasOwn.call(item, 'streamingData') ||
            hasOwn.call(item, 'videoDetails'))) return true;
      }
      return false;
    }
    for (var i = 0; i < YT_MARKERS.length; i++) {
      if (hasOwn.call(obj, YT_MARKERS[i])) return true;
    }
    if (Array.isArray(obj.entries) && obj.entries.length > 0) {
      for (var j = 0; j < obj.entries.length && j < 5; j++) {
        var e = obj.entries[j];
        if (isObj(e) && isObj(e.command) && isObj(e.command.reelWatchEndpoint)) return true;
      }
    }
    return false;
  }

  // Quet toan chuoi (khong cat 8000 ky tu dau) de khong bo sot response lon.
  function looksLikePlayerResponse(text) {
    if (typeof text !== 'string' || text.length < 20) return false;
    for (var i = 0; i < YT_MARKERS.length; i++) {
      if (text.indexOf(YT_MARKERS[i]) !== -1) return true;
    }
    return false;
  }

  function scrubParsed(r) {
    var n1 = stripAdSlotsDeep(r);
    var n2 = stripShortsAds(r);
    if (Array.isArray(r)) {
      for (var i = 0; i < r.length; i++) {
        if (isObj(r[i])) n2 += stripShortsAds(r[i]);
      }
    }
    if (n1 || n2) {
      log('ads stripped', { slots: n1, shorts: n2 });
    }
    return n1 || n2;
  }

  function maybeScrubText(text) {
    if (typeof text !== 'string' || !looksLikePlayerResponse(text)) return text;
    try {
      var r = nativeParse(text);
      if (!isObj(r) || !looksLikeInnerTube(r)) return text;
      if (!scrubParsed(r)) return text;
      return nativeStringify(r);
    } catch (e) {
      log('maybeScrubText error', e);
      return text;
    }
  }

  JSON.parse = function () {
    var r = nativeParse.apply(this, arguments);
    try {
      if (!isObj(r)) return r;
      if (typeof arguments[0] === 'string' && !looksLikePlayerResponse(arguments[0])) return r;
      if (!looksLikeInnerTube(r)) return r;
      scrubParsed(r);
    } catch (e) {
      log('parse hook error', e);
    }
    return r;
  };

  // --- 2. Sua loi phat lai khi quang cao bi xoa ---
  // App YouTube TV tu chuyen sang che do inline playback khong quang cao.
  // Clone qua native parse/stringify de dat dung key trong contentPlaybackContext,
  // khong doi cac field khac (vi du html5Preference).

  JSON.stringify = function (value, replacer, space) {
    try {
      if (isObj(value) && isObj(value.playbackContext) &&
          isObj(value.playbackContext.contentPlaybackContext)) {
        var cpc = value.playbackContext.contentPlaybackContext;
        if (cpc.isInlinePlaybackNoAd !== true) {
          var had = hasOwn.call(cpc, 'isInlinePlaybackNoAd');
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
      log('stringify hook error', e);
    }
    return nativeStringify.apply(this, arguments);
  };

  window.JSON.parse = JSON.parse;
  window.JSON.stringify = JSON.stringify;

  // YouTube TV giu mot ban JSON rieng trong window._yttv, va co the tao muon
  // hoac ghi de parse sau khi script chay. Poll trong 60 giay dau de dam bao.
  function patchYttv() {
    try {
      if (!window._yttv) return;
      var patched = 0;
      for (var key in window._yttv) {
        if (!hasOwn.call(window._yttv, key)) continue;
        var mod = window._yttv[key];
        if (mod && mod.JSON &&
            (mod.JSON.parse !== JSON.parse || mod.JSON.stringify !== JSON.stringify)) {
          mod.JSON.parse = JSON.parse;
          mod.JSON.stringify = JSON.stringify;
          patched++;
        }
      }
      if (patched) log('_yttv patched', patched);
    } catch (e) {
      log('_yttv patch error', e);
    }
  }
  patchYttv();
  var yttvRuns = 0;
  var yttvTimer = setInterval(function () {
    patchYttv();
    if (++yttvRuns >= 60) clearInterval(yttvTimer);
  }, 1000);

  // --- 3. Chan quang cao tu tang DOM (overlay banner / thumbnail ads) ---

  // '.ad-showing' la class tren khung player (#movie_player), khong hide no
  // (hide se lam mat player). Chi dung de phat hien dang phat quang cao.
  var AD_SELECTORS = [
    '.ytp-ad-module',
    '.ytp-ad-overlay-container',
    '.ytp-ad-image-overlay',
    '.ytp-ad-text-overlay',
    '.ytp-ad-player-overlay',
    '.ytp-ad-player-overlay-layout',
    '.ad-slot-renderer',
    '[class*="ad-slot-renderer"]'
  ];

  function isAdActive() {
    return !!document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting, .ad-showing, .ad-interrupting');
  }

  // Luu trang thai video truoc khi tua ad de khoi phuc khi ad ket thuc.
  var adVideoState = null;

  function restoreAdVideo(video) {
    var st = adVideoState;
    if (!st) return;
    adVideoState = null;
    try {
      if (video && video === st.el) {
        if (typeof st.rate === 'number') video.playbackRate = st.rate;
        if (typeof st.muted === 'boolean') video.muted = st.muted;
      }
    } catch (e) {}
  }

  function purgeDomAds() {
    var hidden = 0;
    for (var i = 0; i < AD_SELECTORS.length; i++) {
      var nodes = document.querySelectorAll(AD_SELECTORS[i]);
      for (var j = 0; j < nodes.length; j++) {
        var node = nodes[j];
        if (node.style && node.style.display !== 'none') {
          node.style.display = 'none';
          node.style.pointerEvents = 'none';
          hidden++;
        }
      }
    }

    // Neu dang o man hinh quang cao thi tua nhanh ket thuc ad video.
    var adOn = false;
    var video = document.querySelector('#movie_player video.html5-main-video, video');
    if (video && isAdActive()) {
      adOn = true;
      if (!adVideoState || adVideoState.el !== video) {
        adVideoState = {
          el: video,
          rate: video.playbackRate,
          muted: video.muted
        };
      }
      try { video.playbackRate = 16; } catch (e) {}
      try { video.muted = true; } catch (e) {}
      try { video.currentTime = video.duration || 0; } catch (e) {}
    } else if (adVideoState) {
      restoreAdVideo(video);
    }
    return hidden > 0 || adOn;
  }

  var purgeTimer = null;
  var lastActivity = 0;
  function schedulePurge() {
    lastActivity = Date.now();
    if (purgeTimer) return;
    purgeTimer = setTimeout(function () {
      purgeTimer = null;
      try {
        if (purgeDomAds()) lastActivity = Date.now();
      } catch (e) { log('dom purge error', e); }
    }, 250);
  }

  // Loc mutation: chi quan tam class cua #movie_player va node lien quan quang cao,
  // tranh quet lai toan bo DOM moi lan class doi tren TV CPU yeu.
  function isAdRelevantMutation(m) {
    try {
      if (m.type === 'attributes') {
        var t = m.target;
        if (!t || !t.getAttribute) return false;
        if (t.id === 'movie_player') return true;
        var cls = (t.className || '').toString();
        return cls.indexOf('ad') !== -1 || cls.indexOf('Ad') !== -1;
      }
      var added = m.addedNodes;
      if (!added || !added.length) return false;
      for (var i = 0; i < added.length; i++) {
        var n = added[i];
        if (!n || n.nodeType !== 1) continue;
        var tag = (n.tagName || '').toUpperCase();
        var c = (n.className || '').toString();
        if (tag.indexOf('AD') !== -1 || c.indexOf('ad') !== -1 || c.indexOf('Ad') !== -1) return true;
      }
      return false;
    } catch (e) {
      return true;
    }
  }

  try {
    var observer = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        if (isAdRelevantMutation(mutations[i])) {
          schedulePurge();
          return;
        }
      }
    });
    observer.observe(document.documentElement || document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class']
    });
    document.addEventListener('loadedmetadata', schedulePurge, true);
    document.addEventListener('durationchange', schedulePurge, true);
    document.addEventListener('play', schedulePurge, true);
  } catch (e) {
    log('observer setup error', e);
  }

  // Fallback dinh ky: khi dang co ad thi quet moi giay; observer van luon bat.
  function tick() {
    if (purgeTimer) return;
    if (isAdActive() || Date.now() - lastActivity < 5000) {
      schedulePurge();
    }
  }

  schedulePurge();
  setInterval(tick, 1000);

  // --- 4. Hook fetch / XHR de loc response InnerTube (phong khi app doc truc tiep) ---

  var YT_API_FRAGMENTS = [
    '/youtubei/v1/', '/youtube.com/tv', '/api/stats/ads', '/get_midroll_info'
  ];

  function isYtApi(url) {
    if (typeof url !== 'string') return false;
    for (var i = 0; i < YT_API_FRAGMENTS.length; i++) {
      if (url.indexOf(YT_API_FRAGMENTS[i]) !== -1) return true;
    }
    return false;
  }

  if (nativeFetch) {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      if (isYtApi(url)) {
        return nativeFetch.apply(this, arguments).then(function (resp) {
          try {
            var clone = resp.clone();
            return clone.text().then(function (text) {
              var cleaned = maybeScrubText(text);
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
  }

  if (typeof Response !== 'undefined' && Response.prototype && Response.prototype.json) {
    var nativeResponseJson = Response.prototype.json;
    Response.prototype.json = function () {
      var self = this;
      return nativeResponseJson.apply(this, arguments).then(function (parsed) {
        try {
          if (isYtApi(self.url) && isObj(parsed) && looksLikeInnerTube(parsed)) {
            scrubParsed(parsed);
          }
        } catch (e) {
          log('response.json hook error', e);
        }
        return parsed;
      });
    };
  }

  if (XHR && XHR.prototype) {
    var nativeXhrOpen = XHR.prototype.open;
    XHR.prototype.open = function (method, url) {
      this.__cqcUrl = typeof url === 'string' ? url : '';
      return nativeXhrOpen.apply(this, arguments);
    };

    function patchXhrGetter(prop) {
      try {
        var desc = Object.getOwnPropertyDescriptor(XHR.prototype, prop);
        if (!desc || !desc.get) return;
        Object.defineProperty(XHR.prototype, prop, {
          configurable: true,
          enumerable: desc.enumerable,
          get: function () {
            var val = desc.get.call(this);
            try {
              var url = this.__cqcUrl || '';
              if (isYtApi(url)) {
                if (typeof val === 'string') {
                  if (this.__cqcCleanedSrc === val && typeof this.__cqcCleaned === 'string') {
                    return this.__cqcCleaned;
                  }
                  var cleaned = maybeScrubText(val);
                  this.__cqcCleanedSrc = val;
                  this.__cqcCleaned = cleaned;
                  return cleaned;
                } else if (isObj(val)) {
                  if (looksLikeInnerTube(val)) scrubParsed(val);
                }
              }
            } catch (e) {
              log('xhr ' + prop + ' getter error', e);
            }
            return val;
          }
        });
      } catch (e) {
        log('xhr ' + prop + ' patch failed', e);
      }
    }
    patchXhrGetter('responseText');
    patchXhrGetter('response');
  }

  log('ad blocker installed');
})();
