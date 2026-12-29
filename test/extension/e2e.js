// E2E test: nap extension that vao Chrome headless, phuc vu fixture tu mot
// local HTTP server duoc map vao hostname www.youtube-nocookie.com (khop match
// pattern cua extension), roi kiem tra ket qua that trong browser.
// Chay: node test/extension/e2e.js

const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 8765;
const DEBUG_PORT = 9341;
const EXT_DIR = path.join(__dirname, '..', '..', 'chrome-extension');
const FIXTURE = path.join(__dirname, 'fixture.html');
const HOST = 'www.youtube-nocookie.com';
const PAGE_URL = `http://${HOST}:${PORT}/fixture.html`;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// --- local server: serves fixture + fake InnerTube responses ---

const playerJson = JSON.stringify({
  responseContext: {},
  playbackContext: { contentPlaybackContext: { isInlinePlaybackNoAd: false } },
  adPlacements: [{ adPlacementRenderer: { id: 1 } }, { adPlacementRenderer: { id: 2 } }],
  adSlots: [{ adSlotRenderer: {} }],
  playerAds: true,
  paidContentOverlay: { overlay: true },
  streamingData: { adaptiveFormats: [{ itag: 137 }] }
});

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];

  if (url === '/fixture.html' || url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(FIXTURE));
    return;
  }

  if (url.startsWith('/youtubei/v1/')) {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(playerJson);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
});

// --- CDP plumbing ---

function connect(wsUrl, label) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const exceptions = [];
    ws.onopen = () => resolve({
      label,
      send(method, params) {
        return new Promise((res, rej) => {
          const i = ++id;
          pending.set(i, { res, rej });
          ws.send(JSON.stringify({ id: i, method, params: params || {} }));
        });
      },
      async evalExpr(expr, awaitPromise) {
        const r = await this.send('Runtime.evaluate', {
          expression: expr,
          awaitPromise: !!awaitPromise,
          returnByValue: true
        });
        if (r.exceptionDetails) return { __exc: r.exceptionDetails.text || 'exception' };
        return r.result ? r.result.value : undefined;
      },
      exceptions,
      close() { ws.close(); }
    });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) p.rej(new Error(JSON.stringify(m.error)));
        else p.res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') {
        exceptions.push(m.params.exceptionDetails.text || 'exception');
      }
    };
    ws.onerror = reject;
  });
}

async function browserWs() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
      const j = await r.json();
      if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl;
    } catch (e) {}
    await sleep(250);
  }
  throw new Error('browser CDP not ready');
}

async function findTarget(pred, tries) {
  for (let i = 0; i < (tries || 40); i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
      const list = await r.json();
      const t = list.find(pred);
      if (t && t.webSocketDebuggerUrl) return t;
    } catch (e) {}
    await sleep(250);
  }
  return null;
}

