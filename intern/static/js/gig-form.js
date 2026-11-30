/* A gig's page: date and start time pickers, autosave, and the lead
 * sheets PDF (built in a hidden frame by the gig's lead sheets page).
 */
/* ---------- Date picker ---------- */
(function () {
  const picker = document.getElementById('date-picker');
  const trigger = document.getElementById('date-trigger');
  const display = document.getElementById('date-display');
  const input = document.getElementById('date-input');
  const panel = document.getElementById('date-panel');
  const monthLabel = document.getElementById('date-month');
  const grid = document.getElementById('date-grid');

  const DA_MONTHS = ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli',
    'august', 'september', 'oktober', 'november', 'december'];

  function parseISO(value) {
    if (!value) return null;
    const [y, m, d] = value.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function toISO(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatDisplay(date) {
    return `${date.getDate()}. ${DA_MONTHS[date.getMonth()]} ${date.getFullYear()}`;
  }

  let selected = parseISO(input.value);
  let viewDate = selected ? new Date(selected.getFullYear(), selected.getMonth(), 1) : new Date();
  viewDate.setDate(1);

  if (selected) {
    display.textContent = formatDisplay(selected);
    display.classList.remove('muted');
  }

  function render() {
    const monthName = DA_MONTHS[viewDate.getMonth()];
    monthLabel.textContent = `${monthName.charAt(0).toUpperCase()}${monthName.slice(1)} ${viewDate.getFullYear()}`;
    grid.innerHTML = '';

    const firstOfMonth = new Date(viewDate.getFullYear(), viewDate.getMonth(), 1);
    const startOffset = (firstOfMonth.getDay() + 6) % 7; // Monday-first
    const daysInMonth = new Date(viewDate.getFullYear(), viewDate.getMonth() + 1, 0).getDate();
    const today = new Date();

    for (let i = 0; i < startOffset; i++) {
      grid.appendChild(document.createElement('span'));
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const cellDate = new Date(viewDate.getFullYear(), viewDate.getMonth(), day);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = day;
      btn.className = 'date-picker__day';
      if (selected && toISO(cellDate) === toISO(selected)) btn.classList.add('is-selected');
      if (toISO(cellDate) === toISO(today)) btn.classList.add('is-today');
      btn.addEventListener('click', () => {
        selected = cellDate;
        input.value = toISO(cellDate);
        display.textContent = formatDisplay(cellDate);
        display.classList.remove('muted');
        panel.hidden = true;
        picker.classList.remove('open');
        render();
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      grid.appendChild(btn);
    }
  }

  render();

  trigger.addEventListener('click', () => {
    const opening = panel.hidden;
    panel.hidden = !opening;
    picker.classList.toggle('open', opening);
  });

  document.getElementById('date-prev').addEventListener('click', () => {
    viewDate.setMonth(viewDate.getMonth() - 1);
    render();
  });
  document.getElementById('date-next').addEventListener('click', () => {
    viewDate.setMonth(viewDate.getMonth() + 1);
    render();
  });

  document.addEventListener('click', e => {
    if (!picker.contains(e.target)) {
      panel.hidden = true;
      picker.classList.remove('open');
    }
  });
})();

/* ---------- Start time (typed, or picked from a quarter-hour list) ---------- */
(function () {
  const field = document.getElementById('time-field');
  const text = document.getElementById('time-text');
  const input = document.getElementById('time-input');
  const toggle = document.getElementById('time-toggle');
  const panel = document.getElementById('time-panel');
  const list = document.getElementById('time-list');

  for (let h = 0; h < 24; h++) {
    for (let m = 0; m < 60; m += 15) {
      const t = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'time-field__row';
      row.dataset.time = t;
      row.textContent = t;
      list.appendChild(row);
    }
  }

  // "20:00", "20.00", "2000" and "930" all work; '' clears; null is invalid.
  function parse(raw) {
    const s = raw.trim();
    if (!s) return '';
    const m = s.match(/^([0-2]?\d)[:.]([0-5]\d)$/) || s.match(/^(\d{1,2})(\d{2})$/);
    if (!m) return null;
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    if (h > 23 || min > 59) return null;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }

  // The hidden input is what the form saves, so half-typed text never is.
  function commit(value) {
    text.value = value;
    if (value === input.value) return;
    input.value = value;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setOpen(open) {
    panel.hidden = !open;
    field.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
    if (!open) return;
    let target = null;
    panel.querySelectorAll('.time-field__row').forEach(row => {
      const on = row.dataset.time === input.value;
      row.classList.toggle('is-selected', on);
      if (on && row.dataset.time) target = row;
    });
    // Centre the chosen time, or the evening when none is set.
    target = target || list.querySelector('[data-time="18:00"]');
    list.scrollTop = target.offsetTop - (list.clientHeight - target.offsetHeight) / 2;
  }

  text.addEventListener('blur', () => {
    const parsed = parse(text.value);
    commit(parsed === null ? input.value : parsed);
  });
  text.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); text.blur(); }
  });
  toggle.addEventListener('click', () => setOpen(panel.hidden));
  panel.addEventListener('click', e => {
    const row = e.target.closest('.time-field__row');
    if (!row) return;
    e.preventDefault();
    commit(row.dataset.time);
    setOpen(false);
  });
  document.addEventListener('click', e => {
    if (!field.contains(e.target)) setOpen(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !panel.hidden) { setOpen(false); toggle.focus(); }
  });
})();

