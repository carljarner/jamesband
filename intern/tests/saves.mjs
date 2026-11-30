// Saving: every page's autosave (UI.autosave), what happens when a save
// fails, lead sheet keys winning over a typed key, and a song title that
// would break out of the page's <script> data. Changes the data, which
// run.sh copies for every run.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtures, openBrowser, reporter, sleep } from './lib.mjs';

const b = await openBrowser();
const t = reporter('saves');
await b.login();
const status = () => b.ev(`document.getElementById('save-status').textContent`);
const lyricsStatus = () => b.ev(`document.getElementById('lyrics-status').textContent`);

// ── Gig: created by its first save once it has a date, then saved to its id.
await b.go('/gigs/new');
await b.ev(`document.querySelector('input[name=venue]').focus()`);
await b.type('Autosave test');
await sleep(900);
t.check('a new gig without a date asks for one', (await status()) === 'Pick a date to save', await status());
await b.ev(`[...document.querySelectorAll('#date-grid .date-picker__day')][14].click()`);
await sleep(900);
const gigPath = await b.ev('location.pathname');
const gigId = gigPath.split('/').pop();
t.check('picking a date creates the gig', /^\/gigs\/[0-9a-f]{8}$/.test(gigPath) && (await status()) === 'Saved', [gigPath, await status()]);
await b.ev(`document.querySelector('input[name=lineup]').focus()`);
await b.type('Signe, Jonas');
await sleep(1000);
t.check('an edit saves to the gig', (await status()) === 'Saved', await status());
// A change still waiting when the page is left is sent on the way out.
await b.ev(`document.querySelector('textarea[name=notes]').focus()`);
await b.type('left in a hurry');
await b.go('/gigs', 500);
await b.go(gigPath);
const kept = await b.ev(`['venue', 'lineup', 'notes'].map(n => document.querySelector('[name=' + n + ']').value).join('|')`);
t.check('the gig keeps every field, the last one saved on leaving', kept === 'Autosave test|Signe, Jonas|left in a hurry', kept);
const created = await b.ev(`fetch('/gigs').then(r => r.text()).then(html => (html.match(/Autosave test/g) || []).length)`);
t.check('the gig was created only once', created === 1, created);

// ── Setlist editor: adding a song and changing its singer both save.
await b.go(`${gigPath}/setlist`);
await b.ev(`document.querySelector('#repertoire-list .pick-list__choice').click()`);
await sleep(400);
t.check('adding a song to the setlist saves', (await status()) === 'Saved', await status());
await b.ev(`document.querySelector('#setlist-body .singer-btn:nth-child(2)').click()`);
await sleep(400);
await b.go(`${gigPath}/setlist`);
const row = await b.ev(`document.querySelectorAll('#setlist-body tr').length + '|' + document.querySelector('#setlist-body .singer-btn.is-active').textContent`);
t.check('the setlist keeps the song and its singer', row === '1|Jonas', row);

// ── Repertoire: typing in a cell saves that row.
await b.go('/repertoire');
const songId = await b.ev(`document.querySelector('#repertoire-body tr').dataset.id`);
await b.ev(`document.querySelector('#repertoire-body tr input[data-field=year]').select()`);
await b.type('1999');
await sleep(1300);
t.check('an edited repertoire row saves', (await status()) === 'Saved', await status());
await b.go('/repertoire');
const year = await b.ev(`document.querySelector('#repertoire-body tr[data-id="${songId}"] input[data-field=year]').value`);
t.check('the repertoire keeps the edit', year === '1999', year);

// ── Lyrics: new lyrics are created by the first change, nothing before.
const missingLinks = () => b.ev(`fetch('/lyrics').then(r => r.text()).then(html => [...html.matchAll(/\\/lyrics\\/new\\?song=([^"&]+)/g)].map(m => m[1]))`);
const missing = await missingLinks();
if (missing.length >= 2) {
  await b.go(`/lyrics/new?song=${missing[1]}`);
  await b.go('/lyrics', 500);
  t.check('opening new lyrics without typing stores nothing', (await missingLinks()).length === missing.length);
  await b.go(`/lyrics/new?song=${missing[0]}`);
  await b.ev(`document.getElementById('lyrics-body').focus()`);
  await b.type('Første linje');
  await sleep(1500);
  const path = await b.ev('location.pathname');
  t.check('typing creates the lyrics', path !== '/lyrics/new' && (await lyricsStatus()) === 'Saved', [path, await lyricsStatus()]);
  t.check('that song has lyrics now', (await missingLinks()).length === missing.length - 1);
  await b.go(path);
  t.check('the lyrics are kept', (await b.ev(`document.getElementById('lyrics-body').textContent`)).includes('Første linje'));
} else {
  t.skip('new lyrics (every repertoire song has lyrics in the data)');
}

