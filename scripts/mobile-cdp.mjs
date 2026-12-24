/*
 * Shared helpers for the mobile CDP scripts (mobile-shot / mobile-tap-audit).
 *
 * The scripts target the current React UI (web/frontend): `.login-page`
 * before auth, `.app-shell` + `#app-sidebar` + `.menu-btn` after. The old
 * injected mobile chrome (`window.CSAMobile`, `#m-tabbar`, `#login-overlay`)
 * no longer exists; pointing these scripts at an old build must fail loudly
 * instead of reporting a fake pass on an empty shell.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Locate a Chrome/Chromium binary: $CHROME_PATH, system paths, Playwright cache. */
export function findChrome() {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv) {
    if (fs.existsSync(fromEnv)) return fromEnv;
    throw new Error(`CHROME_PATH=${fromEnv} does not exist`);
  }
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium', '/usr/bin/chromium-browser'
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const entry of fs.readdirSync(cache).sort().reverse()) {
      for (const rel of [
        'chrome-linux64/chrome', 'chrome-linux/chrome',
        'chrome-headless-shell-linux64/chrome-headless-shell',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium'
      ]) {
        const candidate = path.join(cache, entry, rel);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  } catch { /* no playwright cache */ }
  return null;
}

/** In-page probe distinguishing the current React UI from the old shell. */
export const NEW_UI_PROBE = `(()=>({
  loginPage: !!document.querySelector('.login-page'),
  appShell: !!document.querySelector('.app-shell'),
  sidebar: !!document.querySelector('#app-sidebar'),
  menuBtn: !!document.querySelector('.menu-btn'),
  oldChrome: !!window.CSAMobile || !!document.querySelector('#m-tabbar, #login-overlay'),
  title: document.title
}))()`;

export function isNewUi(probe) {
  return !!probe && (probe.loginPage || probe.appShell);
}

export function incompatibleMessage(probe, base) {
  return `INCOMPATIBLE UI at ${base}: expected the current React UI `
    + `(.login-page or .app-shell), got ${JSON.stringify(probe)}. `
    + 'This looks like an old build (injected mobile chrome) or the wrong '
    + 'service; refusing to report a fake pass. Rebuild the frontend '
    + '(npm --prefix web/frontend run build) and point --base at it.';
}

/**
 * Fill the React login form. Controlled inputs need the native value
 * setter + input event, otherwise React state never sees the values.
 * Returns an expression evaluating to true when the form was found.
 */
export function loginExpression(user, pass) {
  return `(()=>{const u=document.getElementById('login-username'),`
    + `p=document.getElementById('login-password');`
    + `if(!u||!p) return false;`
    + `const set=(el,v)=>{const d=Object.getOwnPropertyDescriptor(`
    + `window.HTMLInputElement.prototype,'value');d.set.call(el,v);`
    + `el.dispatchEvent(new Event('input',{bubbles:true}));`
    + `el.dispatchEvent(new Event('change',{bubbles:true}));};`
    + `set(u,${JSON.stringify(user)});set(p,${JSON.stringify(pass)});`
    + `const f=u.closest('form');if(f)f.requestSubmit();return !!f;})()`;
}