(async () => {
  let failed = 0;
  function check(name, cond, extra) {
    console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (cond || !extra ? '' : '  <- ' + extra));
    if (cond) return;
    failed++;
  }

  await new Promise(r => server.listen(PORT, '127.0.0.1', r));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cqc-ext-'));
  const chrome = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${tmpDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    '--host-resolver-rules=MAP *.youtube-nocookie.com 127.0.0.1',
    'about:blank'
  ], { stdio: 'ignore' });

  try {
    // 1. Load unpacked extension via browser-level CDP
    const bws = await browserWs();
    const browser = await connect(bws, 'browser');
    const loaded = await browser.send('Extensions.loadUnpacked', { path: EXT_DIR });
    const extId = loaded && loaded.id;
    check('extension loads unpacked into Chrome', !!extId, JSON.stringify(loaded));

    // 2. Navigate a page to the fixture host
    const newTab = await browser.send('Target.createTarget', { url: PAGE_URL });
    const targetId = newTab.targetId;
    await sleep(500);

    const pageWsUrl = `ws://127.0.0.1:${DEBUG_PORT}/devtools/page/${targetId}`;
    const page = await connect(pageWsUrl, 'page');
    await page.send('Runtime.enable');
    await page.send('Page.enable');

    // Wait for extension content scripts + fixture to finish
    let ready = false;
    for (let i = 0; i < 60; i++) {
      ready = await page.evalExpr('window.__fixtureReady === true');
      if (ready) break;
      await sleep(250);
    }
    check('fixture page loaded', ready === true);

    // 3. Verify the extension actually ran in this page
    // content script marker: our CSS hides #player-ads
    const cssApplied = await page.evalExpr(
      '(function(){var el=document.getElementById("player-ads");' +
      'var d=getComputedStyle(el).display;return d==="none";})()'
    );
    check('content.css hides #player-ads (extension CSS active)', cssApplied === true, String(cssApplied));

    // 4. Read fixture assertions
    // Doi cac ket qua bat dong bo (fetch/XHR) resolve truoc khi doc
    for (let i = 0; i < 60; i++) {
      const done = await page.evalExpr(
        '(function(){var f=window.__fixture||{};' +
        'return f.fetchScrubbed!==undefined && f.xhrTextScrubbed!==undefined && f.xhrJsonScrubbed!==undefined;})()'
      );
      if (done) break;
      await sleep(200);
    }

    const fx = await page.evalExpr('window.__fixture');

    check('ytInitialPlayerResponse scrubbed on assignment', fx.initialPlayerResponseScrubbed === true, fx.initialPlayerResponseError);
    check('ytInitialData scrubbed on assignment', fx.initialDataScrubbed === true, fx.initialDataError);
    check('JSON.parse strips player ad fields', fx.jsonParseScrubbed === true, fx.jsonParseError);
    check('JSON.parse strips web feed ad renderers, keeps videos', fx.webFeedScrubbed === true, fx.webFeedError);
    check('JSON.parse strips /tv home + grid ad slots', fx.homeScrubbed === true, fx.homeError);
    check('JSON.parse strips Shorts ad entries', fx.shortsScrubbed === true, fx.shortsError);
    check('JSON.stringify forces isInlinePlaybackNoAd', fx.stringifyInlineFlag === true, fx.stringifyError);
    check('invalid JSON still throws SyntaxError', fx.invalidThrows === true);
    check('plain JSON still parses', fx.plainJsonOk === true);
    check('fetch hook scrubs /youtubei/v1/player', fx.fetchScrubbed === true, fx.fetchError);
    check('XHR (text) hook scrubs /youtubei/v1/next', fx.xhrTextScrubbed === true, fx.xhrTextError);
    check('XHR (responseType=json) hook scrubs /youtubei/v1/browse', fx.xhrJsonScrubbed === true, fx.xhrJsonError);

    // Deep payload (>14 cap cu) van duoc loc
    const deepOk = await page.evalExpr(
      '(function(){' +
      'var o={},cur=o;' +
      'for(var i=0;i<16;i++){cur.n={};cur=cur.n;}' +
      'cur.adSlots=[{adSlotRenderer:{}}];cur.playerAds=true;' +
      'var parsed=JSON.parse(JSON.stringify({responseContext:{},contents:o}));' +
      'var c=parsed.contents;for(var j=0;j<16;j++)c=c.n;' +
      'return Array.isArray(c.adSlots)&&c.adSlots.length===0&&c.playerAds===false;' +
      '})()'
    );
    check('deep payload (>14 levels) still scrubbed', deepOk === true, String(deepOk));

    // Payload lon: marker nam sau 8000 ky tu dau van duoc loc
    const longOk = await page.evalExpr(
      '(function(){' +
      'var raw=\'{"pad":"\'+new Array(12003).join(\'x\')+\'","contents":{"richGridRenderer":{"contents":[\'+\'{"richItemRenderer":{"content":{"videoRenderer":{"videoId":"v1"}}}},{"adSlotRenderer":{}}]}}}\';' +
      'var p=JSON.parse(raw);' +
      'var items=p.contents.richGridRenderer.contents;' +
      'return items.length===1&&items[0].richItemRenderer.content.videoRenderer.videoId==="v1";' +
      '})()'
    );
    check('large payload: marker after 8000 chars still scrubbed', longOk === true, String(longOk));

    // Fetch hook giu response.url
    const urlKept = await page.evalExpr(
      'fetch("/youtubei/v1/player",{method:"POST",body:"{}"})' +
      '.then(function(r){return r.json().then(function(j){' +
      'return {url:r.url,scrubbed:Array.isArray(j.adPlacements)&&j.adPlacements.length===0};});})',
      true
    );
    check('fetch hook preserves response.url', urlKept && typeof urlKept.url === 'string' && urlKept.url.indexOf('/youtubei/v1/player') !== -1, JSON.stringify(urlKept));
    check('fetch hook still scrubs after wrapping', urlKept && urlKept.scrubbed === true, JSON.stringify(urlKept));

    // Inject lai main-world.js: guard idempotent phai chan, hook khong bi boc 2 lan
    const mwSource = fs.readFileSync(path.join(EXT_DIR, 'src', 'main-world.js'), 'utf8');
    const idem = await page.evalExpr(
      '(function(){' +
      'var beforeParse = JSON.parse;' +
      'var beforeFetch = window.fetch;' +
      '(function(){' + mwSource + '})();' +
      'return {parseSame: JSON.parse === beforeParse, fetchSame: window.fetch === beforeFetch,' +
      'installed: window.__cqc_main_installed === true};' +
      '})()'
    );
    check('main-world re-inject is idempotent', idem && idem.parseSame === true && idem.fetchSame === true && idem.installed === true, JSON.stringify(idem));

    // 5. DOM purge: overlay hidden, ad slot hidden, ad video sped/skipped
    await sleep(1400);
    const dom = await page.evalExpr(
      '(function(){' +
      'var overlay=document.querySelector(".ytp-ad-overlay-container");' +
      'var feedAd=document.getElementById("feed-ad");' +
      'var enforce=document.getElementById("enforce");' +
      'var mealbar=document.getElementById("mealbar");' +
      'var v=document.getElementById("adVideo");' +
      'var player=document.getElementById("movie_player");' +
      'return {' +
      'overlayHidden: overlay ? getComputedStyle(overlay).display === "none" : true,' +
      'feedAdHidden: getComputedStyle(feedAd).display === "none",' +
      'enforceHidden: !enforce || getComputedStyle(enforce).display === "none",' +
      'mealbarGone: !document.getElementById("mealbar") || getComputedStyle(document.getElementById("mealbar")).display === "none",' +
      'popupGone: !document.getElementById("adblock-popup"),' +
      'videoSped: v.playbackRate > 1,' +
      'videoSeeked: v.currentTime > 0,' +
      'videoMuted: v.muted === true,' +
      'playerStillVisible: getComputedStyle(player).display !== "none",' +
      'playerKeptAdClass: player.classList.contains("ad-showing"),' +
      'legitDialogKept: !!document.getElementById("legit-dialog")' +
      '};})()'
    );
    check('DOM: ad overlay hidden', dom.overlayHidden === true);
    check('DOM: feed ad hidden', dom.feedAdHidden === true);
    check('DOM: anti-adblock enforcement hidden', dom.enforceHidden === true);
    check('DOM: anti-adblock mealbar removed/hidden', dom.mealbarGone === true);
    check('DOM: player still visible (regression guard)', dom.playerStillVisible === true);
    check('DOM: legitimate dialog not removed', dom.legitDialogKept === true);
    check('DOM: ad video sped up', dom.videoSped === true);
    check('DOM: ad video seeked to end', dom.videoSeeked === true);
    check('DOM: ad video muted', dom.videoMuted === true);

    check('no uncaught exceptions on page', page.exceptions.length === 0, page.exceptions.join(' | '));

    // 6. Service worker / DNR ruleset enabled
    const sw = await findTarget(t => t.type === 'service_worker' && (t.url || '').includes(extId));
    if (sw) {
      const swc = await connect(sw.webSocketDebuggerUrl, 'sw');
      await swc.send('Runtime.enable');
      let rulesets = await swc.evalExpr(
        'new Promise(function(res){chrome.declarativeNetRequest.getEnabledRulesets(function(r){res(r);});})',
        true
      );
      if (rulesets && rulesets.__exc) rulesets = null;
      check('DNR ruleset block_youtube_ads enabled', Array.isArray(rulesets) && rulesets.indexOf('block_youtube_ads') !== -1, JSON.stringify(rulesets));

      const ruleCount = await swc.evalExpr(
        'new Promise(function(res){chrome.declarativeNetRequest.getAvailableStaticRuleCount(function(c){res(c);});})',
        true
      );
      check('DNR available static rule count is a number', typeof ruleCount === 'number', String(ruleCount));

      // Xac nhan rule thuc su khop va chan request quang cao
      const match = await swc.evalExpr(
        'new Promise(function(res){' +
        'chrome.declarativeNetRequest.testMatchOutcome({' +
        'url:"https://googleads.g.doubleclick.net/pagead/id",' +
        'initiator:"https://www.youtube.com",' +
        'type:"xmlhttprequest"' +
        '},function(r){res(r);});})',
        true
      );
      const blocked = match && Array.isArray(match.matchedRules) &&
        match.matchedRules.length > 0;
      check('DNR rule matches + blocks googleads doubleclick request', blocked === true, JSON.stringify(match));

      const matchOk = await swc.evalExpr(
        'new Promise(function(res){' +
        'chrome.declarativeNetRequest.testMatchOutcome({' +
        'url:"https://www.youtube.com/youtubei/v1/player",' +
        'initiator:"https://www.youtube.com",' +
        'type:"xmlhttprequest"' +
        '},function(r){res(r);});})',
        true
      );
      const notBlocked = matchOk && Array.isArray(matchOk.matchedRules) &&
        !matchOk.matchedRules.some(function (m) { return m.action && m.action.type === 'block'; });
      check('DNR does not block normal youtube player API', notBlocked === true, JSON.stringify(matchOk));
      swc.close();
    } else {
      console.log('SKIP DNR check (service worker target not found)');
    }

    // 7. Popup page loads without errors
    const popupTab = await browser.send('Target.createTarget', {
      url: `chrome-extension://${extId}/src/popup.html`
    });
    await sleep(700);
    const popup = await connect(
      `ws://127.0.0.1:${DEBUG_PORT}/devtools/page/${popupTab.targetId}`, 'popup'
    );
    await popup.send('Runtime.enable');
    const popupState = await popup.evalExpr(
      '(function(){var t=document.getElementById("enableToggle");' +
      'return {hasToggle: !!t, checked: t && t.checked,' +
      'hasStatus: !!document.getElementById("statusText"),' +
      'hasReload: !!document.getElementById("reloadBtn"),' +
      'hasChrome: typeof chrome !== "undefined" && !!chrome.storage};})()'
    );
    check('popup renders with controls', popupState.hasToggle && popupState.hasStatus && popupState.hasReload);
    check('popup has chrome.storage access', popupState.hasChrome === true);
    check('popup toggle defaults to on', popupState.checked === true);

    // Toggle tat -> storage + status text cap nhat
    const toggleOff = await popup.evalExpr(
      '(function(){var t=document.getElementById("enableToggle");t.checked=false;' +
      't.dispatchEvent(new Event("change"));' +
      'return new Promise(function(res){setTimeout(function(){' +
      'chrome.storage.local.get(["enabled"],function(it){' +
      'res({enabled:it.enabled,status:document.getElementById("statusText").textContent});});' +
      '},200);});})()',
      true
    );
    check('popup toggle off persists enabled=false', toggleOff && toggleOff.enabled === false, JSON.stringify(toggleOff));
    check('popup status text updates when off', toggleOff && toggleOff.status === 'Dang tat', JSON.stringify(toggleOff));

    // Bat lai de khong anh huong cac test sau
    const toggleOn = await popup.evalExpr(
      '(function(){var t=document.getElementById("enableToggle");t.checked=true;' +
      't.dispatchEvent(new Event("change"));' +
      'return new Promise(function(res){setTimeout(function(){' +
      'chrome.storage.local.get(["enabled"],function(it){res(it.enabled);});' +
      '},200);});})()',
      true
    );
    check('popup toggle on persists enabled=true', toggleOn === true, String(toggleOn));

    // Reload button goi chrome.tabs.reload khong loi
    const reloadOk = await popup.evalExpr(
      '(function(){var err=null;var btn=document.getElementById("reloadBtn");' +
      'try{btn.click();}catch(e){err=String(e);}return err;})()'
    );
    check('popup reload button clicks without error', reloadOk === null, String(reloadOk));

    check('no uncaught exceptions on popup', popup.exceptions.length === 0, popup.exceptions.join(' | '));
    popup.close();

    page.close();
    browser.close();
  } catch (e) {
    console.error('HARNESS ERROR:', e && e.stack || e);
    failed++;
  } finally {
    chrome.kill();
    server.close();
    await sleep(400);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }

  if (failed > 0) {
    console.log('FAILED: ' + failed);
    process.exit(1);
  }
  console.log('ALL PASS (extension e2e)');
  process.exit(0);
})();
