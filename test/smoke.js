// Smoke test cho dist/userScript.js trong moi truong gia lap trang YouTube TV.
// Chay: node test/smoke.js

var fs = require('fs');
var path = require('path');

var script = fs.readFileSync(path.join(__dirname, '..', 'dist', 'userScript.js'), 'utf8');

function makeFakeDoc() {
  var adNode = {
    style: {},
    className: 'ytp-ad-image-overlay',
    classList: { contains: function () { return false; } },
    parentNode: null
  };
  var adModule = {
    style: {},
    className: 'ytp-ad-module',
    classList: { contains: function (c) { return c === 'ytp-ad-module'; } },
    parentNode: null
  };
  var adSlot = {
    style: {},
    className: 'ad-slot-renderer',
    classList: { contains: function (c) { return c === 'ad-slot-renderer'; } },
    parentNode: null
  };
  var adShowing = {
    style: {},
    className: 'ad-showing',
    classList: { contains: function (c) { return c === 'ad-showing'; } },
    parentNode: null
  };
  var video = { playbackRate: 1, muted: false, currentTime: 0, duration: 30 };
  var doc = {
    documentElement: {},
    addEventListener: function () {},
    querySelectorAll: function (sel) {
      if (sel === '.ytp-ad-module') return [adModule];
      if (sel === '.ytp-ad-image-overlay') return [adNode];
      if (sel === '.ad-slot-renderer') return [adSlot];
      return [];
    },
    querySelector: function (sel) {
      if (sel.indexOf('ad-showing') !== -1) return doc.__adShowing ? adShowing : null;
      if (sel.indexOf('video') !== -1) return video;
      return null;
    },
    __adShowing: true,
    __video: video,
    __adNode: adNode,
    __adModule: adModule,
    __adSlot: adSlot
  };
  return doc;
}

global.window = { _yttv: {} };
global.window.JSON = JSON;
global.document = makeFakeDoc();
global.localStorage = { getItem: function () { return null; }, setItem: function () {} };
global.MutationObserver = function (cb) { this.cb = cb; };
global.MutationObserver.prototype.observe = function () {};
global.MutationObserver.prototype.disconnect = function () {};

// Module _yttv co san truoc khi inject (test patch tuc thi).
global.window._yttv.early = {
  JSON: {
    parse: function () { return { adPlacements: [{ x: 1 }] }; },
    stringify: function () { return '{"raw":true}'; }
  }
};

eval(script);

var failures = [];

function assert(name, cond) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name);
  if (!cond) failures.push(name);
}

// --- Payload 1: player response (video co quang cao) ---
var playerPayload = {
  responseContext: { serviceTrackingParams: [] },
  playbackContext: { contentPlaybackContext: { isInlinePlaybackNoAd: false } },
  playerAds: true,
  adPlacements: [{ adPlacementRenderer: { renderer: {} } }, { adPlacementRenderer: {} }],
  adSlots: [{ adSlotRenderer: {} }],
  paidContentOverlay: { overlayRenderer: {} },
  streamingData: { adaptiveFormats: [] }
};

var raw = JSON.stringify(playerPayload);
var parsed = JSON.parse(raw);
assert('adPlacements empty', Array.isArray(parsed.adPlacements) && parsed.adPlacements.length === 0);
assert('adSlots empty', Array.isArray(parsed.adSlots) && parsed.adSlots.length === 0);
assert('playerAds false', parsed.playerAds === false);
assert('paidContentOverlay null', parsed.paidContentOverlay === null);

var roundtrip = JSON.stringify(parsed);
assert('isInlinePlaybackNoAd forced true', roundtrip.indexOf('"isInlinePlaybackNoAd":true') !== -1);

// --- Payload 2: home browse (masthead + shelf ad slot) ---
var homePayload = {
  responseContext: {},
  contents: {
    tvBrowseRenderer: {
      content: {
        tvSurfaceContentRenderer: {
          content: {
            sectionListRenderer: {
              contents: [
                { adSlotRenderer: { shelfRenderer: {} } },
                {
                  shelfRenderer: {
                    content: {
                      horizontalListRenderer: {
                        items: [
                          { tileRenderer: { contentId: 'vid1' } },
                          { adSlotRenderer: { item: {} } },
                          { tileRenderer: { contentId: 'vid2' } }
                        ]
                      }
                    }
                  }
                }
              ]
            },
            gridRenderer: {
              items: [
                { tileRenderer: { contentId: 'vid3' } },
                { adSlotRenderer: {} }
              ]
            }
          }
        }
      }
    }
  }
};

var homeParsed = JSON.parse(JSON.stringify(homePayload));
var sections = homeParsed.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents;
var items = sections[0].shelfRenderer.content.horizontalListRenderer.items;
var gridItems = homeParsed.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.gridRenderer.items;
assert('masthead ad slot removed', sections.length === 1 && !sections[0].adSlotRenderer);
assert('shelf ad slot removed', items.length === 2 && items[0].tileRenderer.contentId === 'vid1' && items[1].tileRenderer.contentId === 'vid2');
assert('grid ad slot removed', gridItems.length === 1 && gridItems[0].tileRenderer.contentId === 'vid3');