/* ---------- Autosave (stays on the page; never navigates) ---------- */
const gigForm = document.getElementById('gig-form');
const deleteBtn = document.getElementById('delete-gig');
const lyricsLink = document.getElementById('lyrics-link');
const liveLink = document.getElementById('live-link');
const leadsheetsLink = document.getElementById('leadsheets-link');
const leadsheetsWrap = document.getElementById('leadsheets-wrap');
const leadsheetsMenu = document.getElementById('leadsheets-menu');
const editSetlistLink = document.getElementById('edit-setlist-link');
let currentId = GIG_ID;

function activateEditMode(id) {
  currentId = id;
  history.replaceState(null, '', `/gigs/${id}`);
  deleteBtn.hidden = false;
  lyricsLink.hidden = false;
  lyricsLink.href = `/gigs/${id}/lyrics`;
  liveLink.hidden = false;
  liveLink.href = `/gigs/${id}/live`;
  leadsheetsWrap.hidden = false;
  leadsheetsLink.href = `/gigs/${id}/leadsheets`;
  editSetlistLink.hidden = false;
  editSetlistLink.href = `/gigs/${id}/setlist`;
}

const saveStatus = document.getElementById('save-status');
const dateInput = document.getElementById('date-input');

function setStatus(text, isError) {
  saveStatus.textContent = text;
  saveStatus.classList.toggle('save-status--error', !!isError);
}

// A new gig is created by its first save (once it has a date); later
// saves go to its id. A save on leaving needs the id, so it waits for that.
const formBody = () => new URLSearchParams(new FormData(gigForm)).toString();
const saver = UI.autosave({
  snapshot: formBody,
  initial: currentId ? formBody() : null,
  blocked: () => !dateInput.value && 'Pick a date to save',
  send: (body, { keepalive }) => fetch(currentId ? `/gigs/${currentId}` : '/gigs', {
    method: 'POST', body: new URLSearchParams(body), keepalive,
  }),
  saved: async resp => { if (!currentId) activateEditMode((await resp.json()).id); },
  canLeaveSave: () => Boolean(currentId),
  status: setStatus,
});

gigForm.addEventListener('input', saver.schedule);
gigForm.addEventListener('change', saver.save);
gigForm.addEventListener('submit', e => { e.preventDefault(); saver.save(); });

/* ---------- Lead sheets PDF (stays on the page) ---------- */
// The sheets can only be drawn by the lead sheet editor's script, so the
// gig's lead-sheets page runs in a hidden frame, reports its progress here
// and hands back the finished PDF, which we download.
const bundleModal = document.getElementById('bundle-modal');
const bundleText = document.getElementById('bundle-modal-text');
const bundleBar = document.getElementById('bundle-modal-bar');
let bundleFrame = null;

