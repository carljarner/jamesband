// Every modal opens, and closes on its x (Cancel on delete confirmations),
// on Escape and on a click outside it (static/js/ui.js).
import { fixtures, openBrowser, reporter, sleep } from './lib.mjs';

const b = await openBrowser();
const t = reporter('modals');
await b.login();
const hidden = sel => b.ev(`document.querySelector(${JSON.stringify(sel)}).hidden`);
const gig = fixtures.gig && `/gigs/${fixtures.gig}`;

// [page, how to open it, the modal, name]
const cases = [
  ['/gigs', `document.getElementById('subscribe-open').click()`, '#subscribe-modal', 'calendar subscription'],
  [gig, `document.getElementById('delete-gig').click()`, '#confirm-modal', 'delete gig'],
  [gig, `document.getElementById('leadsheets-link').click(); document.getElementById('leadsheets-custom').click()`, '#custom-modal', 'custom lead sheets'],
  ['/repertoire', `document.querySelector('.row-delete').click()`, '#confirm-modal', 'remove song'],
  ['/repertoire', `document.querySelector('.cover-edit').click()`, '#cover-modal', 'cover URL'],
  ['/leadsheets', `document.getElementById('import-btn').click()`, '#import-modal', 'lead sheet import'],
  ['/lyrics', `document.getElementById('import-btn').click()`, '#import-modal', 'lyrics import'],
  ['/gallery', `document.querySelector('.preview-slot:not(#clip-slot)').click()`, '#picker-modal', 'background picker'],
  ['/gallery', `document.getElementById('clip-slot').click()`, '#video-modal', 'video clip'],
  ['/gallery', `document.querySelector('.gallery-delete').click()`, '#confirm-modal', 'delete photo'],
];

for (const [path, open, sel, name] of cases) {
  if (!path) { t.skip(`${name} (no gig in the data)`); continue; }
  await b.go(path);
  if ((await b.ev(`(() => { try { ${open}; return true; } catch (e) { return false; } })()`)) !== true) {
    t.skip(`${name} (nothing to open it from in the data)`);
    continue;
  }
  await b.ev(`document.querySelector('${sel}').hidden = true`);
  for (const how of ['x', 'Escape', 'a click outside']) {
    await b.ev(open);
    await sleep(250);
    const opened = (await hidden(sel)) === false;
    if (how === 'x') await b.ev(`document.querySelector('${sel} .modal-close, ${sel} .modal-cancel').click()`);
    if (how === 'Escape') await b.key('Escape');
    if (how === 'a click outside') await b.clickAt(8, 450);
    await sleep(150);
    t.check(`${name}: opens, and closes on ${how === 'x' ? 'its x or Cancel' : how}`, opened && (await hidden(sel)) === true);
  }
  // Delete confirmations have Cancel bottom left and no x; every other modal the x and no Cancel.
  await b.ev(open);
  await sleep(200);
  const layout = await b.ev(`(() => {
    const box = document.querySelector('${sel} .modal-box');
    const r = box.getBoundingClientRect();
    const cancel = [...box.querySelectorAll('button')].find(el => /cancel/i.test(el.textContent));
    return { confirm: box.classList.contains('modal-box--confirm'), x: !!box.querySelector('.modal-close'),
             cancel: !!cancel, cancelLeft: cancel ? cancel.getBoundingClientRect().left - r.left < 40 : null };
  })()`);
  if (layout.confirm) t.check(`${name}: Cancel bottom left, no x`, !layout.x && layout.cancel && layout.cancelLeft, layout);
  else t.check(`${name}: the x, no Cancel`, layout.x && !layout.cancel, layout);
  await b.key('Escape');
}

// A drag that starts inside the box and ends outside doesn't close it.
await b.go('/gigs');
await b.ev(`document.getElementById('subscribe-open').click()`);
await sleep(200);
const box = JSON.parse(await b.ev(`JSON.stringify(document.getElementById('subscribe-url').getBoundingClientRect())`));
await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x + 20, y: box.y + 10, button: 'left', clickCount: 1 });
await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 8, y: 450, button: 'left' });
await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 8, y: 450, button: 'left', clickCount: 1 });
await sleep(200);
t.check('a drag from inside the box to outside keeps it open', (await hidden('#subscribe-modal')) === false);

// Two modals stacked: Escape closes only the top one.
await b.go('/gallery');
if (await b.ev(`!!document.getElementById('clip-slot').dataset.itemId`)) {
  await b.ev(`document.getElementById('clip-slot').click()`);
  await sleep(200);
  await b.ev(`document.getElementById('video-remove').click()`);
  await sleep(200);
  await b.key('Escape');
  t.check('Escape on stacked modals closes only the top one',
    (await hidden('#confirm-modal')) === true && (await hidden('#video-modal')) === false);
} else {
  t.skip('stacked modals (no site video in the data)');
}

// Closing the "Preparing lead sheets" box stops making the PDF.
if (gig) {
  await b.go(gig);
  const after = await b.ev(`(() => {
    document.getElementById('leadsheets-link').click();
    document.querySelector('[data-mode=original]').click();
    const started = !document.getElementById('bundle-modal').hidden && !!document.querySelector('.bundle-frame');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return started && document.getElementById('bundle-modal').hidden && !document.querySelector('.bundle-frame');
  })()`);
  t.check('Escape on "Preparing lead sheets" stops building the PDF', after === true);
}

t.finish(b.errors);
b.close();
