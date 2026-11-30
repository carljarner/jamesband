/* Shared page bits, loaded on every page (base.html).
 *
 * Modals: every .modal-overlay closes on its × (.modal-close), on Escape
 * (the topmost open one) and on a click outside its box. A page that needs
 * to know listens for 'modal:closed' on the overlay; one that must stay
 * open for now (an upload in progress) cancels 'modal:close'. An overlay
 * with data-manual-close handles all of this itself.
 *
 * UI.toast(message, isError): the message at the bottom of the screen.
 */
(function () {
  function closeModal(modal) {
    if (!modal || modal.hidden) return false;
    if (!modal.dispatchEvent(new Event('modal:close', { cancelable: true }))) return false;
    modal.hidden = true;
    modal.dispatchEvent(new Event('modal:closed'));
    return true;
  }

  const managed = el => el && el.classList.contains('modal-overlay') && !('manualClose' in el.dataset);

  // A click outside the box counts only when it also started there, so
  // selecting text in a field and letting go outside doesn't close it.
  let downOnOverlay = null;
  document.addEventListener('pointerdown', e => {
    downOnOverlay = managed(e.target) ? e.target : null;
  });
  document.addEventListener('click', e => {
    const close = e.target.closest('.modal-close');
    if (close) {
      const modal = close.closest('.modal-overlay');
      if (managed(modal)) closeModal(modal);
      return;
    }
    if (managed(e.target) && e.target === downOnOverlay) closeModal(e.target);
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const open = [...document.querySelectorAll('.modal-overlay')].filter(m => !m.hidden && managed(m));
    if (!open.length) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    closeModal(open[open.length - 1]);
  });

  let toastEl = null;
  let toastTimer = null;
  function toast(message, isError) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'toast';
      toastEl.setAttribute('role', 'status');
      toastEl.hidden = true;
      document.body.appendChild(toastEl);
    }
    clearTimeout(toastTimer);
    toastEl.textContent = message;
    toastEl.classList.toggle('toast--error', !!isError);
    toastEl.hidden = false;
    requestAnimationFrame(() => toastEl.classList.add('toast--visible'));
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('toast--visible');
      toastTimer = setTimeout(() => { toastEl.hidden = true; }, 200);
    }, isError ? 4000 : 2500);
  }

  window.UI = { closeModal, toast };
})();
