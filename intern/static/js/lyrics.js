/* The Lyrics page: import lyrics from the band's Google Doc.
 */
// Import: read the band's Google Doc, check each song's match, import.
const importModal = document.getElementById('import-modal');
const importUrl = document.getElementById('import-url');
const importStatus = document.getElementById('import-status');
const importList = document.getElementById('import-list');
const importAllRow = document.getElementById('import-all-row');
const importAll = document.getElementById('import-all');
const importOk = document.getElementById('import-ok');
const readBtn = document.getElementById('import-read-btn');
let rows = [];

document.getElementById('import-btn').addEventListener('click', () => {
  importModal.hidden = false;
  importUrl.focus();
});

function songSelect(choices, current) {
  const select = document.createElement('select');
  select.className = 'lyrics-import-song';
  select.setAttribute('aria-label', 'Song');
  select.appendChild(new Option('Not connected', ''));
  for (const [label, songs, value] of [
    ['New songs', choices.new_songs, s => `new:${s.title}`],
    ['Repertoire', choices.repertoire, s => `rep:${s.id}`],
  ]) {
    if (!songs.length) continue;
    const group = document.createElement('optgroup');
    group.label = label;
    for (const song of songs) {
      const option = new Option(song.sheet_id ? `${song.title} (has lyrics)` : song.title, value(song));
      option.disabled = Boolean(song.sheet_id);
      group.appendChild(option);
    }
    select.appendChild(group);
  }
  select.value = current;
  return select;
}

// Checked rows; a song picked by two rows is flagged on the later one.
function refreshRows() {
  const seen = new Set();
  let picked = 0;
  for (const row of rows) {
    const option = row.select.selectedOptions[0];
    const taken = Boolean(row.song.existing) || Boolean(option && option.disabled);
    let note = '';
    if (row.song.existing) note = `Already imported as "${row.song.existing}"`;
    else if (taken) note = 'Already has lyrics';
    else if (row.check.checked && row.select.value && seen.has(row.select.value)) note = 'Same song as a row above';
    else if (!row.select.value) note = 'Imports as not connected';
    if (row.check.checked && row.select.value && !taken) seen.add(row.select.value);
    row.check.disabled = taken;
    if (taken) row.check.checked = false;
    row.note.textContent = note;
    row.li.classList.toggle('is-warning', note === 'Same song as a row above');
    row.li.classList.toggle('is-done', taken);
    if (row.check.checked) picked++;
  }
  importOk.disabled = picked === 0;
  importOk.textContent = picked ? `Import (${picked})` : 'Import';
  const enabled = rows.filter(r => !r.check.disabled);
  importAll.checked = enabled.length > 0 && enabled.every(r => r.check.checked);
}

document.getElementById('import-read').addEventListener('submit', async e => {
  e.preventDefault();
  readBtn.disabled = true;
  importStatus.hidden = false;
  importStatus.textContent = 'Reading the doc…';
  importList.hidden = true;
  importAllRow.hidden = true;
  importList.textContent = '';
  rows = [];
  refreshRows();
  try {
    const resp = await fetch('/lyrics/import/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doc_url: importUrl.value }),
    });
    if (!resp.ok) throw new Error(await resp.text());
    const { songs, choices } = await resp.json();
    if (!songs.length) throw new Error('No songs found. Each song should start with a big heading.');
    for (const song of songs) {
      const li = document.createElement('li');
      li.className = 'lyrics-import-row';
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = true;
      check.setAttribute('aria-label', `Import ${song.heading}`);
      const info = document.createElement('div');
      info.className = 'lyrics-import-info';
      const heading = document.createElement('div');
      heading.className = 'lyrics-import-heading';
      heading.textContent = song.heading;
      const meta = document.createElement('div');
      meta.className = 'lyrics-import-meta';
      const lines = song.blocks.filter(b => b.type === 'line' && b.runs.length).length;
      meta.textContent = [song.key && `Key ${song.key}`, `${lines} lines`].filter(Boolean).join(' · ');
      info.append(heading, meta);
      const current = song.repertoire_id ? `rep:${song.repertoire_id}` : song.new_song ? `new:${song.new_song}` : '';
      const select = songSelect(choices, current);
      const note = document.createElement('div');
      note.className = 'lyrics-import-note';
      li.append(check, info, select, note);
      importList.appendChild(li);
      const row = { song, li, check, select, note };
      rows.push(row);
      check.addEventListener('change', refreshRows);
      select.addEventListener('change', refreshRows);
    }
    importStatus.textContent = `${songs.length} songs in the doc. Check the song each one belongs to.`;
    importList.hidden = false;
    importAllRow.hidden = false;
    refreshRows();
  } catch (err) {
    importStatus.textContent = err.message || "Couldn't read the doc.";
  }
  readBtn.disabled = false;
});

importAll.addEventListener('change', () => {
  rows.forEach(r => { if (!r.check.disabled) r.check.checked = importAll.checked; });
  refreshRows();
});

const RESULT_KEY = 'lyrics-import-result';
importOk.addEventListener('click', async () => {
  const songs = rows.filter(r => r.check.checked).map(r => {
    const value = r.select.value;
    return {
      title: r.song.title,
      key: r.song.key,
      blocks: r.song.blocks,
      repertoire_id: value.startsWith('rep:') ? value.slice(4) : null,
      new_song: value.startsWith('new:') ? value.slice(4) : null,
    };
  });
  if (!songs.length) return;
  importOk.disabled = true;
  importOk.textContent = 'Importing…';
  try {
    const resp = await fetch('/lyrics/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ songs }),
    });
    if (!resp.ok) throw new Error(await resp.text());
    const result = await resp.json();
    sessionStorage.setItem(RESULT_KEY, JSON.stringify(result));
    location.reload();
  } catch (err) {
    importStatus.textContent = err.message || "Couldn't import.";
    refreshRows();
  }
});

// After the reload: how it went.
let lastImport = null;
try { lastImport = JSON.parse(sessionStorage.getItem(RESULT_KEY)); } catch (err) { /* none */ }
if (lastImport) {
  sessionStorage.removeItem(RESULT_KEY);
  const n = lastImport.created.length;
  UI.toast(`Imported ${n} song${n === 1 ? '' : 's'}`);
  if (lastImport.errors.length) {
    document.getElementById('import-result').textContent =
      "Couldn't import: " + lastImport.errors.map(e => `${e.title} (${e.error})`).join(' · ');
  }
}
