// Test hook fetch/XHR cua dist/userScript.js (ban TV) trong VM voi mock.
// Chay: node test/tv-hooks.js

var fs = require('fs');
var path = require('path');
var vm = require('vm');

var script = fs.readFileSync(path.join(__dirname, '..', 'dist', 'userScript.js'), 'utf8');

var failures = [];
function check(name, cond) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name);
  if (!cond) failures.push(name);
}

var RAW_PLAYER = JSON.stringify({
  responseContext: {},
  playbackContext: { contentPlaybackContext: { isInlinePlaybackNoAd: false } },
  adPlacements: [{ adPlacementRenderer: {} }],
  adSlots: [{ adSlotRenderer: {} }],
  playerAds: true,
  paidContentOverlay: { overlay: true },
  streamingData: { adaptiveFormats: [] }
});

function makeFakeDoc() {
  return {
    documentElement: {},
    addEventListener: function () {},
    querySelectorAll: function () { return []; },
    querySelector: function () { return null; }
  };
}

function FakeXHR() {
  this._text = '';
  this._json = null;
}
FakeXHR.prototype.open = function (method, url) { this._url = url; };
FakeXHR.prototype.send = function () {};
Object.defineProperty(FakeXHR.prototype, 'responseText', {
  configurable: true,
  enumerable: true,
  get: function () { return this._text; }
});
Object.defineProperty(FakeXHR.prototype, 'response', {
  configurable: true,
  enumerable: true,
  get: function () { return this._json; }
});

var fetchUrl = 'https://www.youtube.com/youtubei/v1/player';
function fakeFetch(input) {
  var url = typeof input === 'string' ? input : (input && input.url) || '';
  var body = url.indexOf('/youtubei/v1/player') !== -1 ? RAW_PLAYER : '{"plain":true}';
  return Promise.resolve({
    clone: function () {
      return { text: function () { return Promise.resolve(body); } };
    },
    text: function () { return Promise.resolve(body); },
    headers: new Headers({ 'content-type': 'application/json' }),
    status: 200,
    statusText: 'OK',
    url: url,
    redirected: false,
    type: 'basic'
  });
}

var ctx = {
  window: {},
  document: makeFakeDoc(),
  localStorage: { getItem: function () { return null; }, setItem: function () {} },
  MutationObserver: function () { this.observe = function () {}; this.disconnect = function () {}; },
  XMLHttpRequest: FakeXHR,
  Headers: Headers,
  Response: Response,
  setTimeout: setTimeout,
  setInterval: setInterval,
  clearTimeout: clearTimeout,
  clearInterval: clearInterval,
  console: console
};
ctx.JSON = JSON;
ctx.window.JSON = ctx.JSON;
ctx.window._yttv = {};
ctx.window.fetch = fakeFetch;
vm.createContext(ctx);
vm.runInContext(script, ctx);

check('script installed flag set', ctx.window.__cqc_tv_installed === true);

// --- fetch hook ---
var pFetch = ctx.window.fetch('https://www.youtube.com/youtubei/v1/player', { method: 'POST' })
  .then(function (resp) {
    check('fetch hook preserves response.url', resp.url === fetchUrl, resp.url);
    check('fetch hook preserves response.type', resp.type === 'basic', resp.type);
    return resp.text();
  })
  .then(function (text) {
    var j = JSON.parse(text);
    check('fetch hook scrubs adPlacements', Array.isArray(j.adPlacements) && j.adPlacements.length === 0);
    check('fetch hook scrubs playerAds', j.playerAds === false);
    check('fetch hook scrubs paidContentOverlay', j.paidContentOverlay === null);
    check('fetch hook keeps streamingData', !!(j.streamingData && Array.isArray(j.streamingData.adaptiveFormats)));
  });

// Response khong phai InnerTube phai giu nguyen
var pPlain = ctx.window.fetch('https://www.youtube.com/youtubei/v1/browse', { method: 'POST' })
  .then(function (resp) { return resp.text(); })
  .then(function (text) {
    check('fetch hook leaves non-InnerTube body untouched', text === '{"plain":true}', text);
  });

