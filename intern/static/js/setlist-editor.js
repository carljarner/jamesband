/* A gig's setlist editor: pick songs from the repertoire and new songs,
 * order them, mark pauses, and autosave.
 */
// A song with a lead sheet takes the sheet's key, so it can't be picked
// here. Rows are matched to sheets the way the gig's lead sheet PDF does
// (song_links.row_finder): by repertoire song, else by title.
function sheetKeyFor(song) {
  if (song.type === 'break') return '';
  if (song.repertoire_id) return sheetKeys.by_song[song.repertoire_id] || '';
  return sheetKeys.by_title[String(song.title || '').trim().toLowerCase()] || '';
}

/* ---------- Collapsible top boxes ----------
   Clicking any box's title row opens or closes all three together. They
   start collapsed, except on a brand new gig (empty setlist) where you
   need them to build the list. */
const startCollapsed = initialSongs.length > 0;
const topBoxes = [...document.querySelectorAll('.top-box[data-box]')];
let boxesCollapsed = startCollapsed;
function applyCollapsed(collapsed) {
  boxesCollapsed = collapsed;
  topBoxes.forEach((box) => {
    const header = box.querySelector('.top-box__header--toggle');
    box.classList.toggle('is-collapsed', collapsed);
    header.setAttribute('aria-expanded', String(!collapsed));
    header.title = collapsed ? 'Expand' : 'Collapse';
  });
}
const toggleBoxes = () => applyCollapsed(!boxesCollapsed);
applyCollapsed(startCollapsed);
topBoxes.forEach((box) => {
  const header = box.querySelector('.top-box__header--toggle');
  header.addEventListener('click', (e) => {
    if (e.target.closest('input')) return; // the Repertoire search lives in the row
    toggleBoxes();
  });
  header.addEventListener('keydown', (e) => {
    if (e.target !== header || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    toggleBoxes();
  });
});

/* ---------- Lyrics ----------
   The setlist's songs that have no lyrics yet (on the Lyrics page), each
   a link to write them. Rows are matched to lyrics the way the gig's
   lyrics PDF does (song_links.row_finder): by repertoire song, else by
   title. */
const missingLyricsList = document.getElementById('missing-lyrics-list');
const missingLyricsStatus = document.getElementById('missing-lyrics-status');

function hasLyrics(song) {
  if (song.repertoire_id) return Boolean(lyricsIndex.by_song[song.repertoire_id]);
  return Boolean(lyricsIndex.by_title[song.title.trim().toLowerCase()]);
}

function renderMissingLyrics() {
  const seen = new Set();
  const missing = songs.filter(s => {
    if (s.type !== 'song' || !s.title.trim() || hasLyrics(s)) return false;
    const id = s.repertoire_id || s.title.trim().toLowerCase();
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const total = songs.filter(s => s.type === 'song' && s.title.trim()).length;
  missingLyricsStatus.textContent = !total ? 'No songs yet.'
    : missing.length ? `${missing.length} of ${total} song${total === 1 ? '' : 's'} without lyrics:`
    : 'All songs have lyrics.';
  missingLyricsList.replaceChildren(...missing.map(s => {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = s.repertoire_id
      ? `/lyrics/new?song=${encodeURIComponent(s.repertoire_id)}`
      : `/lyrics/new?new_song=${encodeURIComponent(s.title.trim())}`;
    a.target = '_blank';
    a.title = 'Write the lyrics';
    a.textContent = s.title;
    li.appendChild(a);
    return li;
  }));
}

/* ---------- Setlist builder ---------- */
const repertoireListEl = document.getElementById('repertoire-list');
const newSongListEl = document.getElementById('new-song-list');
const tbody = document.getElementById('setlist-body');
const dropTail = document.getElementById('setlist-drop-tail');
const titleHeader = document.getElementById('title-header');

let saver = null; // set once the initial render is done (see Autosave)

let uidCounter = 0;
function nextUid() { return 'row-' + (uidCounter++); }

function blankSong(overrides) {
  return Object.assign({
    title: '', artist: '', year: '', key: '',
    signe: null, jonas: null, duet: null, indstilling: '',
    singer: 'signe', repertoire_id: null, type: 'song',
  }, overrides);
}

const BREAK_DRAG_ID = '__new_break__';
function blankBreak() {
  return blankSong({ uid: nextUid(), type: 'break' });
}

let songs = initialSongs.map(s => blankSong(Object.assign({ uid: nextUid() }, s)));

function chosenRepertoireIds() {
  return new Set(songs.filter(s => s.repertoire_id).map(s => s.repertoire_id));
}

// Whoever sang it at the latest earlier gig. A song never sung before:
// duet transposition (if noted) wins; else whichever of Signe/Jonas has
// one; if both (or neither) have one, Signe is the tie-break default.
function pickDefaultSinger(song) {
  const last = (song.repertoire_id && lastSingers.by_song[song.repertoire_id])
    || lastSingers.by_title[String(song.title || '').trim().toLowerCase()];
  if (last) return last;
  if (song.duet != null) return 'duet';
  const hasSigne = song.signe != null;
  const hasJonas = song.jonas != null;
  if (hasJonas && !hasSigne) return 'jonas';
  return 'signe';
}

function addRepertoireSong(song) {
  const entry = blankSong({
    uid: nextUid(),
    title: song.title, artist: song.artist, year: song.year, key: song.key,
    signe: song.signe, jonas: song.jonas, duet: song.duet, indstilling: song.indstilling,
    repertoire_id: song.id,
  });
  entry.singer = pickDefaultSinger(entry);
  songs.push(entry);
  renderAll();
}

function addBlankCustomSong() {
  const song = blankSong({ uid: nextUid() });
  songs.push(song);
  renderAll();

  const row = tbody.querySelector(`tr[data-uid="${song.uid}"]`);
  const titleInput = row && row.children[1].querySelector('input');
  if (!titleInput) return;
  titleInput.focus();
  titleInput.addEventListener('blur', () => {
    if (!song.title.trim()) removeSong(song.uid);
  }, { once: true });
}

function removeSong(uid) {
  songs = songs.filter(s => s.uid !== uid);
  renderAll();
}

const repertoireSearchInput = document.getElementById('repertoire-search');
let repertoireSearchTerm = '';
// The song the search field's Tab / arrow keys have moved to, as its
// place among the songs that can still be chosen; Enter adds it.
// Typing a search moves it to the first match.
let activeIndex = -1;

function renderRepertoireList() {
  const chosenIds = chosenRepertoireIds();
  repertoireListEl.innerHTML = '';
  repertoireSongs
    .filter(song => {
      if (!repertoireSearchTerm) return true;
      const haystack = `${song.title} ${song.artist}`.toLowerCase();
      return haystack.includes(repertoireSearchTerm);
    })
    .forEach(song => {
      const isChosen = chosenIds.has(song.id);
      const li = document.createElement('li');
      li.textContent = song.title;
      li.classList.toggle('is-selected', isChosen);
      if (!isChosen) {
        li.classList.add('pick-list__choice');
        li.addEventListener('click', () => chooseRepertoireSong(song));
        li.choose = () => chooseRepertoireSong(song);
      }
      repertoireListEl.appendChild(li);
    });
  showActive();
}

const choices = () => [...repertoireListEl.querySelectorAll('.pick-list__choice')];
function showActive() {
  const items = choices();
  if (activeIndex >= items.length) activeIndex = items.length - 1;
  items.forEach((li, i) => li.classList.toggle('is-active', i === activeIndex));
  if (items[activeIndex]) items[activeIndex].scrollIntoView({ block: 'nearest' });
}

repertoireSearchInput.addEventListener('input', () => {
  repertoireSearchTerm = repertoireSearchInput.value.trim().toLowerCase();
  activeIndex = repertoireSearchTerm ? 0 : -1;
  renderRepertoireList();
});
repertoireSearchInput.addEventListener('keydown', e => {
  const items = choices();
  const back = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey);
  const forward = e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey);
  if ((back || forward) && items.length) {
    e.preventDefault();
    if (activeIndex < 0) activeIndex = forward ? 0 : items.length - 1;
    else activeIndex = (activeIndex + (forward ? 1 : -1) + items.length) % items.length;
    showActive();
  } else if (e.key === 'Enter') {
    // Never let Enter submit the setlist form from the search field.
    e.preventDefault();
    if (items[activeIndex]) items[activeIndex].choose();
  }
});

// Choosing a song clears the search and leaves the cursor in it, ready
// for the next one.
function chooseRepertoireSong(song) {
  repertoireSearchInput.value = '';
  repertoireSearchTerm = '';
  activeIndex = -1;
  addRepertoireSong(song);
  repertoireSearchInput.focus();
}

// New songs (not in the repertoire) on any upcoming setlist, plus the ones
// typed into this one. Those already here are ticked; clicking another
// copies it onto this setlist.
const foldTitle = t => String(t || '').trim().toLowerCase();

function addNewSong(song) {
  const entry = blankSong({
    uid: nextUid(),
    title: song.title, artist: song.artist || '', year: song.year || '', key: song.key || '',
    signe: song.signe ?? null, jonas: song.jonas ?? null, duet: song.duet ?? null,
    indstilling: song.indstilling || '',
  });
  entry.singer = pickDefaultSinger(entry);
  songs.push(entry);
  renderAll();
}

function renderNewSongList() {
  newSongListEl.innerHTML = '';
  const here = songs.filter(s => !s.repertoire_id && s.type !== 'break' && s.title.trim());
  const hereTitles = new Set(songs.filter(s => s.type !== 'break').map(s => foldTitle(s.title)));
  const listed = new Set();
  const entries = [];
  [...here, ...upcomingNewSongs].forEach(song => {
    const folded = foldTitle(song.title);
    if (!folded || listed.has(folded)) return;
    listed.add(folded);
    entries.push(song);
  });
  entries.forEach(song => {
    const li = document.createElement('li');
    li.textContent = song.title;
    if (hereTitles.has(foldTitle(song.title))) {
      li.classList.add('is-selected');
    } else {
      li.classList.add('pick-list__choice');
      li.addEventListener('click', () => addNewSong(song));
    }
    newSongListEl.appendChild(li);
  });
}

const SINGER_NAMES = { signe: 'Signe', jonas: 'Jonas', duet: 'Duet' };

function makeInputCell(song, field) {
  const td = document.createElement('td');
  const input = document.createElement('input');
  input.type = 'text';
  input.value = song[field];
  input.addEventListener('input', () => {
    song[field] = input.value;
    if (field === 'title') renderNewSongList();
    saver.schedule();
  });
  // A retitled song may now match a lead sheet, which sets its key.
  if (field === 'title') {
    input.addEventListener('change', () => {
      const key = sheetKeyFor(song);
      if (key && key !== song.key) { song.key = key; renderTable(); }
    });
  }
  td.appendChild(input);
  return td;
}

function makeSingerCell(song) {
  const td = document.createElement('td');
  const wrap = document.createElement('div');
  wrap.className = 'singer-toggle';
  ['signe', 'jonas', 'duet'].forEach(key => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = SINGER_NAMES[key];
    btn.className = 'singer-btn' + (song.singer === key ? ' is-active' : '');
    btn.addEventListener('click', () => {
      song.singer = key;
      renderTable();
    });
    wrap.appendChild(btn);
  });
  td.appendChild(wrap);
  return td;
}

