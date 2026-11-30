// What the browser tests share: a headless Chrome tab driven over the
// DevTools protocol, logging in, and PASS/FAIL reporting. run.sh starts
// the app and Chrome and passes the addresses and the data the tests use
// (a gig, a lead sheet, ...) in environment variables.

export const BASE = process.env.BASE || 'http://localhost:10077';
const CHROME = process.env.CHROME_DEBUG || 'http://localhost:9333';

export const fixtures = {
  gig: process.env.GIG || '',              // the gig with the most songs
  sheet: process.env.SHEET || '',          // a lead sheet
  lyrics: process.env.LYRICS || '',        // lyrics
  keyedSong: process.env.KEYED_SONG || '', // a repertoire song whose lead sheet has a key
  sheetKey: process.env.SHEET_KEY || '',   // that key
};

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function openBrowser() {
  const tabs = await (await fetch(`${CHROME}/json`)).json();
  const ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));
  let id = 0;
  const pending = new Map();
  const errors = [];
  const listeners = [];
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.push(d.exception?.description || d.text);
    }
    listeners.forEach(fn => fn(msg));
  });
  const send = (method, params = {}) => new Promise(r => {
    const i = ++id;
    pending.set(i, r);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');

  const b = {
    send,
    errors,
    onEvent: fn => listeners.push(fn),
    // The value of a JS expression in the page (awaited if it's a promise).
    async ev(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      return r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description;
    },
    async go(path, wait = 1200) {
      await send('Page.navigate', { url: path.startsWith('http') ? path : BASE + path });
      await sleep(wait);
    },
    async key(k) {
      const code = k === 'Escape' ? 27 : 0;
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: code });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code });
      await sleep(150);
    },
    // Types into whatever has focus.
    type: text => send('Input.insertText', { text }),
    async clickAt(x, y) {
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
      await sleep(200);
    },
    async login(password = 'dev') {
      await send('Network.enable');
      await send('Network.clearBrowserCookies');
      await b.go('/login', 800);
      await b.ev(`document.querySelector('input[name=password]').value = ${JSON.stringify(password)}; document.querySelector('form').submit()`);
      await sleep(1200);
    },
    close: () => ws.close(),
  };
  return b;
}

// PASS / FAIL / SKIP lines, a summary, and a failing exit code if anything failed.
export function reporter(name) {
  let passed = 0;
  let failed = 0;
  return {
    check(label, ok, got) {
      if (ok) passed++; else failed++;
      console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok || got === undefined ? '' : `  (got ${JSON.stringify(got)})`}`);
    },
    skip(label) { console.log(`SKIP ${label}`); },
    finish(errors = []) {
      if (errors.length) {
        failed++;
        console.log('FAIL JS errors on the pages:');
        errors.forEach(e => console.log(`  ${e.split('\n')[0]}`));
      }
      console.log(`${name}: ${passed} passed, ${failed} failed`);
      if (failed) process.exitCode = 1;
    },
  };
}
