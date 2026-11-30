/* The Gigs page: the calendar subscription modal.
 */
(function () {
  const modal = document.getElementById('subscribe-modal');
  const urlInput = document.getElementById('subscribe-url');
  const copyBtn = document.getElementById('subscribe-copy');

  document.getElementById('subscribe-open').addEventListener('click', () => { modal.hidden = false; });
  urlInput.addEventListener('focus', () => urlInput.select());

  let resetTimer = null;
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(urlInput.value);
      copyBtn.textContent = 'Copied!';
    } catch (err) {
      urlInput.focus();
      urlInput.select();
      return;
    }
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => { copyBtn.textContent = 'Copy link'; }, 1500);
  });
})();
