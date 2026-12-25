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

// A page the browser fetched when the mouse was over its tab, before an
// edit, isn't shown after it.
await b.go(gigPath);
const tab = await b.ev(`(() => { const r = document.querySelector('.page-tabs__tab[href="/gigs"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...tab });
await sleep(900);
await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 700, y: 600 });
await b.ev(`document.querySelector('input[name=venue]').select()`);
await b.type('Autosave test renamed');
await sleep(1000);
await b.ev(`document.querySelector('.page-tabs__tab[href="/gigs"]').click()`);
await sleep(1000);
t.check('a tab fetched before an edit shows the edit', (await b.ev(`location.pathname === '/gigs' && document.body.innerHTML.includes('Autosave test renamed')`)) === true);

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

// ── Repertoire: a new song keeps what's typed while it's being added, and the
// cover the server finds for it. The server is played by the page here, a slow
// one, so no covers are looked up for real.
await b.go('/repertoire');
await b.ev(`{
  window.sent = [];
  const cover = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
  const real = window.fetch;
  window.fetch = async (url, opts = {}) => {
    if (!/^\\/repertoire(\\/newsong1)?$/.test(url) || opts.method !== 'POST') return real(url, opts);
    const fields = JSON.parse(opts.body);
    window.sent.push(fields);
    await new Promise(r => setTimeout(r, 400));
    const answer = url === '/repertoire' ? { ...fields, id: 'newsong1', cover, key_from_sheet: false } : { cover };
    return new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } });
  };
  document.getElementById('add-song').click();
}`);
await b.type('A new song');
await b.ev(`document.activeElement.closest('tr').querySelector('input[data-field=artist]').focus()`);
await b.type('Qui');
await sleep(600);
await b.type('ck');
await sleep(1300);
const newSong = await b.ev(`{
  const row = document.querySelector('#repertoire-body tr[data-id=newsong1]');
  ({ sent: sent.length, last: sent[sent.length - 1], shown: !row.querySelector('.cover-preview').hidden, status: document.getElementById('save-status').textContent });
}`);
t.check('a new song keeps what is typed while it is being added', newSong.last.artist === 'Quick' && newSong.status === 'Saved', newSong);
t.check('a new song shows the cover the server found, and never sends it back', newSong.shown && newSong.sent > 1 && !('cover' in newSong.last), newSong);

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

// ── Lyrics column break: Cmd+Enter starts the right column at the caret's
// line, only one of them, saved; again there removes it, as does Backspace.
if (fixtures.lyrics) {
  const cmdEnter = async () => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await b.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 4 });
    }
    await sleep(150);
  };
  // The caret at the start of the editor's nth line.
  const caretAt = n => b.ev(`(() => {
    const body = document.getElementById('lyrics-body');
    body.focus();
    const line = [...body.children].filter(el => el.tagName !== 'HR')[${n}];
    getSelection().collapse(line, 0);
    return line.textContent;
  })()`);
  // The text of the line after the break, whether it's in the right column,
  // and how many breaks there are.
  const breakState = () => b.ev(`(() => {
    const body = document.getElementById('lyrics-body');
    const hrs = body.querySelectorAll('hr');
    const next = hrs[0] && hrs[0].nextElementSibling;
    const box = body.getBoundingClientRect();
    return { count: hrs.length, next: next ? next.textContent : null,
             right: next ? next.getBoundingClientRect().left > box.left + box.width / 2 : false };
  })()`);
  const savedBreaks = () => b.ev(`fetch('/lyrics/${fixtures.lyrics}').then(r => r.text()).then(html =>
    JSON.parse(html.match(/const initialDoc = (.*);/)[1]).blocks.map((bl, i) => bl.type === 'break' ? i : -1).filter(i => i >= 0))`);

  await b.go(`/lyrics/${fixtures.lyrics}`);
  const third = await caretAt(3);
  await cmdEnter();
  let state = await breakState();
  t.check('Cmd+Enter puts a column break before the line', state.count === 1 && state.next === third, state);
  t.check('the line after the break starts the right column', state.right, state);
  await sleep(1500);
  t.check('the column break saves', (await lyricsStatus()) === 'Saved' && (await savedBreaks()).length === 1, await savedBreaks());
  await b.go(`/lyrics/${fixtures.lyrics}`);
  state = await breakState();
  t.check('the column break is kept', state.count === 1 && state.next === third && state.right, state);

  const fifth = await caretAt(5);
  await cmdEnter();
  state = await breakState();
  t.check('Cmd+Enter elsewhere moves the break', state.count === 1 && state.next === fifth, state);
  await caretAt(5);
  await cmdEnter();
  state = await breakState();
  t.check('Cmd+Enter where the break is removes it', state.count === 0, state);

  await caretAt(4);
  await cmdEnter();
  const lines = await b.ev(`document.getElementById('lyrics-body').querySelectorAll(':scope > :not(hr)').length`);
  for (const type of ['rawKeyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  await sleep(150);
  state = await breakState();
  const linesAfter = await b.ev(`document.getElementById('lyrics-body').querySelectorAll(':scope > :not(hr)').length`);
  t.check('Backspace after the break removes just the break', state.count === 0 && lines === linesAfter, [state, lines, linesAfter]);

  // Split mid line: the rest of the line starts the right column.
  await b.ev(`(() => {
    const body = document.getElementById('lyrics-body');
    body.textContent = '';
    for (const text of ['One', 'Two three']) { const d = document.createElement('div'); d.textContent = text; body.appendChild(d); }
    body.focus();
    getSelection().collapse(body.children[1].firstChild, 4);
  })()`);
  await cmdEnter();
  const split = await b.ev(`[...document.getElementById('lyrics-body').children].map(el => el.tagName === 'HR' ? '|' : el.textContent).join(',')`);
  t.check('Cmd+Enter mid line splits it there', split === 'One,Two ,|,three', split);
  await sleep(1500);
  const pdf = await b.ev(`fetch('/lyrics/${fixtures.lyrics}/pdf').then(r => r.status + ' ' + r.headers.get('content-type'))`);
  t.check('lyrics with a column break make a PDF', pdf === '200 application/pdf', pdf);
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
t.check('and its small copy loads', (await b.ev(`[...document.querySelectorAll('.gallery-item img')].every(i => i.src.includes('/gallery/thumb/')) &&
  Promise.all([...document.querySelectorAll('.gallery-item img')].map(i => { i.loading = 'eager'; return i.decode(); })).then(() => true, () => false)`)) === true);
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
