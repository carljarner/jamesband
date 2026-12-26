// Every page loads without a JS error and its script runs; the library
// search; and the view only (guest) login.
import { fixtures, openBrowser, reporter, sleep } from './lib.mjs';

const b = await openBrowser();
const t = reporter('pages');
await b.login();
const gig = fixtures.gig && `/gigs/${fixtures.gig}`;

// [page, a check that its script ran]
const pages = [
  ['/gigs', `!!document.getElementById('subscribe-open')`],
  ['/gigs/new', `!!document.querySelector('#date-grid .date-picker__day')`],
  [gig, `document.getElementById('save-status') !== null && !!document.querySelector('#date-grid .date-picker__day')`],
  [gig && `${gig}/setlist`, `document.getElementById('title-header').textContent.startsWith('Title')`],
  [gig && `${gig}/live`, `!!document.querySelector('.live__placeholder, .live__sheet svg')`],
  [gig && `${gig}/leadsheets`, `document.getElementById('bundle-status').textContent.length > 0`],
  ['/repertoire', `!!document.querySelector('#repertoire-body select')`],
  ['/leadsheets', `!!document.getElementById('library-search')`],
  [fixtures.sheet && `/leadsheets/${fixtures.sheet}`, `!!document.querySelector('#sheet-svg *')`],
  ['/lyrics', `!!document.getElementById('library-search')`],
  [fixtures.lyrics && `/lyrics/${fixtures.lyrics}`, `document.getElementById('lyrics-body').textContent.length > 0`],
  ['/lyrics/new', `!!document.getElementById('lyrics-body')`],
  ['/gallery', `!!window.UI && !!document.getElementById('upload-card')`],
];
for (const [path, ran] of pages) {
  if (!path) continue;
  await b.go(path, 1800);
  t.check(`${path} loads and its script runs`, (await b.ev(ran)) === true);
}

// The editor copied from leadsheets.dk (scripts/sync-leadsheets.sh) fits the
// pages it's used on: only the sheet, Transpose, Song and Links show, and the
// gig PDF gets made.
if (fixtures.sheet) {
  await b.go(`/leadsheets/${fixtures.sheet}`, 1500);
  t.check('a lead sheet is drawn, with its title', (await b.ev(`!!document.querySelector('#sheet-svg .page-title-text')`)) === true);
  const boxes = await b.ev(`[...document.querySelectorAll('.editor-layout .eb-head-title')].filter(e => e.getClientRects().length).map(e => e.textContent).join()`);
  t.check('a lead sheet has the Transpose, Song and Links boxes and no editing tools', boxes === 'Transpose,Song,Links', boxes);
  t.check('no fields or save button over a lead sheet', (await b.ev(`document.querySelector('.sheet-fields').getClientRects().length`)) === 0);
  const twice = await b.ev(`{ const ids = [...document.querySelectorAll('[id]')].map(e => e.id); ids.filter((id, i) => ids.indexOf(id) !== i).join() }`);
  t.check("the editor's ids don't clash with the page's own", twice === '', twice);
}
if (gig) {
  await b.go(`${gig}/leadsheets?mode=setlist`, 500);
  let status = '';
  for (let i = 0; i < 40 && !/ready|Couldn't/.test(status); i++) {
    await sleep(500);
    status = await b.ev(`document.getElementById('bundle-status').textContent`);
  }
  t.check("the gig's lead sheets become a PDF", / ready\.$/.test(status), status);
}

// Covers show at the size they're drawn, but the row keeps the full address:
// it's what a save sends back.
await b.go('/repertoire');
const covers = await b.ev(`[...document.querySelectorAll('#repertoire-body tr')].map(row =>
  ({ shown: row.querySelector('.cover-preview').getAttribute('src'), kept: row.querySelector('.cover-url').value }))
  .filter(c => /\\.mzstatic\\.com\\/.*\\/\\d+x\\d+b[bf]\\./.test(c.kept))`);
if (covers.length) {
  t.check('covers from iTunes are loaded small', covers.every(c => /\/88x88b[bf]\.\w+$/.test(c.shown)), covers[0]);
  t.check('the stored cover address is the full one', covers.every(c => !c.kept.includes('/88x88')), covers[0]);
} else {
  t.skip('small covers (no covers from iTunes in the data)');
}

// The library search hides what doesn't match, and shows it all again.
for (const path of ['/leadsheets', '/lyrics']) {
  await b.go(path);
  const search = value => b.ev(`{ const s = document.getElementById('library-search'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('input')); }`);
  await search('zzzz-no-match');
  t.check(`${path}: a search with no match hides every card`,
    (await b.ev(`[...document.querySelectorAll('.library-card')].every(c => c.hidden) && !document.getElementById('library-search-empty').hidden`)) === true);
  await search('');
  t.check(`${path}: clearing the search shows the cards again`,
    (await b.ev(`[...document.querySelectorAll('.library-card')].some(c => !c.hidden)`)) === true);
}

// View only: every page shows, but nothing can be changed.
await b.login('sub');
await b.go('/gigs');
t.check('guest login lands on Gigs, read only', (await b.ev(`location.pathname === '/gigs' && document.body.classList.contains('read-only')`)) === true);
if (gig) {
  await b.go(`${gig}/setlist`);
  t.check('guest: the setlist editor goes back to the gig', (await b.ev('location.pathname')) === gig);
}
const refused = await b.ev(`fetch('/gigs', { method: 'POST', body: new URLSearchParams({ date: '2030-01-01' }) }).then(r => r.status)`);
t.check('guest: a change is refused', refused === 403, refused);

// Log out, from the top bar, works for a guest too.
t.check('a Log out button is in the top bar', (await b.ev(`!!document.querySelector('.topbar .logout-btn')`)) === true);
await b.ev(`document.querySelector('.logout-btn').click()`);
await new Promise(r => setTimeout(r, 800));
t.check('Log out lands on the login page', (await b.ev('location.pathname')) === '/login');
await b.go('/gigs');
t.check('after logging out, pages ask for the password again', (await b.ev('location.pathname')) === '/login');

t.finish(b.errors);
b.close();
