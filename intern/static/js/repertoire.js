/* The Repertoire page: the song table, saved row by row as it's edited.
 */
const body = document.getElementById('repertoire-body');
const saveStatus = document.getElementById('save-status');
const songCount = document.getElementById('song-count');

function updateCount() {
  const n = body.querySelectorAll('tr').length;
  songCount.textContent = `${n} song${n === 1 ? '' : 's'}`;
}

function setStatus(text, isError) {
  saveStatus.textContent = text;
  saveStatus.classList.toggle('save-status--error', !!isError);
}

const ROW_FIELDS = ['cover', 'title', 'artist', 'year', 'key', 'signe', 'jonas', 'duet', 'indstilling'];
const SELECT_FIELDS = ['key', 'signe', 'jonas', 'duet'];
const OFFSET_FIELDS = ['signe', 'jonas', 'duet'];

// Key and transposition cells are dropdowns (see static/keys.js); an
// offset's labels show the resulting key, so they follow the row's key.
function fillSelectCell(td, field, value, key) {
  const select = field === 'key'
    ? Keys.makeKeySelect(value)
    : Keys.makeOffsetSelect(Keys.parseOffset(value), key);
  select.dataset.field = field;
  select.disabled = !!window.READ_ONLY;
  td.textContent = '';
  td.appendChild(select);
  if (field === 'key' && 'fromSheet' in td.dataset) lockKey(select);
}

// A song with a lead sheet takes the sheet's key, so it can't be picked here.
function lockKey(select) {
  select.disabled = true;
  select.classList.add('key-from-sheet');
  select.title = 'From the lead sheet';
}

function refreshOffsetLabels(row) {
  const key = row.querySelector('[data-field="key"]').value;
  OFFSET_FIELDS.forEach(f => Keys.fillOffsetSelect(row.querySelector(`[data-field="${f}"]`), key));
}

body.querySelectorAll('tr').forEach(row => {
  const key = row.querySelector('td[data-select="key"]').dataset.value;
  row.querySelectorAll('td[data-select]').forEach(td => fillSelectCell(td, td.dataset.select, td.dataset.value, key));
});

