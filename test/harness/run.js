// CDP harness: mo fixture.html trong Chrome headless, inject dist/userScript.js
// giong TizenBrew (Runtime.evaluate), roi kiem tra ket qua.
// Chay: node test/harness/run.js

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9333;
const fixtureUrl = 'file:///' + path.join(__dirname, 'fixture.html').replace(/\\/g, '/');
const userScriptPath = path.join(__dirname, '..', '..', 'dist', 'userScript.js');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function getWsUrl() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const targets = await res.json();
      const page = targets.find(t => t.type === 'page' && t.url.startsWith('file:'));
      if (page) return page.webSocketDebuggerUrl;
    } catch (e) {}
    await sleep(250);
  }
  throw new Error('Chrome CDP not ready');
}

function makeClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const consoleLogs = [];
    ws.onopen = () => resolve({
      send(method, params) {
        return new Promise((res, rej) => {
          const msgId = ++id;
          pending.set(msgId, { res, rej });
          ws.send(JSON.stringify({ id: msgId, method, params: params || {} }));
        });
      },
      async evalExpr(expr, awaitPromise) {
        const r = await this.send('Runtime.evaluate', {
          expression: expr, awaitPromise: !!awaitPromise, returnByValue: true
        });
        if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails));
        return r.result && r.result.value;
      },
      consoleLogs,
      close() { ws.close(); }
    });
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(JSON.stringify(msg.error)));
        else p.res(msg.result);
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        consoleLogs.push(msg.params.args.map(a => a.value !== undefined ? String(a.value) : (a.description || '')).join(' '));
      }
    };
    ws.onerror = reject;
  });
}

(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cqc-chrome-'));
  const chrome = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${tmpDir}`,
    '--no-first-run',
    '--disable-gpu',
    fixtureUrl
  ], { stdio: 'ignore' });

  let failed = 0;
  function check(name, cond) {
    console.log((cond ? 'PASS' : 'FAIL') + ' ' + name);
    if (!cond) failed++;
  }

  try {
    const wsUrl = await getWsUrl();
    const cdp = await makeClient(wsUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    // Cho fixture load xong.
    for (let i = 0; i < 40; i++) {
      const ready = await cdp.evalExpr('document.readyState === "complete" && typeof window.runScenario === "function"');
      if (ready) break;
      await sleep(100);
    }

    const userScript = fs.readFileSync(userScriptPath, 'utf8');

    // Giong TizenBrew: inject script qua Runtime.evaluate vao execution context.
    await cdp.evalExpr(userScript);

    // Chay scenario.
    await cdp.evalExpr('window.runScenario()', true);
    const r = await cdp.evalExpr('window.__cqcResults');
    const err = await cdp.evalExpr('window.__cqcError');

    check('no runtime error', !err);
    check('adPlacements empty', Array.isArray(r.adPlacements) && r.adPlacements.length === 0);
    check('adSlots empty', Array.isArray(r.adSlots) && r.adSlots.length === 0);
    check('playerAds false', r.playerAds === false);
    check('paidContentOverlay null', r.paidContentOverlay === null);
    check('isInlinePlaybackNoAd forced true', r.roundtripped.indexOf('"isInlinePlaybackNoAd":true') !== -1);
    check('home masthead removed', r.homeSections === 1 && r.homeFirstIsMasthead === false);
    check('shelf ad item removed', r.shelfItems.length === 2 && r.shelfItems[0].tileRenderer.contentId === 'vid1' && r.shelfItems[1].tileRenderer.contentId === 'vid2');
    check('grid ad item removed', r.gridItems.length === 1 && r.gridItems[0].tileRenderer.contentId === 'vid3');
    check('continuation ads removed', r.contSections === 1 && r.contShelfItems === 1);
    check('Shorts ad entry removed', r.shortsEntries === 1 && r.shortsFirstIsAd === false);
    check('normal JSON untouched', r.plainIntact === true);
    check('DOM: ad module removed', r.adModuleRemoved === true);
    check('DOM: ad overlay hidden', r.adOverlayHidden === true);
    check('DOM: ad slot handled', r.adSlotHandled === true);
    check('DOM: ad video sped up', r.adVideoSped === true);
    check('DOM: ad video seeked to end', r.adVideoSeeked === true);

    const hookErrors = cdp.consoleLogs.filter(l => /hook error|purge error|patch error|cleanse failed/i.test(l));
    check('no hook errors in console', hookErrors.length === 0);

    cdp.close();
  } catch (e) {
    console.error('HARNESS ERROR:', e);
    failed++;
  } finally {
    chrome.kill();
    await sleep(300);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }

  if (failed > 0) {
    console.log(`FAILED: ${failed}`);
    process.exit(1);
  }
  console.log('ALL PASS (browser CDP)');
  process.exit(0);
})();
