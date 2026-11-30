/* The Lead sheets page: import and refresh copies of leadsheets.dk sheets.
 */
// "+" imports read-only copies of leadsheets.dk sheets, where sheets are made and edited.
const importModal = document.getElementById('import-modal');
const importList = document.getElementById('import-list');
const importStatus = document.getElementById('import-status');
const importSearch = document.getElementById('import-search');
const importOk = document.getElementById('import-ok');
const IMPORT_KEY = 'leadsheets-import-errors';

function checkedIds() {
  return [...importList.querySelectorAll('.import-card.is-picked')].map(card => card.dataset.id);
}
function updateImportButton() {
  const n = checkedIds().length;
  importOk.disabled = n === 0;
  importOk.textContent = n ? `Import (${n})` : 'Import';
}

async function openImport(prefill = '') {
  importList.textContent = '';
  importSearch.value = '';
  importSearch.hidden = true;
  importStatus.textContent = 'Loading…';
  importStatus.hidden = false;
  updateImportButton();
  importModal.hidden = false;
  let sheets;
  try {
    const resp = await fetch('/leadsheets/available');
    if (!resp.ok) throw new Error(await resp.text());
    sheets = await resp.json();
  } catch (err) {
    importStatus.textContent = err.message || "Couldn't reach leadsheets.dk.";
    return;
  }
  if (!sheets.length) {
    importStatus.textContent = 'Every sheet on leadsheets.dk is already here.';
    return;
  }
  importStatus.hidden = true;
  importSearch.hidden = false;
  for (const sheet of sheets) {
    const li = document.createElement('li');
    li.dataset.search = `${sheet.title} ${sheet.artist}`.toLowerCase();
    // A card per sheet; clicking it picks it (highlighted) or unpicks it.
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'import-card';
    card.dataset.id = sheet.id;
    card.setAttribute('aria-pressed', 'false');
    const title = document.createElement('span');
    title.className = 'import-card__title';
    title.textContent = sheet.title;
    card.appendChild(title);
    if (sheet.artist) {
      const artist = document.createElement('span');
      artist.className = 'import-card__artist';
      artist.textContent = sheet.artist;
      card.appendChild(artist);
    }
    card.addEventListener('click', () => {
      const picked = card.classList.toggle('is-picked');
      card.setAttribute('aria-pressed', String(picked));
      updateImportButton();
    });
    li.appendChild(card);
    importList.appendChild(li);
  }
  importSearch.value = prefill;
  filterImport();
  importSearch.focus();
}

function filterImport() {
  const terms = importSearch.value.toLowerCase().split(/\s+/).filter(Boolean);
  for (const li of importList.children) li.hidden = !terms.every(t => li.dataset.search.includes(t));
}
importSearch.addEventListener('input', filterImport);

document.getElementById('import-btn').addEventListener('click', () => openImport());
// A song without a sheet opens the picker already searching for it.
document.querySelectorAll('.leadsheet-card__find').forEach(btn => {
  btn.addEventListener('click', () => openImport(btn.dataset.title));
});

importOk.addEventListener('click', async () => {
  const ids = checkedIds();
  if (!ids.length) return;
  importOk.disabled = true;
  importOk.textContent = 'Importing…';
  const resp = await fetch('/leadsheets/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  if (!resp.ok) { UI.toast(`Couldn't import: ${await resp.text()}`, true); updateImportButton(); return; }
  const result = await resp.json();
  if (result.errors.length) {
    sessionStorage.setItem(IMPORT_KEY, "Couldn't import: " + result.errors.map(e => `${e.id} (${e.error})`).join(' · '));
  }
  location.reload();
});

// The circle-arrow brings every imported sheet up to date with
// leadsheets.dk. Success shows a "Sheets updated" toast (after the reload
// when anything changed); sheets that are gone or failed are listed below.
const refreshBtn = document.getElementById('refresh-btn');
const refreshStatus = document.getElementById('refresh-status');
const REFRESH_KEY = 'leadsheets-refresh-result';
const lastResult = sessionStorage.getItem(REFRESH_KEY);
if (lastResult !== null) {
  sessionStorage.removeItem(REFRESH_KEY);
  UI.toast('Sheets updated');
  refreshStatus.textContent = lastResult;
}
// Sheets an import couldn't bring in, shown after its reload.
const importErrors = sessionStorage.getItem(IMPORT_KEY);
if (importErrors !== null) {
  sessionStorage.removeItem(IMPORT_KEY);
  refreshStatus.textContent = importErrors;
}
refreshBtn.addEventListener('click', async () => {
  if (refreshBtn.classList.contains('is-busy')) return;
  refreshBtn.classList.add('is-busy');
  refreshStatus.textContent = '';
  try {
    const resp = await fetch('/leadsheets/refresh', { method: 'POST' });
    if (!resp.ok) throw new Error(await resp.text());
    const result = await resp.json();
    const parts = [];
    if (result.gone.length) parts.push(`no longer on leadsheets.dk: ${result.gone.join(', ')}`);
    if (result.errors.length) parts.push(`couldn't update: ${result.errors.map(e => e.title).join(', ')}`);
    const message = parts.join(' · ');
    if (result.updated.length) { sessionStorage.setItem(REFRESH_KEY, message); location.reload(); return; }
    UI.toast('Sheets updated');
    refreshStatus.textContent = message;
  } catch (err) {
    refreshStatus.textContent = err.message || "Couldn't reach leadsheets.dk.";
  }
  refreshBtn.classList.remove('is-busy');
});