// --- Payload 5: layout moi (lockupViewModel / richItemRenderer) ---
var newLayoutPayload = {
  contents: {
    richGridRenderer: {
      contents: [
        { richItemRenderer: { content: { lockupViewModel: { contentId: 'vid9' } } } },
        { adSlotRenderer: { slotRenderer: {} } },
        { richItemRenderer: { content: { adSlotRenderer: {} } } }
      ]
    }
  }
};
var newParsed = JSON.parse(JSON.stringify(newLayoutPayload));
var rich = newParsed.contents.richGridRenderer.contents;
assert('new layout adSlotRenderer removed recursively',
  rich.length === 1 && rich[0].richItemRenderer.content.lockupViewModel.contentId === 'vid9');

// --- Payload 3: sectionListRenderer + continuationContents ---
var contPayload = {
  continuationContents: {
    sectionListContinuation: {
      contents: [
        { adSlotRenderer: {} },
        {
          shelfRenderer: {
            content: {
              horizontalListRenderer: {
                items: [{ tileRenderer: { contentId: 'a' } }, { adSlotRenderer: {} }]
              }
            }
          }
        }
      ]
    }
  },
  contents: {
    sectionListRenderer: {
      contents: [
        { adSlotRenderer: {} },
        {
          shelfRenderer: {
            content: { horizontalListRenderer: { items: [{ tileRenderer: { contentId: 'b' } }] } }
          }
        }
      ]
    }
  }
};
var contParsed = JSON.parse(JSON.stringify(contPayload));
assert('sectionListRenderer ads removed',
  contParsed.contents.sectionListRenderer.contents.length === 1 && !contParsed.contents.sectionListRenderer.contents[0].adSlotRenderer);
assert('sectionListContinuation ads removed',
  contParsed.continuationContents.sectionListContinuation.contents.length === 1 &&
  contParsed.continuationContents.sectionListContinuation.contents[0].shelfRenderer.content.horizontalListRenderer.items.length === 1);

// --- Payload 4: Shorts entries ---
var shortsPayload = {
  entries: [
    { command: { reelWatchEndpoint: { adClientParams: { isAd: true } } } },
    { command: { reelWatchEndpoint: { adClientParams: { isAd: false } } } },
    { command: { reelWatchEndpoint: {} } }
  ]
};
var shortsParsed = JSON.parse(JSON.stringify(shortsPayload));
assert('Shorts ad entry removed', shortsParsed.entries.length === 2 && shortsParsed.entries[0].command.reelWatchEndpoint.adClientParams.isAd === false);

// --- JSON thuong (khong co truong quang cao) khong bi thay doi ---
var other = { foo: 'bar', nested: { list: [1, 2, 3] } };
var otherParsed = JSON.parse(JSON.stringify(other));
assert('normal JSON untouched',
  otherParsed.foo === 'bar' && otherParsed.nested.list.length === 3);

// --- _yttv JSON duoc patch ---
global.window._yttv.early = { JSON: { parse: function () { return { adPlacements: [{ x: 1 }] }; }, stringify: function () { return 'x'; } } };

// Mo phong YouTube tao module _yttv MUON (sau khi script da inject).
setTimeout(function () {
  global.window._yttv.late = {
    JSON: {
      parse: function () { return { adPlacements: [{ x: 1 }], adSlots: [{}] }; },
      stringify: function () { return '{"raw":true}'; }
    }
  };
}, 300);

// --- stringify chen key khong doi cac key khac ---
var pcOnly = { playbackContext: { contentPlaybackContext: { isInlinePlaybackNoAd: false, html5Preference: 2 } } };
var pcOut = JSON.parse(JSON.stringify(pcOnly));
assert('stringify keeps sibling fields', pcOut.playbackContext.contentPlaybackContext.html5Preference === 2);
// --- DOM purge (goi observer callback khong co; kiem tra bang timer that) ---
setTimeout(function () {
  var docEl = global.document;
  assert('DOM hides ad overlay', docEl.__adNode.style.display === 'none');
  assert('DOM hides ad module', docEl.__adModule.style.display === 'none');
  assert('DOM hides ad slot', docEl.__adSlot.style.display === 'none');
  assert('DOM speeds/skips ad video', docEl.__video.playbackRate === 16 && docEl.__video.currentTime === 30);
  assert('DOM mutes ad video', docEl.__video.muted === true);
  // Ket thuc ad: video phai duoc khoi phuc toc do + tieng.
  docEl.__adShowing = false;
}, 600);

setTimeout(function () {
  var docEl = global.document;
  assert('playbackRate restored after ad ends', docEl.__video.playbackRate === 1);
  assert('muted restored after ad ends', docEl.__video.muted === false);
  // Inject lai lan 2: guard idempotent phai chan, hook khong bi boc 2 lan.
  var before = JSON.parse;
  eval(script);
  assert('re-inject is idempotent (hooks unchanged)', JSON.parse === before);
  var p = JSON.parse('{"adPlacements":[{"x":1}]}');
  assert('re-inject keeps scrub working', Array.isArray(p.adPlacements) && p.adPlacements.length === 0);
}, 2800);

setTimeout(function () {
  var late = global.window._yttv.late;
  var p = late && late.JSON.parse('{"adPlacements":[{"x":1}],"adSlots":[{}]}');
  assert('_yttv late module patched',
    !!(p && Array.isArray(p.adPlacements) && p.adPlacements.length === 0 &&
        Array.isArray(p.adSlots) && p.adSlots.length === 0));
}, 1150);

setTimeout(function () {
  if (failures.length > 0) {
    console.log('FAILED: ' + failures.length + ' assertion(s)');
    process.exit(1);
  }
  console.log('ALL PASS');
  process.exit(0);
}, 4800);
