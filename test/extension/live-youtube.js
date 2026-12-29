// Test truc tiep tren youtube.com that voi extension da nap.
// Chay: node test/extension/live-youtube.js
// Ket qua: PASS/FAIL tung check + screenshot live-youtube.png

const { spawn } = require('node:child_process');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = 9352;
const EXT_DIR = path.join(__dirname, '..', '..', 'chrome-extension');
const VIDEO_ID = process.env.CQC_VIDEO_ID || 'dQw4w9WgXcQ';
const VIDEO_URL = 'https://www.youtube.com/watch?v=' + VIDEO_ID;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function fetchVideoHtml() {
  return new Promise((resolve) => {
    const req = https.get(VIDEO_URL, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      timeout: 20000
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve(data));
    });
    req.on('error', () => resolve(''));
    req.on('timeout', () => { req.destroy(); resolve(''); });
  });
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const events = [];
    ws.onopen = () => resolve({
      send(method, params, timeoutMs) {
        return new Promise((res, rej) => {
          const i = ++id;
          const timer = setTimeout(() => {
            if (pending.has(i)) { pending.delete(i); rej(new Error('CDP timeout: ' + method)); }
          }, timeoutMs || 15000);
          pending.set(i, {
            res: (v) => { clearTimeout(timer); res(v); },
            rej: (e) => { clearTimeout(timer); rej(e); }
          });
          ws.send(JSON.stringify({ id: i, method, params: params || {} }));
        });
      },
      async ev(expr, aw) {
        try {
          const r = await this.send('Runtime.evaluate', {
            expression: expr, awaitPromise: !!aw, returnByValue: true
          });
          if (r.exceptionDetails) {
            return { __exc: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text };
          }
          return r.result ? r.result.value : undefined;
        } catch (e) {
          return { __exc: String(e && e.message || e) };
        }
      },
      events,
      close() { try { ws.close(); } catch (e) {} }
    });
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) p.rej(new Error(m.error.message || JSON.stringify(m.error)));
        else p.res(m.result);
      } else if (m.method) {
        events.push(m);
      }
    };
    ws.onerror = () => reject(new Error('ws error'));
  });
}

async function waitFor(fn, timeoutMs, stepMs) {
  const start = Date.now();
  while (Date.now() - start < (timeoutMs || 30000)) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs || 500);
  }
  return null;
}