// --- playerResponse long nhau (get_watch) + mang ---
var RAW_NESTED = JSON.stringify({
  playerResponse: {
    adPlacements: [{ adPlacementRenderer: {} }],
    adSlots: [{ adSlotRenderer: {} }],
    playerAds: true,
    paidContentOverlay: { overlay: true },
    videoDetails: { videoId: 'abc' }
  }
});
var RAW_ARRAY = JSON.stringify([
  { playerResponse: { adPlacements: [{}], adSlots: [{}], playerAds: true, videoDetails: { videoId: 'a' } } }
]);
var nested = JSON.parse(RAW_NESTED);
check('nested playerResponse adPlacements stripped',
  Array.isArray(nested.playerResponse.adPlacements) && nested.playerResponse.adPlacements.length === 0);
check('nested playerResponse adSlots stripped',
  Array.isArray(nested.playerResponse.adSlots) && nested.playerResponse.adSlots.length === 0);
check('nested playerResponse playerAds false', nested.playerResponse.playerAds === false);
check('nested playerResponse keeps videoDetails', nested.playerResponse.videoDetails.videoId === 'abc');
var arrPayload = JSON.parse(RAW_ARRAY);
check('array playerResponse adPlacements stripped',
  Array.isArray(arrPayload[0].playerResponse.adPlacements) && arrPayload[0].playerResponse.adPlacements.length === 0);
check('array playerResponse keeps videoDetails', arrPayload[0].playerResponse.videoDetails.videoId === 'a');

// Response.prototype.json() (fetch().json()) phai duoc scrub.
// Dung Response that de kiem tra hook tren prototype.
var realResp = new Response(RAW_PLAYER, { headers: { 'content-type': 'application/json' } });
try {
  Object.defineProperty(realResp, 'url', { value: 'https://www.youtube.com/youtubei/v1/get_watch' });
} catch (e) {}
var pJson = realResp.json().then(function (j) {
  check('Response.json() scrubs top-level ads',
    Array.isArray(j.adPlacements) && j.adPlacements.length === 0 && j.playerAds === false);
});

// --- XHR hook ---
var xhr = new ctx.XMLHttpRequest();
xhr.open('POST', 'https://www.youtube.com/youtubei/v1/next');
xhr._text = RAW_PLAYER;
var xText = xhr.responseText;
var xj = JSON.parse(xText);
check('XHR responseText scrubs adPlacements', Array.isArray(xj.adPlacements) && xj.adPlacements.length === 0);
check('XHR responseText scrubs playerAds', xj.playerAds === false);
check('XHR responseText cached (stable across reads)', xhr.responseText === xText);

var xhr2 = new ctx.XMLHttpRequest();
xhr2.open('POST', 'https://www.youtube.com/youtubei/v1/browse');
xhr2._json = JSON.parse(RAW_PLAYER);
var xj2 = xhr2.response;
check('XHR response (json) scrubs adPlacements', Array.isArray(xj2.adPlacements) && xj2.adPlacements.length === 0);
check('XHR response (json) scrubs playerAds', xj2.playerAds === false);

// XHR URL khong phai YouTube API phai giu nguyen
var xhr3 = new ctx.XMLHttpRequest();
xhr3.open('GET', 'https://example.com/data');
xhr3._text = RAW_PLAYER;
check('XHR non-YouTube URL untouched', xhr3.responseText === RAW_PLAYER);

Promise.all([pFetch, pPlain, pJson]).then(function () {
  if (failures.length > 0) {
    console.log('FAILED: ' + failures.length + ' assertion(s)');
    process.exit(1);
  }
  console.log('ALL PASS (tv-hooks)');
  process.exit(0);
}).catch(function (e) {
  console.error('tv-hooks error:', e);
  process.exit(1);
});