function endBundle() {
  bundleModal.hidden = true;
  if (bundleFrame) { bundleFrame.remove(); bundleFrame = null; }
}
// Closing the progress box (×, Esc, outside) stops making the PDF.
bundleModal.addEventListener('modal:closed', endBundle);

function setLeadsheetsMenu(open) {
  leadsheetsMenu.hidden = !open;
  leadsheetsLink.setAttribute('aria-expanded', String(open));
}

leadsheetsLink.addEventListener('click', e => {
  e.preventDefault();
  setLeadsheetsMenu(leadsheetsMenu.hidden);
});
document.addEventListener('click', e => {
  if (!leadsheetsWrap.contains(e.target)) setLeadsheetsMenu(false);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') setLeadsheetsMenu(false);
});

function startBundle(query) {
  if (bundleFrame || !currentId) return;
  bundleText.textContent = 'Preparing lead sheets…';
  bundleBar.style.width = '0%';
  bundleModal.hidden = false;
  bundleFrame = document.createElement('iframe');
  bundleFrame.className = 'bundle-frame';
  bundleFrame.setAttribute('aria-hidden', 'true');
  bundleFrame.src = `/gigs/${currentId}/leadsheets?${query}`;
  document.body.appendChild(bundleFrame);
}

leadsheetsMenu.addEventListener('click', e => {
  const item = e.target.closest('[data-mode]');
  if (!item) return;
  setLeadsheetsMenu(false);
  startBundle(`mode=${item.dataset.mode}`);
});

/* Custom: pick songs, then original or transposed keys. Each song is
   sung (and transposed) as the gig has it. */
const customModal = document.getElementById('custom-modal');
const customBtn = document.getElementById('leadsheets-custom');
if (!customModal) {
  customBtn.hidden = true;
} else {
  const customList = document.getElementById('custom-list');
  const rows = [...customList.querySelectorAll('.custom-row')];
  const boxes = rows.map(row => row.querySelector('input[type="checkbox"]'));
  const modeBtns = [...customModal.querySelectorAll('[data-custom-mode]')];

  // Each opening starts with nothing picked.
  function resetCustom() {
    boxes.forEach(box => { box.checked = false; });
    syncCustom();
  }

  function syncCustom() {
    const picked = boxes.filter(box => box.checked).length;
    rows.forEach((row, i) => row.classList.toggle('is-off', !boxes[i].checked));
    modeBtns.forEach(btn => { btn.disabled = picked === 0; });
  }

  const closeCustom = () => { customModal.hidden = true; };

  customBtn.addEventListener('click', () => {
    setLeadsheetsMenu(false);
    resetCustom();
    customModal.hidden = false;
  });
  customList.addEventListener('change', syncCustom);
  modeBtns.forEach(btn => btn.addEventListener('click', () => {
    const picks = rows
      .filter((row, i) => boxes[i].checked)
      .map(row => `${row.dataset.index}.${row.dataset.singer}`)
      .join(',');
    closeCustom();
    startBundle(`mode=${btn.dataset.customMode}&picks=${encodeURIComponent(picks)}`);
  }));
}

window.addEventListener('message', e => {
  if (!bundleFrame || e.source !== bundleFrame.contentWindow || e.origin !== location.origin) return;
  const msg = e.data || {};
  if (msg.type === 'progress') {
    bundleText.textContent = `Preparing lead sheets… ${msg.done}/${msg.total}`;
    bundleBar.style.width = `${msg.total ? (msg.done / msg.total) * 100 : 100}%`;
  } else if (msg.type === 'done') {
    bundleBar.style.width = '100%';
    UI.download(msg.file);
    endBundle();
  } else if (msg.type === 'error') {
    endBundle();
    UI.toast(`Couldn't make the lead sheets PDF: ${msg.message}`, true);
  }
});

const modal = document.getElementById('confirm-modal');
deleteBtn.addEventListener('click', () => { modal.hidden = false; });
document.getElementById('confirm-ok').addEventListener('click', async () => {
  modal.hidden = true;
  const resp = await fetch(`/gigs/${currentId}/delete`, { method: 'POST' });
  if (resp.ok) location.href = '/gigs';
  else UI.toast(`Couldn't delete the gig: ${await resp.text()}`, true);
});