(async () => {
  const results = [];
  function check(name, cond, extra) {
    results.push({ name, pass: !!cond });
    console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra !== undefined && !cond ? '  <- ' + JSON.stringify(extra) : ''));
  }

  // Bang chung server-side: HTML goc khong qua extension.
  let rawHtml = '';
  try { rawHtml = await fetchVideoHtml(); } catch (e) {}
  const rawMatch = rawHtml.match(/"adPlacements":(\[.*?\])/);
  const rawAdCount = rawMatch ? (() => { try { return JSON.parse(rawMatch[1]).length; } catch (e) { return -1; } })() : -1;
  console.log('RAW SERVER HTML: ytInitialPlayerResponse adPlacements =', rawAdCount);
  check('server HTML really contains ads (control)', rawAdCount > 0, rawAdCount);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cqc-live-'));
  const chrome = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${tmpDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate',
    '--autoplay-policy=no-user-gesture-required',
    '--window-size=1440,900',
    'about:blank'
  ], { stdio: 'ignore' });

  try {
    let bws;
    await waitFor(async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
        bws = (await r.json()).webSocketDebuggerUrl;
        return !!bws;
      } catch (e) { return false; }
    }, 30000, 300);
    if (!bws) throw new Error('Chrome CDP not ready');

    const browser = await connect(bws);
    const loaded = await browser.send('Extensions.loadUnpacked', { path: EXT_DIR });
    check('extension loaded unpacked', !!(loaded && loaded.id), loaded);

    const tab = await browser.send('Target.createTarget', { url: 'about:blank' });
    const page = await connect(`ws://127.0.0.1:${DEBUG_PORT}/devtools/page/${tab.targetId}`);
    await page.send('Runtime.enable');
    await page.send('Network.enable');
    await page.send('Page.enable');
    await page.send('Page.navigate', { url: VIDEO_URL });

    const ready = await waitFor(async () => {
      const st = await page.ev('(function(){var v=document.querySelector("video");var p=document.getElementById("movie_player");return !!(v&&p&&document.readyState==="complete");})()');
      return st === true;
    }, 45000, 1000);
    check('youtube watch page loaded with player', ready === true);

    await sleep(2500);

    const base = await page.ev(`(function(){
      var probe = document.createElement('ytd-display-ad-renderer');
      probe.style.position='fixed'; probe.style.left='-9999px';
      document.documentElement.appendChild(probe);
      var probeDisplay = getComputedStyle(probe).display;
      probe.remove();
      var el = document.getElementById('player-ads');
      var r = window.ytInitialPlayerResponse;
      return {
        title: document.title,
        fetchPatched: String(window.fetch).indexOf('[native code]') === -1,
        parsePatched: String(JSON.parse).indexOf('[native code]') === -1,
        stringifyPatched: String(JSON.stringify).indexOf('[native code]') === -1,
        googleAdStatus: window.google_ad_status,
        adElementProbeDisplay: probeDisplay,
        playerAdsDisplay: el ? getComputedStyle(el).display : 'absent',
        initialAdPlacements: r && r.adPlacements ? r.adPlacements.length : 'absent',
        initialPlayerAds: r && r.playerAds !== undefined ? r.playerAds : 'absent',
        initialAdSlots: r && r.adSlots ? r.adSlots.length : 'absent'
      };
    })()`);
    console.log('BASE:', JSON.stringify(base));

    check('fetch hook active on real youtube', base.fetchPatched === true);
    check('JSON.parse hook active on real youtube', base.parsePatched === true);
    check('JSON.stringify hook active on real youtube', base.stringifyPatched === true);
    check('google_ad_status locked to 1', base.googleAdStatus === 1);
    check('extension CSS active (ad renderer probe hidden)', base.adElementProbeDisplay === 'none', base.adElementProbeDisplay);
    check('sidebar #player-ads hidden', base.playerAdsDisplay === 'none' || base.playerAdsDisplay === 'absent', base.playerAdsDisplay);
    check('runtime ytInitialPlayerResponse has 0 adPlacements (server had ' + rawAdCount + ')',
      base.initialAdPlacements === 0 || base.initialAdPlacements === 'absent', base.initialAdPlacements);
    check('runtime ytInitialPlayerResponse playerAds false/absent',
      base.initialPlayerAds === false || base.initialPlayerAds === 'absent', base.initialPlayerAds);

    // Phat video va theo doi 15s: khong duoc xuat hien ad-showing.
    await page.ev(`(function(){var v=document.querySelector('video');if(v){try{v.muted=true;v.play();}catch(e){}}var p=document.getElementById('movie_player');if(p&&p.playVideo){try{p.playVideo();}catch(e){}}})()`);

    let adSeen = 0;
    let finalState = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      const s = await page.ev(`(function(){
        var p=document.getElementById('movie_player');
        var v=document.querySelector('video');
        var adModule=document.querySelector('.ytp-ad-module');
        var overlay=document.querySelector('.ytp-ad-overlay-container, .ytp-ad-image-overlay');
        return {
          adShowing: !!(p && (p.classList.contains('ad-showing')||p.classList.contains('ad-interrupting'))),
          adModuleVisible: !!(adModule && getComputedStyle(adModule).display!=='none' && adModule.children.length>0),
          overlayVisible: !!(overlay && getComputedStyle(overlay).display!=='none'),
          t: v ? Math.round(v.currentTime*10)/10 : -1,
          d: v ? Math.round(v.duration*10)/10 : -1
        };
      })()`);
      if (s && s.adShowing) adSeen++;
      finalState = s;
      await sleep(500);
    }
    console.log('FINAL VIDEO:', JSON.stringify(finalState));
    check('no ad-showing during 15s playback', adSeen === 0, adSeen);
    check('video is playing real content (currentTime > 0)', finalState && finalState.t > 0, finalState && finalState.t);

    // DOM ads visible?
    const domAds = await page.ev(`(function(){
      var sel=['ad-slot-renderer','ytd-display-ad-renderer','ytd-promo-renderer','ytd-companion-slot-renderer','#player-ads','ytd-banner-promo-renderer','ytd-statement-banner-renderer','ytd-ad-slot-renderer'];
      var visible=0, detail={};
      sel.forEach(function(s){
        var n=0;
        document.querySelectorAll(s).forEach(function(el){ if(getComputedStyle(el).display!=='none' && el.offsetParent!==null) n++; });
        if (n) detail[s]=n;
        visible+=n;
      });
      return {visible:visible, detail:detail};
    })()`);
    console.log('DOM ADS visible:', JSON.stringify(domAds));
    check('no visible ad DOM elements', domAds && domAds.visible === 0, domAds);

    // Screenshot
    try {
      const shot = await page.send('Page.captureScreenshot', { format: 'png' }, 15000);
      const out = path.join(__dirname, 'live-youtube.png');
      fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
      console.log('screenshot:', out);
    } catch (e) { console.log('screenshot failed:', e.message); }

    const excs = page.events.filter(e => e.method === 'Runtime.exceptionThrown')
      .map(e => (e.params.exceptionDetails.text || '') + ' ' + ((e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description) || ''));
    check('no uncaught exceptions on page', excs.length === 0, excs.slice(0, 3));

    page.close();
    browser.close();
  } catch (e) {
    console.error('LIVE TEST ERROR:', (e && e.stack) || e);
    results.push({ name: 'harness', pass: false });
  } finally {
    try { chrome.kill(); } catch (e) {}
    await sleep(500);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }

  const failed = results.filter(r => !r.pass);
  console.log(`\nRESULT: ${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();