// Key and transposition are dropdowns (see static/keys.js). The
// transposition shown is the chosen singer's, labelled with the key it
// lands on, so changing the key re-renders the row's labels.
function makeKeyCell(song) {
  const td = document.createElement('td');
  const fromSheet = sheetKeyFor(song);
  if (fromSheet) song.key = fromSheet;
  const select = Keys.makeKeySelect(song.key);
  if (fromSheet) {
    select.disabled = true;
    select.classList.add('key-from-sheet');
    select.title = 'From the lead sheet';
  }
  select.addEventListener('change', () => {
    song.key = select.value;
    renderTable();
  });
  td.appendChild(select);
  return td;
}

function makeTransposedCell(song) {
  const td = document.createElement('td');
  const select = Keys.makeOffsetSelect(song[song.singer], song.key);
  select.addEventListener('change', () => {
    song[song.singer] = Keys.parseOffset(select.value);
    saver.save();
  });
  td.appendChild(select);
  return td;
}

function wireRowDrag(row, handle, song) {
  handle.addEventListener('dragstart', e => {
    dragId = song.uid;
    e.dataTransfer.effectAllowed = 'move';
    const ghost = getDragImageEl();
    ghost.textContent = song.type === 'break' ? 'Pause' : (song.title || '(untitled)');
    e.dataTransfer.setDragImage(ghost, 12, 16);
  });
  handle.addEventListener('dragend', () => row.classList.remove('drop-target'));
  wireDropHighlight(row, () => {
    if (dragId && dragId !== song.uid) moveSong(dragId, song.uid);
  }, { stop: true });
}