// A cover from iTunes at the size it's shown here (28px, on sharp screens
// too) instead of the stored 600px. The same as small_cover() in web.py. The
// row keeps the full address.
function smallCover(url) {
  if (!/^https:\/\/[^/]+\.mzstatic\.com\//.test(url)) return url;
  return url.replace(/\/\d+x\d+(b[bf]\.[^/]*)$/, '/88x88$1');
}

function updateCoverPreview(input) {
  const td = input.closest('td');
  const img = td.querySelector('.cover-preview');
  const empty = td.querySelector('.cover-preview-empty');
  const url = input.value.trim();
  img.src = smallCover(url);
  img.hidden = !url;
  empty.hidden = !!url;
}

function currentFields(row) {
  const fields = {};
  ROW_FIELDS.forEach(f => {
    const input = row.querySelector(`[data-field="${f}"]`);
    fields[f] = input ? input.value : '';
  });
  // A song added on this page: the cover the server found for it isn't sent
  // back. Sent covers count as picked by hand, and this one was looked up by
  // title alone if the artist was typed afterwards. Left out, the server
  // looks again when the title or artist changes.
  if (fields.cover === row.dataset.foundCover) delete fields.cover;
  return fields;
}

// Show the cover the server found for a song added on this page, unless one
// was picked by hand in the meantime.
function showFoundCover(row, cover) {
  const input = row.querySelector('.cover-url');
  if (input.value !== (row.dataset.foundCover || '')) return;
  row.dataset.foundCover = cover;
  input.value = cover;
  updateCoverPreview(input);
}

// What each row holds on the server, so its saver only sends real changes.
function setBaseline(row) {
  row.dataset.baseline = JSON.stringify(currentFields(row));
}

body.querySelectorAll('tr').forEach(setBaseline);

body.addEventListener('input', e => {
  const field = e.target.dataset.field;
  if (!field) return;
  const row = e.target.closest('tr');
  if (field === 'cover') updateCoverPreview(e.target);
  if (field === 'key') refreshOffsetLabels(row);
  if (!row.dataset.id) return; // not created yet; commit() sends it
  if (e.target.tagName === 'SELECT') saverFor(row).save();
  else saverFor(row).schedule();
});

let sortField = 'title';
let sortDir = 1;

function rowValue(row, field) {
  return row.querySelector(`input[data-field="${field}"]`).value.trim();
}

function updateSortArrows() {
  document.querySelectorAll('th.sortable').forEach(th => {
    const arrow = th.querySelector('.sort-arrow');
    arrow.textContent = th.dataset.field === sortField ? (sortDir === 1 ? ' ▲' : ' ▼') : '';
  });
}

function applySort() {
  const rows = [...body.children];
  rows.sort((a, b) => {
    const va = rowValue(a, sortField);
    const vb = rowValue(b, sortField);
    if (!va && !vb) return 0;
    if (!va) return 1;
    if (!vb) return -1;
    if (sortField === 'year') return (parseInt(va, 10) - parseInt(vb, 10)) * sortDir;
    return va.localeCompare(vb, 'da', { sensitivity: 'base' }) * sortDir;
  });
  rows.forEach(row => body.appendChild(row));
  updateSortArrows();
}

document.querySelectorAll('th.sortable').forEach(th => {
  th.addEventListener('click', () => {
    const field = th.dataset.field;
    sortDir = sortField === field ? -sortDir : 1;
    sortField = field;
    applySort();
  });
});

updateSortArrows();

document.getElementById('add-song').addEventListener('click', () => {
  const tr = document.createElement('tr');
  ROW_FIELDS.forEach(field => {
    const td = document.createElement('td');
    if (field === 'cover') {
      td.className = 'cover-cell';
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'cover-edit';
      editBtn.setAttribute('aria-label', 'Edit cover image');
      const img = document.createElement('img');
      img.className = 'cover-preview';
      img.alt = '';
      img.hidden = true;
      const empty = document.createElement('span');
      empty.className = 'cover-preview-empty';
      empty.innerHTML = '&#9834;';
      editBtn.append(img, empty);
      td.appendChild(editBtn);
      const input = document.createElement('input');
      input.type = 'hidden';
      input.className = 'cover-url';
      input.dataset.field = field;
      td.appendChild(input);
      tr.appendChild(td);
      return;
    }
    if (SELECT_FIELDS.includes(field)) {
      fillSelectCell(td, field, '', '');
      tr.appendChild(td);
      return;
    }
    const input = document.createElement('input');
    input.type = 'text';
    input.dataset.field = field;
    td.appendChild(input);
    tr.appendChild(td);
  });
  const actionsTd = document.createElement('td');
  actionsTd.className = 'actions';
  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'row-delete';
  delBtn.innerHTML = '&times;';
  delBtn.title = 'Remove from the repertoire';
  delBtn.setAttribute('aria-label', 'Remove from the repertoire');
  actionsTd.appendChild(delBtn);
  tr.appendChild(actionsTd);
  body.appendChild(tr);

  const titleInput = tr.querySelector('input[data-field="title"]');
  titleInput.focus();

  let committed = false;
  async function commit() {
    if (committed) return;
    committed = true;
    const title = titleInput.value.trim();
    if (!title) {
      tr.remove();
      return;
    }
    const fields = currentFields(tr);
    const resp = await fetch('/repertoire', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fields),
    });
    if (!resp.ok) {
      UI.toast(`Couldn't add the song: ${await resp.text()}`, true);
      committed = false;
      return;
    }
    const song = await resp.json();
    tr.dataset.id = song.id;
    showFoundCover(tr, song.cover);
    if (song.key_from_sheet) {
      const keySelect = tr.querySelector('[data-field="key"]');
      fields.key = keySelect.value = song.key;
      lockKey(keySelect);
      refreshOffsetLabels(tr);
    }
    // What the server has, which is not the whole row if more was typed
    // while the song was being added.
    const typed = currentFields(tr);
    tr.dataset.baseline = JSON.stringify(Object.fromEntries(Object.keys(typed).map(f => [f, fields[f]])));
    // Sorting moves the row, which takes the cursor out of its field.
    const field = document.activeElement;
    applySort();
    if (tr.contains(field)) field.focus();
    updateCount();
    saverFor(tr).save(); // does nothing if nothing more was typed
  }

  titleInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); titleInput.blur(); }
  });
  titleInput.addEventListener('blur', commit);
});

