/* A gig's lead sheets as one PDF, drawn by leadsheets.dk's editor
 * (static/vendor/leadsheets/) apart from the pages at the front. Opened from
 * the gig page it runs in a hidden frame and hands the PDF back. `plan` is
 * gig_bundle.build_leadsheet_plan's.
 */
(function () {
  /* ---------- the front pages ---------- */
  // Drawn as the editor draws its pages for a PDF: A4 at 96 dpi, 2.5 times up.
  const PAGE_W = 794, PAGE_H = 1123, PAGE_MARGIN = 28, SCALE = 2.5;

  function blankPage(color) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(PAGE_W * SCALE);
    canvas.height = Math.round(PAGE_H * SCALE);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return { canvas, ctx };
  }

  // The front page of the PDF with its setlist: black, like the logo's own
  // background, with the logo across the full width of the page, in the
  // middle.
  async function coverPage() {
    const { canvas, ctx } = blankPage('#000');
    const logo = new Image();
    logo.src = '/static/logo.png';
    try {
      await logo.decode();
      const size = canvas.width;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(logo, 0, (canvas.height - size) / 2, size, size);
    } catch (err) { /* no logo: the page stays black */ }
    return canvas;
  }

  // A plain page with a heading and a bulleted list, like the lyrics PDF's
  // note page.
  function notePage(heading, lines) {
    const { canvas, ctx } = blankPage('#fff');
    ctx.scale(SCALE, SCALE);
    ctx.fillStyle = '#1a1815';
    ctx.textBaseline = 'alphabetic';
    const left = PAGE_MARGIN, maxW = PAGE_W - 2 * PAGE_MARGIN;
    let y = PAGE_MARGIN + 10;
    ctx.font = 'bold 18px Helvetica, Arial, sans-serif';
    ctx.fillText(heading, left, y);
    y += 30;
    ctx.font = '12px Helvetica, Arial, sans-serif';
    for (const line of lines) {
      // Wrap on words so a long note stays on the page.
      const words = `• ${line}`.split(' ');
      let current = '';
      for (const word of words) {
        const next = current ? `${current} ${word}` : word;
        if (current && ctx.measureText(next).width > maxW) {
          ctx.fillText(current, left, y);
          y += 16;
          current = `   ${word}`;
        } else {
          current = next;
        }
      }
      ctx.fillText(current, left, y);
      y += 20;
    }
    return canvas;
  }

  async function buildPdf(onProgress) {
    const withSetlist = plan.sets.length > 0;
    const front = [];
    if (withSetlist) front.push(await coverPage());
    const toCheck = plan.missing.map(title => `No lead sheet: ${title}`).concat(plan.notes);
    if (toCheck.length) front.push(notePage('Lead sheets to check', toCheck));
    if (!front.length && !plan.pages.length) front.push(notePage('No lead sheets', ['This gig has no songs yet.']));
    // A page that says which set it's in gets a "Set 1" page before the
    // set's first, which only the PDF with its setlist should have.
    const pages = withSetlist ? plan.pages : plan.pages.map(({ set, ...page }) => page);
    return window.buildLeadSheetBundle({ ...plan, front, pages }, onProgress);
  }

  /* ---------- the page ---------- */
  const status = document.getElementById('bundle-status');
  const actions = document.getElementById('bundle-actions');
  const downloadBtn = document.getElementById('bundle-download');
  const shareBtn = document.getElementById('bundle-share');
  let file = null;

  const download = () => UI.download(file);

  downloadBtn.addEventListener('click', download);
  shareBtn.addEventListener('click', async () => {
    try {
      await navigator.share({ files: [file], title: file.name });
    } catch (err) { /* dismissed, or not allowed -- the download button still works */ }
  });

  // Opened from the gig page, this runs in a hidden frame: it reports
  // progress to the gig page and hands it the PDF to download instead.
  const parentPage = window.parent !== window ? window.parent : null;
  const tell = msg => parentPage.postMessage(msg, location.origin);

  if (parentPage) tell({ type: 'progress', done: 0, total: plan.pages.length });
  buildPdf((i, n) => {
    status.textContent = `Preparing lead sheets… ${i}/${n}`;
    if (parentPage) tell({ type: 'progress', done: i - 1, total: n });
  }).then(result => {
    if (parentPage) { tell({ type: 'done', file: result }); return; }
    file = result;
    const n = plan.pages.length;
    status.textContent = `${n} lead sheet${n === 1 ? '' : 's'} ready.`;
    actions.hidden = false;
    let canShare = false;
    try { canShare = !!(navigator.canShare && navigator.canShare({ files: [file] })); } catch (err) { /* no sharing */ }
    shareBtn.hidden = !canShare;
    download();
  }).catch(err => {
    if (parentPage) { tell({ type: 'error', message: String(err && err.message ? err.message : err) }); return; }
    status.textContent = `Couldn't build the PDF: ${err && err.message ? err.message : err}`;
  });
})();