function renderTable() {
  const songCount = songs.filter(s => s.type !== 'break').length;
  titleHeader.textContent = `Title (${songCount})`;
  tbody.innerHTML = '';
  songs.forEach(song => {
    const tr = document.createElement('tr');
    tr.dataset.uid = song.uid;

    if (song.type === 'break') {
      tr.className = 'setlist-break-row';
      tr.draggable = true;

      const cell = document.createElement('td');
      cell.className = 'setlist-break-cell';
      cell.colSpan = 9;
      cell.innerHTML = '<span class="setlist-break-cell__bar"></span>' +
        '<button type="button" class="setlist-break-cell__delete" title="Remove pause" aria-label="Remove pause">&times;</button>';
      cell.querySelector('.setlist-break-cell__delete').addEventListener('click', e => {
        e.stopPropagation();
        removeSong(song.uid);
      });
      tr.appendChild(cell);

      wireRowDrag(tr, tr, song);
      tbody.appendChild(tr);
      return;
    }

    const handleTd = document.createElement('td');
    handleTd.className = 'drag-handle';
    handleTd.draggable = true;
    handleTd.textContent = '⋮⋮';
    tr.appendChild(handleTd);

    tr.appendChild(makeInputCell(song, 'title'));
    tr.appendChild(makeInputCell(song, 'artist'));
    tr.appendChild(makeInputCell(song, 'year'));
    tr.appendChild(makeKeyCell(song));
    tr.appendChild(makeSingerCell(song));
    tr.appendChild(makeTransposedCell(song));
    tr.appendChild(makeInputCell(song, 'indstilling'));

    const actionsTd = document.createElement('td');
    actionsTd.className = 'actions';
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'row-delete';
    delBtn.innerHTML = '&times;';
    delBtn.title = 'Remove from the setlist';
    delBtn.setAttribute('aria-label', 'Remove from the setlist');
    delBtn.addEventListener('click', () => removeSong(song.uid));
    actionsTd.appendChild(delBtn);
    tr.appendChild(actionsTd);

    wireRowDrag(tr, handleTd, song);
    tbody.appendChild(tr);
  });
  renderMissingLyrics();
  if (saver) saver.save();
}