// ── Failed saves: while `failing`, every POST fails as if the network dropped.
let failing = false;
b.onEvent(msg => {
  if (msg.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = msg.params;
  if (failing && request.method === 'POST') b.send('Fetch.failRequest', { requestId, errorReason: 'ConnectionFailed' });
  else b.send('Fetch.continueRequest', { requestId });
});
await b.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
await b.go(gigPath);
failing = true;
await b.ev(`document.querySelector('input[name=lineup]').focus()`);
await b.type('x');
await sleep(1000);
const failed = await b.ev(`document.getElementById('save-status').textContent + '|' + document.getElementById('save-status').classList.contains('save-status--error')`);
t.check('a failed save shows an error', failed === "Couldn't save.|true", failed);
failing = false;
await b.type('y');
await sleep(1000);
t.check('the next edit saves again', (await status()) === 'Saved', await status());
if (fixtures.lyrics) {
  await b.go(`/lyrics/${fixtures.lyrics}`);
  failing = true;
  await b.ev(`document.getElementById('lyrics-body').focus()`);
  await b.type(' retry');
  await sleep(1500);
  t.check('failed lyrics say they will try again', (await lyricsStatus()) === "Couldn't save. Trying again…", await lyricsStatus());
  failing = false;
  await sleep(5500);
  t.check('the lyrics retry goes through by itself', (await lyricsStatus()) === 'Saved', await lyricsStatus());
}
await b.send('Fetch.disable');

// ── A song with a lead sheet keeps the sheet's key, whatever is sent.
if (fixtures.keyedSong) {
  const wrong = fixtures.sheetKey === 'C' ? 'D' : 'C';
  const repKey = await b.ev(`(async () => {
    const html = await (await fetch('/repertoire')).text();
    const row = new DOMParser().parseFromString(html, 'text/html').querySelector('tr[data-id="${fixtures.keyedSong}"]');
    const fields = {};
    row.querySelectorAll('input[data-field]').forEach(i => { fields[i.dataset.field] = i.value; });
    row.querySelectorAll('td[data-select]').forEach(td => { fields[td.dataset.select] = td.dataset.value; });
    fields.key = '${wrong}';
    await fetch('/repertoire/${fixtures.keyedSong}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) });
    const after = new DOMParser().parseFromString(await (await fetch('/repertoire')).text(), 'text/html');
    return after.querySelector('tr[data-id="${fixtures.keyedSong}"] td[data-select=key]').dataset.value;
  })()`);
  t.check('a repertoire song keeps its lead sheet key', repKey === fixtures.sheetKey, [repKey, fixtures.sheetKey]);
  const songs = [{ type: 'song', title: 'Keyed', key: wrong, singer: 'signe', repertoire_id: fixtures.keyedSong }];
  await b.ev(`fetch('/gigs/${gigId}/setlist', { method: 'POST', body: new URLSearchParams({ songs: ${JSON.stringify(JSON.stringify(songs))} }) })`);
  await b.go(`${gigPath}/setlist`);
  const shown = await b.ev(`initialSongs[0].key`);
  t.check('a setlist row keeps its lead sheet key', shown === fixtures.sheetKey, shown);
} else {
  t.skip('lead sheet keys (no repertoire song has a lead sheet with a key)');
}

// ── A title that would end the page's <script> stays data.
await b.ev(`fetch('/gigs/${gigId}/setlist', { method: 'POST', body: new URLSearchParams({ songs: JSON.stringify([{ type: 'song', title: '</script><b>Evil</b>', singer: 'jonas' }]) }) })`);
await b.go(`${gigPath}/setlist`);
t.check('a title with </script> stays inside the page data',
  (await b.ev(`initialSongs[0].title === '</script><b>Evil</b>' && !document.querySelector('b')`)) === true);

// ── Gallery: a photo uploads; a file that isn't one is refused with a message.
const dir = mkdtempSync(join(tmpdir(), 'jb-test-'));
const png = join(dir, 'pixel.png');
writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
const txt = join(dir, 'notes.txt');
writeFileSync(txt, 'not a photo');
async function upload(file) {
  const { root } = (await b.send('DOM.getDocument')).result;
  const { nodeId } = (await b.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#upload-input' })).result;
  await b.send('DOM.setFileInputFiles', { nodeId, files: [file] });
}
await b.go('/gallery');
const photosBefore = await b.ev(`document.querySelectorAll('.gallery-item').length`);
await upload(png);
await sleep(2500);
t.check('a photo uploads and shows up', (await b.ev(`document.querySelectorAll('.gallery-item').length`)) === photosBefore + 1);
await upload(txt);
await sleep(1500);
const refusedText = await b.ev(`(document.querySelector('.toast.toast--error:not([hidden])') || {}).textContent || ''`);
t.check('a file that isn\'t a photo is refused with a message', refusedText.length > 0 && (await b.ev(`document.querySelectorAll('.gallery-item').length`)) === photosBefore + 1, refusedText);

// ── Deleting the test gig: confirmed, it's gone and the page is back on Gigs.
await b.go(gigPath);
await b.ev(`document.getElementById('delete-gig').click()`);
await sleep(200);
await b.ev(`document.getElementById('confirm-ok').click()`);
await sleep(1500);
const deleted = await b.ev(`location.pathname + '|' + (document.body.innerHTML.includes('Autosave test') ? 'still listed' : 'gone')`);
t.check('deleting a gig goes back to Gigs, without it', deleted === '/gigs|gone', deleted);

t.finish(b.errors);
b.close();