const modal = document.getElementById('confirm-modal');
let pendingDeleteRow = null;

function closeModal() {
  modal.hidden = true;
  pendingDeleteRow = null;
}

body.addEventListener('click', e => {
  if (!e.target.classList.contains('row-delete')) return;
  pendingDeleteRow = e.target.closest('tr');
  const title = pendingDeleteRow.querySelector('input[data-field="title"]').value.trim();
  document.getElementById('confirm-text').textContent = `Remove "${title || 'Untitled'}"?`;
  modal.hidden = false;
});

modal.addEventListener('modal:closed', () => { pendingDeleteRow = null; });

document.getElementById('confirm-ok').addEventListener('click', async () => {
  const row = pendingDeleteRow;
  if (!row) return;
  closeModal();
  const resp = await fetch(`/repertoire/${row.dataset.id}/delete`, { method: 'POST' });
  if (resp.ok) {
    if (savers.has(row)) savers.get(row).cancel();
    savers.delete(row);
    rowStates.delete(row);
    row.remove();
    updateCount();
  } else {
    UI.toast(`Couldn't remove the song: ${await resp.text()}`, true);
  }
});

const coverModal = document.getElementById('cover-modal');
const coverModalInput = document.getElementById('cover-modal-input');
let coverModalRow = null;

function closeCoverModal() {
  coverModal.hidden = true;
  coverModalRow = null;
}

function saveCoverModal() {
  if (!coverModalRow) return;
  const hidden = coverModalRow.querySelector('input.cover-url');
  hidden.value = coverModalInput.value.trim();
  updateCoverPreview(hidden);
  if (coverModalRow.dataset.id) saverFor(coverModalRow).save();
  closeCoverModal();
}

body.addEventListener('click', e => {
  const btn = e.target.closest('.cover-edit');
  if (!btn || btn.disabled) return;
  coverModalRow = btn.closest('tr');
  coverModalInput.value = coverModalRow.querySelector('input.cover-url').value;
  coverModal.hidden = false;
  coverModalInput.focus();
});

coverModal.addEventListener('modal:closed', () => { coverModalRow = null; });

document.getElementById('cover-modal-save').addEventListener('click', saveCoverModal);

coverModalInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); saveCoverModal(); }
});

/* ---------- Autosave ---------- */
// Each row saves on its own (UI.autosave): typing waits a moment,
// dropdowns and the cover save straight away. One status line covers
// them all: a row's error until that row saves, else "Saving…" while any
// row is, else "Saved".
const savers = new Map();
const rowStates = new Map(); // row -> 'saving' | 'saved' | its error

function showRowStates() {
  const states = [...rowStates.values()];
  const error = states.find(st => st !== 'saving' && st !== 'saved');
  if (error) setStatus(error, true);
  else if (states.includes('saving')) setStatus('Saving…');
  else setStatus('Saved');
}

function saverFor(row) {
  if (!savers.has(row)) {
    savers.set(row, UI.autosave({
      snapshot: () => JSON.stringify(currentFields(row)),
      initial: row.dataset.baseline,
      send: (body, { keepalive }) => fetch(`/repertoire/${row.dataset.id}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive,
      }),
      saved: async (resp, body) => {
        row.dataset.baseline = body;
        if ('foundCover' in row.dataset) showFoundCover(row, (await resp.json()).cover);
      },
      status: (text, isError) => {
        rowStates.set(row, isError ? text : text === 'Saved' ? 'saved' : 'saving');
        showRowStates();
      },
    }));
  }
  return savers.get(row);
}