function renderAll() {
  renderRepertoireList();
  renderNewSongList();
  renderTable();
}

/* ---------- Drag-to-reorder ---------- */
let dragId = null;

function getDragImageEl() {
  let ghost = document.getElementById('drag-image');
  if (!ghost) {
    ghost = document.createElement('div');
    ghost.id = 'drag-image';
    ghost.className = 'drag-image';
    document.body.appendChild(ghost);
  }
  return ghost;
}

function wireDropHighlight(el, onDrop, { stop = false } = {}) {
  let depth = 0;
  el.addEventListener('dragenter', e => {
    e.preventDefault();
    if (stop) e.stopPropagation();
    depth++;
    el.classList.add('drop-target');
  });
  el.addEventListener('dragover', e => {
    e.preventDefault();
    if (stop) e.stopPropagation();
  });
  el.addEventListener('dragleave', e => {
    if (stop) e.stopPropagation();
    depth = Math.max(0, depth - 1);
    if (depth === 0) el.classList.remove('drop-target');
  });
  el.addEventListener('drop', e => {
    e.preventDefault();
    if (stop) e.stopPropagation();
    depth = 0;
    el.classList.remove('drop-target');
    onDrop();
  });
}

function moveSong(uid, beforeUid) {
  let item;
  if (uid === BREAK_DRAG_ID) {
    item = blankBreak();
  } else {
    const idx = songs.findIndex(s => s.uid === uid);
    if (idx === -1) return;
    [item] = songs.splice(idx, 1);
  }
  const insertIdx = beforeUid ? songs.findIndex(s => s.uid === beforeUid) : -1;
  if (insertIdx === -1) songs.push(item);
  else songs.splice(insertIdx, 0, item);
  renderTable();
}

wireDropHighlight(dropTail, () => {
  if (dragId) moveSong(dragId, null);
}, { stop: true });

const breakSource = document.getElementById('break-source');
breakSource.addEventListener('dragstart', e => {
  dragId = BREAK_DRAG_ID;
  e.dataTransfer.effectAllowed = 'copy';
  const ghost = getDragImageEl();
  ghost.textContent = 'Pause';
  e.dataTransfer.setDragImage(ghost, 12, 16);
});
breakSource.addEventListener('dragend', () => { dragId = null; });

renderAll();

document.getElementById('add-custom-song').addEventListener('click', addBlankCustomSong);

/* ---------- Autosave (stays on the page; never navigates) ---------- */
const setlistForm = document.getElementById('setlist-form');
const saveStatus = document.getElementById('save-status');
const addToRepertoireBtn = document.getElementById('add-to-repertoire');

// Untitled songs (a just-added row nobody has named yet) aren't saved.
function buildSnapshot() {
  return JSON.stringify(songs
    .filter(s => s.type === 'break' || s.title.trim())
    .map(({ uid, ...rest }) => rest));
}

function setStatus(text, isError) {
  saveStatus.textContent = text;
  saveStatus.classList.toggle('save-status--error', !!isError);
}

saver = UI.autosave({
  snapshot: buildSnapshot,
  send: (body, { keepalive }) => fetch(`/gigs/${gigId}/setlist`, {
    method: 'POST', body: new URLSearchParams({ songs: body }), keepalive,
  }),
  status: setStatus,
});

setlistForm.addEventListener('submit', e => { e.preventDefault(); saver.save(); });

addToRepertoireBtn.addEventListener('click', async () => {
  await saver.settled();
  if (!saver.isSaved()) return; // the save failed; the status says why

  setStatus('Adding to repertoire…');

  try {
    const resp = await fetch(`/gigs/${gigId}/setlist/add-to-repertoire`, { method: 'POST' });
    if (!resp.ok) {
      setStatus((await resp.text()) || "Couldn't add to the repertoire.", true);
      return;
    }
    setStatus('Added to repertoire');
    location.reload();
  } catch (err) {
    setStatus("Couldn't add to the repertoire.", true);
  }
});
