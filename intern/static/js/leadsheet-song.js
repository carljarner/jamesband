/* The Song box on a lead sheet's page: which song the sheet is for, a
 * repertoire song or a new song from an upcoming setlist (the gig lead-sheet
 * PDF finds sheets through it). Connected by title automatically; picking one
 * here connects it by hand and saves straight away, and picking the connected
 * song again disconnects it. A song can only have one sheet, so songs another
 * sheet has are greyed out and struck through.
 *
 * The rest of the page is leadsheets.dk's editor (static/vendor/leadsheets/),
 * which this runs after.
 */
(function () {
  function mk(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  const songChoices = songChoicesData;
  const songButton = document.getElementById('sheet-repertoire');
  const songList = document.getElementById('sheet-song-list');
  const repertoireHint = document.getElementById('sheet-repertoire-hint');
  const linkStatus = document.getElementById('sheet-link-status');
  const NEW_PREFIX = 'new:';
  function linkValue() {
    if (initialSheet.repertoire_id) return initialSheet.repertoire_id;
    if (initialSheet.new_song) return NEW_PREFIX + initialSheet.new_song;
    return '';
  }
  function choiceFor(value) {
    if (!value) return null;
    if (value.startsWith(NEW_PREFIX)) {
      const title = value.slice(NEW_PREFIX.length).trim().toLowerCase();
      return songChoices.new_songs.find(s => s.title.trim().toLowerCase() === title) || null;
    }
    return songChoices.repertoire.find(s => s.id === value) || null;
  }
  function setSongListOpen(open) {
    songList.hidden = !open;
    songButton.setAttribute('aria-expanded', String(open));
    if (open) {
      const on = songList.querySelector('.is-on');
      if (on) on.scrollIntoView({ block: 'nearest' });
    }
  }
  function renderRepertoireLink() {
    const value = linkValue();
    const song = choiceFor(value);
    const name = song ? song.title : (initialSheet.new_song || '');

    songButton.textContent = '';
    songButton.appendChild(mk('span', 'song-pick__label' + (value ? '' : ' is-empty'), value ? name : '(not connected)'));
    songButton.appendChild(mk('span', 'song-pick__caret', '▾'));

    songList.textContent = '';
    const addItem = (label, itemValue, takenBy) => {
      const on = itemValue === value;
      const item = mk('button', 'song-pick__item' + (on ? ' is-on' : '') + (takenBy ? ' is-taken' : ''), label);
      item.type = 'button';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(on));
      if (takenBy) {
        item.disabled = true;
        item.title = `Has a sheet: ${takenBy}`;
      } else if (on) {
        item.title = 'Connected. Pick it again to disconnect.';
      }
      item.addEventListener('click', () => pickSong(on ? '' : itemValue));
      songList.appendChild(item);
    };
    const addGroup = (label, songs, valueOf) => {
      if (!songs.length) return;
      songList.appendChild(mk('div', 'song-pick__heading', label));
      songs.forEach(s => addItem(s.title, valueOf(s), s.sheet_id && s.sheet_id !== leadsheetId ? s.sheet_title : null));
    };
    if (value && !song) {
      // A new song that's no longer on an upcoming setlist.
      songList.appendChild(mk('div', 'song-pick__heading', 'Connected'));
      addItem(name, value, null);
    }
    addGroup('New songs', songChoices.new_songs, s => NEW_PREFIX + s.title);
    addGroup('Repertoire', songChoices.repertoire, s => s.id);

    linkStatus.hidden = !!value;

    const sheetKey = String(initialSheet.key || '').trim();
    const differs = !initialSheet.new_song && song && song.key && sheetKey && song.key !== sheetKey;
    repertoireHint.hidden = !differs;
    repertoireHint.textContent = differs
      ? `The repertoire key is ${song.key}. Gig PDFs transpose from this sheet's key (${sheetKey}) to the singer's key.`
      : '';
  }
  async function pickSong(value) {
    setSongListOpen(false);
    const body = !value ? {} : value.startsWith(NEW_PREFIX)
      ? { new_song: value.slice(NEW_PREFIX.length) }
      : { repertoire_id: value };
    try {
      const resp = await fetch(`/leadsheets/${leadsheetId}/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!resp.ok) throw new Error(await resp.text());
      location.reload();
    } catch (err) {
      UI.toast(`Couldn't connect the song: ${err.message || err}`, true);
    }
  }
  songButton.addEventListener('click', () => setSongListOpen(songList.hidden));
  document.addEventListener('click', e => {
    if (!songList.hidden && !songList.contains(e.target) && !songButton.contains(e.target)) setSongListOpen(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !songList.hidden) { setSongListOpen(false); songButton.focus(); }
  });

  // The box sits right above the editor's Links box, which the editor moves
  // to the left column when there's no room for the right one. These are its
  // breakpoints, and its own listeners were added first, so the Links box is
  // in place by the time these run.
  const songBox = document.getElementById('song-box');
  function placeSongBox() {
    document.querySelector('.practice-box').before(songBox);
    songBox.hidden = false;
  }
  ['(max-width: 700px)', '(max-width: 1199px)'].forEach(q => matchMedia(q).addEventListener('change', placeSongBox));
  placeSongBox();
  renderRepertoireLink();
})();
