// Compares the computed style of every element on each page between two
// copies of the app (BASE, and OLD_BASE running another git revision; see
// run.sh styles). For changes that shouldn't look different: any element
// whose style differs is listed.
import { BASE, fixtures, openBrowser, reporter, sleep } from './lib.mjs';

const OLD_BASE = process.env.OLD_BASE || 'http://localhost:10079';
const PROPS = ['display', 'position', 'width', 'height', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'color', 'background-color', 'background-image',
  'border-top-color', 'border-top-width', 'border-top-style', 'border-bottom-color', 'border-bottom-width',
  'border-left-color', 'border-top-left-radius', 'border-top-right-radius', 'font-family', 'font-size', 'font-weight',
  'letter-spacing', 'line-height', 'text-align', 'text-transform', 'box-shadow', 'opacity', 'table-layout',
  'min-width', 'gap', 'justify-content', 'align-items', 'grid-template-columns'];
const gig = fixtures.gig && `/gigs/${fixtures.gig}`;
const pages = ['/gigs', '/gigs/new', gig, gig && `${gig}/setlist`, '/repertoire', '/leadsheets', '/lyrics', '/gallery',
  fixtures.sheet && `/leadsheets/${fixtures.sheet}`, fixtures.lyrics && `/lyrics/${fixtures.lyrics}`].filter(Boolean);

const b = await openBrowser();
const t = reporter('styles');

async function styles(base) {
  await b.send('Network.enable');
  await b.send('Network.clearBrowserCookies');
  await b.go(`${base}/login`, 800);
  await b.ev(`document.querySelector('input[name=password]').value = 'dev'; document.querySelector('form').submit()`);
  await sleep(1200);
  const out = {};
  for (const path of pages) {
    // Twice: a lead sheet is drawn once, measuring its text in the music
    // fonts, so they must be cached before the load that's measured.
    await b.go(base + path, 800);
    await b.go(base + path, 1500);
    out[path] = await b.ev(`document.fonts.ready.then(() => [...document.body.querySelectorAll('*')].map(el => {
      const cs = getComputedStyle(el);
      return [el.tagName, ...${JSON.stringify(PROPS)}.map(k => cs.getPropertyValue(k))];
    }))`);
  }
  return out;
}

const before = await styles(OLD_BASE);
const after = await styles(BASE);
for (const path of pages) {
  const a = before[path];
  const c = after[path];
  // Elements are matched in page order; with an element added or removed,
  // the ones before it still compare.
  const n = Math.min(a.length, c.length);
  const diffs = [];
  for (let i = 0; i < n; i++) {
    if (a[i][0] !== c[i][0]) { diffs.push(`#${i}: ${a[i][0]} became ${c[i][0]} (an element added or removed here; later ones not compared)`); break; }
    const changed = PROPS.filter((k, j) => a[i][j + 1] !== c[i][j + 1]).map(k => `${k}: ${a[i][PROPS.indexOf(k) + 1]} -> ${c[i][PROPS.indexOf(k) + 1]}`);
    if (changed.length) diffs.push(`#${i} ${a[i][0]}: ${changed.join('; ')}`);
  }
  if (a.length !== c.length && !diffs.some(d => d.includes('became'))) diffs.push(`${a.length} elements before, ${c.length} now (at the end)`);
  t.check(`${path}: ${a.length} elements styled the same`, diffs.length === 0);
  diffs.slice(0, 5).forEach(d => console.log(`  ${d}`));
  if (diffs.length > 5) console.log(`  … ${diffs.length - 5} more`);
}
t.finish();
b.close();
