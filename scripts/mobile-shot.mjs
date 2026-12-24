/*
 * PanghuSec — mobile screenshots of the current React UI.
 *
 *   node scripts/mobile-shot.mjs --state=login --out=/tmp/shot.png
 *   PANGHU_AUDIT_USER=admin PANGHU_AUDIT_PASS=... \
 *     node scripts/mobile-shot.mjs --state=drawer --base=http://127.0.0.1:8088
 *   states: login | plain | drawer | chat   (sheet = legacy alias of drawer)
 *
 * plain/drawer/chat need real credentials (--user/--pass, env, or --cookie):
 * the React UI renders nothing behind the login page, so there is no shell
 * to fake. Pointing at an old build (injected CSAMobile chrome) exits 3
 * with an INCOMPATIBLE UI message instead of screenshotting a dead shell.
 */
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  findChrome, NEW_UI_PROBE, isNewUi, incompatibleMessage, loginExpression
} from './mobile-cdp.mjs';

const argv = Object.fromEntries(process.argv.slice(2).map(a => {
  const i = a.indexOf('=');
  return i === -1 ? [a.replace(/^--/, ''), '1'] : [a.slice(2, i), a.slice(i + 1)];
}));
const W = Number(argv.width || 390), H = Number(argv.height || 844);
const PORT = argv.port || '9713';
const BASE = (argv.base || 'http://127.0.0.1:8088').replace(/\/$/, '');
const STATE = argv.state || 'plain';
const OUT = argv.out || `/tmp/cs-shot/${STATE}-${W}x${H}.png`;

fs.mkdirSync(dirnameOf(OUT), { recursive: true });
function dirnameOf(p) { const i = p.lastIndexOf('/'); return p.slice(0, i) || '.'; }

let CH;
try { CH = findChrome(); } catch (e) { console.error(String(e.message || e)); process.exit(2); }
if (!CH) {
  console.error('No Chrome/Chromium found: set CHROME_PATH or install Playwright chromium.');
  process.exit(2);
}
const chrome = await import('node:child_process').then(m =>
  m.spawn(CH, ['--headless=new', `--remote-debugging-port=${PORT}`,
    `--user-data-dir=/tmp/cs-shot-${PORT}`, '--no-sandbox', 'about:blank'], { stdio: 'ignore' }));
process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch { /* gone */ } });

let ws;
for (let i = 0; i < 80; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    ws = new WebSocket((await r.json()).webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; setTimeout(rej, 4000); });
    break;
  } catch { await sleep(300); }
}
if (!ws) { console.error('chrome devtools unreachable'); process.exit(1); }

let idc = 0; const pending = new Map();
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id); pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  }
};
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const id = ++idc; pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
for (const m of ['Page.enable', 'Runtime.enable']) await send(m, {}, sessionId);
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 3, mobile: true }, sessionId);
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
await send('Network.setUserAgentOverride', {
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
}, sessionId);
const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.exceptionDetails) return { __err: (r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 200) };
  return r.result?.value;
};

/* 主题要先落进本站点的 localStorage，about:blank 上写是写给另一个 origin。
   换主题用 Page.navigate 重新进，不要在 eval 里 location.reload()——awaitPromise
   会等一个永远不回来的执行上下文。 */
await send('Page.navigate', { url: BASE + '/' }, sessionId);
await sleep(1500);
const theme = argv.theme || (argv.dark === '1' ? 'dark' : '');
if (theme) {
  await ev(`localStorage.setItem('cyberstrike-theme', ${JSON.stringify(theme)})`);
  await send('Page.navigate', { url: BASE + '/' }, sessionId);
}
await sleep(3000);

const probe = await ev(NEW_UI_PROBE);
if (!isNewUi(probe)) { console.error(incompatibleMessage(probe, BASE)); process.exit(3); }

const USER = argv.user || (process.env.PANGHU_AUDIT_USER || process.env.CSAI_AUDIT_USER) || '';
const PASS = argv.pass || (process.env.PANGHU_AUDIT_PASS || process.env.CSAI_AUDIT_PASS) || '';
const COOKIE = argv.cookie || (process.env.PANGHU_AUDIT_COOKIE || process.env.CSAI_AUDIT_COOKIE) || '';
if (STATE !== 'login' && !COOKIE && !(USER && PASS)) {
  console.error(`--state=${STATE} needs credentials (--user/--pass, PANGHU_AUDIT_USER/PANGHU_AUDIT_PASS, or --cookie); the React UI has no unauthenticated shell to screenshot.`);
  process.exit(2);
}
if (COOKIE) {
  await send('Network.enable', {}, sessionId).catch(() => {});
  await send('Network.setCookie', { name: 'auth_token', value: COOKIE, domain: new URL(BASE).hostname, path: '/' }, sessionId);
  await send('Page.navigate', { url: BASE + '/' }, sessionId);
  await sleep(3000);
} else if (USER && PASS && probe.loginPage) {
  const filled = await ev(loginExpression(USER, PASS));
  if (!filled) { console.error('login form not found on .login-page'); process.exit(3); }
  await sleep(5000);
}
const afterLogin = await ev(NEW_UI_PROBE);
if (STATE !== 'login' && !afterLogin.appShell) {
  console.error(`login did not reach the app shell: ${JSON.stringify(afterLogin)}`);
  process.exit(3);
}
if (STATE === 'drawer' || STATE === 'sheet') {
  if (STATE === 'sheet') console.error('note: --state=sheet is a legacy alias; the React UI has a drawer, no bottom sheet.');
  await ev(`document.querySelector('.menu-btn')?.click()`);
  await sleep(800);
}
if (STATE === 'chat') {
  await ev(`location.hash='#/chat'`);
  await sleep(2500);
}

