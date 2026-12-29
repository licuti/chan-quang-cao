// Test tinh cho extension Chrome: kiem tra manifest, files, icons, DNR rules,
// syntax JS va tham chieu trong popup.
// Chay: node test/extension/static.js

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', '..', 'chrome-extension');

let failed = 0;
function check(name, cond) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name);
  if (!cond) failed++;
}

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}

const manifest = readJson(path.join(EXT, 'manifest.json'));
check('manifest.json is valid JSON', !!manifest);
check('manifest_version is 3', manifest && manifest.manifest_version === 3);
check('has name/version/description', !!(manifest && manifest.name && manifest.version && manifest.description));
check('action popup declared', !!(manifest.action && manifest.action.default_popup));
check('background service_worker declared', !!(manifest.background && manifest.background.service_worker));
check('permissions include storage', manifest.permissions.includes('storage'));
check('permissions include declarativeNetRequest', manifest.permissions.includes('declarativeNetRequest'));

const cs = manifest.content_scripts || [];
check('has 2 content_scripts entries', cs.length === 2);
const mainWorld = cs.find(c => c.world === 'MAIN');
const isolated = cs.find(c => c.world !== 'MAIN');
check('MAIN world exists, document_start, all_frames',
  !!mainWorld && mainWorld.run_at === 'document_start' && mainWorld.all_frames === true);
check('MAIN world matches youtube.com + nocookie',
  !!mainWorld && mainWorld.matches.includes('*://*.youtube.com/*') && mainWorld.matches.includes('*://*.youtube-nocookie.com/*'));
check('ISOLATED content script has js + css',
  !!isolated && Array.isArray(isolated.js) && isolated.js.length > 0 && Array.isArray(isolated.css));

// All declared files exist
function fileExists(p) { return fs.existsSync(path.join(EXT, p)) && fs.statSync(path.join(EXT, p)).isFile(); }
const declared = [
  manifest.action.default_popup,
  manifest.background.service_worker,
  ...cs.flatMap(c => (c.js || []).concat(c.css || [])),
  ...Object.values(manifest.icons || {})
];
for (const f of declared) check('file exists: ' + f, fileExists(f));

// Icons are valid PNGs with correct dimensions
function pngSize(p) {
  const b = fs.readFileSync(path.join(EXT, p));
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (b[i] !== sig[i]) return null;
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  return { w, h };
}
for (const [size, p] of Object.entries(manifest.icons || {})) {
  const dim = pngSize(p);
  check('icon ' + p + ' is PNG ' + size + 'x' + size,
    !!dim && dim.w === Number(size) && dim.h === Number(size));
}

// DNR rules
const dnrRes = manifest.declarative_net_request && manifest.declarative_net_request.rule_resources;
check('declarative_net_request rule_resources declared', Array.isArray(dnrRes) && dnrRes.length === 1);
const rulePath = dnrRes[0].path;
const rules = readJson(path.join(EXT, rulePath));
check('DNR rule file is valid JSON array', Array.isArray(rules));
check('DNR ruleset id valid string', typeof dnrRes[0].id === 'string' && dnrRes[0].id.length > 0);
check('DNR rules have unique ids', new Set(rules.map(r => r.id)).size === rules.length);
const validTypes = new Set(['main_frame','sub_frame','stylesheet','script','image','font','object','xmlhttprequest','ping','csp_report','media','websocket','webtransport','webbundle','other']);
check('every rule action.type valid', rules.every(r => r.action && ['block','allow','redirect','modifyHeaders','upgradeScheme','allowAllRequests'].includes(r.action.type)));
check('every rule has condition.urlFilter or regexFilter', rules.every(r => r.condition && (r.condition.urlFilter || r.condition.regexFilter)));
check('every rule resourceTypes valid', rules.every(r => Array.isArray(r.condition.resourceTypes) && r.condition.resourceTypes.every(t => validTypes.has(t))));
check('every rule priority >= 1', rules.every(r => typeof r.priority === 'number' && r.priority >= 1));
check('covers doubleclick + googlesyndication + youtube ads endpoints',
  rules.some(r => /doubleclick\.net/.test(r.condition.urlFilter)) &&
  rules.some(r => /googlesyndication\.com/.test(r.condition.urlFilter)) &&
  rules.some(r => /youtube\.com\/api\/stats\/ads|youtube\.com\/youtubei\/v1\/ads/.test(r.condition.urlFilter)));

// JS syntax for all scripts
const jsFiles = [manifest.background.service_worker, ...cs.flatMap(c => c.js || []), 'src/popup.js'];
const scriptTexts = {};
for (const f of jsFiles) {
  const src = fs.readFileSync(path.join(EXT, f), 'utf8');
  scriptTexts[f] = src;
  let ok = true;
  try { new vm.Script(src, { filename: f }); } catch (e) { ok = false; console.log('  syntax error in', f, ':', e.message); }
  check('JS syntax valid: ' + f, ok);
}

// popup.html references existing files + ids used by popup.js
const popupHtml = fs.readFileSync(path.join(EXT, manifest.action.default_popup), 'utf8');
check('popup references popup.css', popupHtml.includes('href="popup.css"'));
check('popup references popup.js', popupHtml.includes('src="popup.js"'));
for (const id of ['enableToggle', 'debugToggle', 'statusText', 'reloadBtn']) {
  check('popup html contains #' + id, popupHtml.includes('id="' + id + '"'));
}

// main-world.js content checks: no bad `.ad-showing` in hide selectors
const mw = scriptTexts['src/main-world.js'] || '';
check('main-world no recursive JSON.parse inside maybeScrub', !/var parsed = JSON\.parse\(text\)/.test(mw));
check('main-world patches JSON.parse + fetch + XHR', mw.includes('JSON.parse = function') && mw.includes('window.fetch = function') && mw.includes('XMLHttpRequest.prototype.open'));
check('main-world intercepts ytInitialPlayerResponse', mw.includes('interceptGlobal(\'ytInitialPlayerResponse\''));
check('main-world locks google_ad_status', mw.includes('google_ad_status'));
check('main-world AD_SELECTORS does not contain .ad-showing', (function () {
  var m = mw.match(/var AD_SELECTORS = \[([\s\S]*?)\];/);
  return !!m && !/['"]\.ad-showing['"]/.test(m[1]);
})());
check('content.js syncs config to sessionStorage', (scriptTexts['src/content.js'] || '').includes('sessionStorage'));
check('content.js removes anti-adblock popups', (scriptTexts['src/content.js'] || '').includes('ytd-enforcement-message-view-model'));
check('content.js runs in all frames (iframe config sync)', isolated.all_frames === true);
check('content.js only removes anti-adblock dialogs (not all dialogs)', (scriptTexts['src/content.js'] || '').includes('ANTI_ADBLOCK_SELECTORS'));
check('background onInstalled respects stored enabled state', !/onInstalled[\s\S]*syncRuleset\(true\)/.test(scriptTexts['src/background.js'] || ''));

// No remote script loads in extension pages
check('popup html has no remote script', !/<script[^>]+src="https?:/.test(popupHtml));
check('no eval() usage', jsFiles.every(f => !/\beval\s*\(/.test(scriptTexts[f])));

if (failed > 0) {
  console.log('FAILED: ' + failed);
  process.exit(1);
}
console.log('ALL PASS (static)');
