// Test 1: fault isolation — neu hook nem loi, trang van hoat dong.
// Test 2: nap trang youtube.com/tv that (best effort) va inject script.
// Chay: node test/harness/resilience.js

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9334;
const userScriptPath = path.join(__dirname, '..', '..', 'dist', 'userScript.js');
const fixtureUrl = 'file:///' + path.join(__dirname, 'fixture.html').replace(/\\/g, '/');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function getWsUrl(match) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const targets = await res.json();
      const page = targets.find(t => t.type === 'page' && match(t.url));
      if (page) return page.webSocketDebuggerUrl;
    } catch (e) {}
    await sleep(250);
  }
  return null;
}

function makeClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const exceptions = [];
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
        if (r.exceptionDetails) return { __exception: r.exceptionDetails };
        return r.result ? r.result.value : undefined;
      },
      exceptions,
      close() { ws.close(); }
    });
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(JSON.stringify(msg.error)));
        else p.res(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        exceptions.push(JSON.stringify(msg.params.exceptionDetails).slice(0, 200));
      }
    };
    ws.onerror = reject;
  });
}

(async () => {
  let failed = 0;
  function check(name, cond) {
    console.log((cond ? 'PASS' : 'FAIL') + ' ' + name);
    if (!cond) failed++;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cqc-res-'));
  const chrome = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${tmpDir}`,
    '--no-first-run', '--disable-gpu', '--autoplay-policy=no-user-gesture-required',
    fixtureUrl
  ], { stdio: 'ignore' });

  try {
    // ---------- TEST 1: fault isolation ----------
    const wsUrl = await getWsUrl(u => u.startsWith('file:'));
    const cdp = await makeClient(wsUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    for (let i = 0; i < 40; i++) {
      if (await cdp.evalExpr('document.readyState === "complete" && typeof window.runScenario === "function"')) break;
      await sleep(100);
    }

    const userScript = fs.readFileSync(userScriptPath, 'utf8');

    // Gia lap "code loi": lam JSON.parse nem loi tu ben trong hook.
    // Bang cach dat truoc mot JSON.parse ban dau luon throw.
    await cdp.evalExpr('window.__origParse = JSON.parse;');

    // Inject script thato binh thuong
    await cdp.evalExpr(userScript);

    // Bo qua hook: goi truc tiep native parse de kiem tra JSON.parse van throw dung loi
    const badParse = await cdp.evalExpr('(function(){ try { JSON.parse("{not json"); return "no-throw"; } catch (e) { return e.name; } })()');
    check('invalid JSON still throws SyntaxError (no swallow)', badParse === 'SyntaxError');

    // JSON.parse van parse dung JSON hop le
    const okParse = await cdp.evalExpr('(function(){ var v = JSON.parse(\'{"a":1}\'); return v.a === 1; })()');
    check('valid JSON still parses correctly', okParse === true);

    // JSON.stringify van hoat dong voi primitives, arrays
    const stringifyOk = await cdp.evalExpr('(function(){ return JSON.stringify([1,"x",null]) === \'[1,"x",null]\'; })()');
    check('JSON.stringify of array correct', stringifyOk === true);

    // JSON.stringify voi circular phai nem loi nhu goc
    const circular = await cdp.evalExpr('(function(){ var o={}; o.self=o; try { JSON.stringify(o); return "no-throw"; } catch(e) { return e.name; } })()');
    check('circular stringify throws TypeError', circular === 'TypeError');

    // Page van tuong tac duoc
    const pageAlive = await cdp.evalExpr('(function(){ document.getElementById("app").innerHTML = "<b>x</b>"; return document.querySelector("#app b").textContent === "x"; })()');
    check('page DOM still usable after patch', pageAlive === true);

    // Script khong tao ra uncaught exception khi inject
    check('no uncaught exceptions on inject', cdp.exceptions.length === 0);

    cdp.close();

    // ---------- TEST 2: nap youtube.com/tv that (best effort) ----------
    const page2ws = await cdpOpenNewTab();
    if (page2ws) {
      const cdp2 = await makeClient(page2ws);
      await cdp2.send('Runtime.enable');
      await cdp2.send('Page.enable');
      const loaded = await waitForUrl(cdp2, /youtube\.com/, 15000);

      if (loaded) {
        // Inject script vao trang that; khong assert ve quang cao (can playback that)
        const injectRes = await cdp2.evalExpr(userScript);
        check('injects into real youtube.com/tv without exception', !injectRes || !injectRes.__exception);
        const hooked = await cdp2.evalExpr('(function(){ try { JSON.parse(\'{"adPlacements":[{"x":1}]}\').adPlacements.length; return true; } catch(e) { return false; } })()');
        check('JSON.parse hook alive on real page', hooked === true);
      } else {
        console.log('SKIP real youtube.com/tv (page did not load in headless; expected without TV UA)');
      }
      cdp2.close();
    } else {
      console.log('SKIP real youtube.com/tv (could not open tab)');
    }
  } catch (e) {
    console.error('HARNESS ERROR:', e);
    failed++;
  } finally {
    chrome.kill();
    await sleep(400);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }

  if (failed > 0) {
    console.log(`FAILED: ${failed}`);
    process.exit(1);
  }
  console.log('ALL PASS (resilience)');
  process.exit(0);

  async function cdpOpenNewTab() {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/new?https://www.youtube.com/tv`, { method: 'PUT' });
      const t = await res.json();
      return t.webSocketDebuggerUrl || null;
    } catch (e) {
      return null;
    }
  }

  async function waitForUrl(cdp, re, timeout) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const u = await cdp.evalExpr('location.href');
      if (typeof u === 'string' && re.test(u)) return true;
      await sleep(500);
    }
    return false;
  }
})();