const state = await ev(`(()=>({
  loginPage: !!document.querySelector('.login-page'),
  appShell: !!document.querySelector('.app-shell'),
  drawerOpen: !!document.querySelector('#app-sidebar.open'),
  scrim: !!document.querySelector('.nav-scrim'),
  hash: location.hash,
  lang: document.documentElement.getAttribute('lang')
}))()`);
console.log(JSON.stringify(state));
if ((STATE === 'drawer' || STATE === 'sheet') && !state.drawerOpen) {
  console.error('drawer did not open (#app-sidebar.open missing)');
  process.exit(3);
}

if (argv.route) {
  const route = argv.route.startsWith('#') ? argv.route : `#/${argv.route.replace(/^\//, '')}`;
  await ev(`location.hash=${JSON.stringify(route)}`);
  await sleep(3000);
}

/* --eval='...' 用来在同一个已登录/已注入的页面上量一把真实计算样式 */
if (argv.eval) {
  const probe = await ev(`(function(){${argv.eval}})()`);
  console.log(JSON.stringify(probe, null, 2));
}

/* --why='.notification-btn' --prop=border-radius
   规则写了却不生效时，用 CDP 的匹配样式表分清：没命中，还是被更高优先级压住。 */
if (argv.why) {
  await send('DOM.enable', {}, sessionId);
  await send('CSS.enable', {}, sessionId);
  const { root } = await send('DOM.getDocument', { depth: -1 }, sessionId);
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: argv.why }, sessionId);
  if (!nodeId) { console.log('selector 未命中任何节点:', argv.why); }
  else {
    const matched = await send('CSS.getMatchedStylesForNode', { nodeId }, sessionId);
    const want = (argv.prop || 'border-radius,border,background').split(',');
    const rows = [];
    for (const e of matched.matchedCSSRules || []) {
      const m = e.rule;
      const decl = (m.style.cssProperties || []).filter(p => want.includes(p.name) && !p.disabled && p.value);
      if (!decl.length) continue;
      const sel = (m.selectorList && m.selectorList.text) || '?';
      rows.push({
        origin: m.origin,
        sheet: (m.style.styleSheetId || '').split('@').pop(),
        selector: sel.length > 78 ? sel.slice(0, 78) + '…' : sel,
        decls: decl.map(d => `${d.name}:${d.value}${d.important ? ' !important' : ''}`),
      });
    }
    console.log(`== ${argv.why} 上命中且声明了 [${want.join(', ')}] 的规则，按级联顺序（后=更优先）==`);
    rows.forEach((r, i) => console.log(`${String(i).padStart(2)} ${r.origin.padEnd(10)} ${r.decls.join(' | ')}\n     ${r.selector}`));
    const cs = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(argv.why)});const c=getComputedStyle(e);return JSON.stringify(${JSON.stringify(want)}.reduce((o,k)=>(o[k]=c[k],o),{}),null,1)})()`);
    console.log('最终计算值:', cs);
  }
}

/* --tap='SEL' 用真手指（只发 touch）点一个选择器，配合 --shots=3 连拍，
   用来看"点下去之后屏幕上闪出来的那块是什么"。 */
async function fingerTap(x, y) {
  const t = { x: Math.round(x), y: Math.round(y) };
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [t] }, sessionId);
  await sleep(40);
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, sessionId);
}
if (argv.tap) {
  const box = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(argv.tap)});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  if (!box) console.log('tap 目标不存在:', argv.tap);
  else {
    await fingerTap(box.x, box.y);
    const shots = Number(argv.shots || 3);
    for (let i = 0; i < shots; i++) {
      const png = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
      fs.writeFileSync(OUT.replace(/\.png$/, '') + `-t${i}.png`, Buffer.from(png.data, 'base64'));
      const who = await ev(`(()=>{const e=document.elementFromPoint(innerWidth/2,innerHeight/2);if(!e)return null;var s=e.tagName.toLowerCase()+(e.id?"#"+e.id:"")+(typeof e.className==="string"&&e.className?"."+e.className.trim().split(/\s+/)[0]:"");var r=e.getBoundingClientRect();var c=getComputedStyle(e);return JSON.stringify({el:s,z:c.zIndex,pos:c.position,box:[Math.round(r.width),Math.round(r.height)],bg:c.backgroundColor})})()`);
      console.log(`t${i} 视口中央:`, who);
      await sleep(Number(argv.shotDelay || 300));
    }
    process.exit(0);
  }
}

const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
console.log('shot -> ' + OUT);
process.exit(0);
