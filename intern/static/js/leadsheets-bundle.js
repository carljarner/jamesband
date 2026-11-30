/* A gig's lead sheets as one PDF, drawn by leadsheet-editor.js. Opened
 * from the gig page it runs in a hidden frame and hands the PDF back.
 */
(function () {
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
  window.buildLeadSheetBundle(plan, (i, n) => {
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
