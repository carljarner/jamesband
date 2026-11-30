/* The Gallery page: photos, the public site's section backgrounds and its video.
 */
const clipSlot = document.getElementById('clip-slot');

// Send a file with a progress bar: a big video takes a while to upload.
// onProgress(pct) runs while sending; resolves with the finished XHR.
function uploadFile(url, field, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.addEventListener('progress', ev => {
      if (ev.lengthComputable) onProgress(Math.round((ev.loaded / ev.total) * 100));
    });
    xhr.addEventListener('load', () => resolve(xhr));
    xhr.addEventListener('error', () => reject(new Error("Couldn't upload. Check your connection and try again.")));
    const body = new FormData();
    body.append(field, file);
    xhr.send(body);
  });
}

// ── Photo upload card ──
const uploadCard = document.getElementById('upload-card');
const uploadInput = document.getElementById('upload-input');
const uploadText = document.getElementById('upload-text');
const uploadBar = document.getElementById('upload-bar');
uploadInput.addEventListener('change', async () => {
  const file = uploadInput.files[0];
  if (!file) return;
  uploadCard.classList.add('is-busy');
  uploadBar.value = 0;
  uploadBar.hidden = false;
  uploadText.textContent = 'Uploading';
  try {
    const xhr = await uploadFile('/gallery', 'photo', file, pct => {
      uploadBar.value = pct;
      uploadText.textContent = pct < 100 ? `Uploading ${pct}%` : 'Saving';
    });
    if (xhr.status !== 200) throw new Error(xhr.responseText || "Couldn't upload the photo.");
    location.reload();
  } catch (err) {
    uploadCard.classList.remove('is-busy');
    uploadBar.hidden = true;
    uploadText.textContent = 'Upload photo';
    uploadInput.value = '';
    UI.toast(err.message, true);
  }
});

// ── Confirm modal (sits above the others) ──
const confirmModal = document.getElementById('confirm-modal');
const confirmText = document.getElementById('confirm-text');
const confirmOk = document.getElementById('confirm-ok');
let confirmAction = null;

function askConfirm(text, okLabel, action) {
  confirmText.textContent = text;
  confirmOk.textContent = okLabel;
  confirmAction = action;
  confirmModal.hidden = false;
}
function closeConfirm() {
  confirmModal.hidden = true;
  confirmAction = null;
}
confirmModal.addEventListener('modal:closed', () => { confirmAction = null; });
confirmOk.addEventListener('click', () => {
  const action = confirmAction;
  closeConfirm();
  if (action) action();
});

document.querySelectorAll('.gallery-delete').forEach(button => {
  button.addEventListener('click', () => {
    const item = button.closest('.gallery-item');
    askConfirm('Delete this photo?', 'Delete', async () => {
      const resp = await fetch(`/gallery/${item.dataset.id}/delete`, { method: 'POST' });
      if (resp.ok) item.remove();
      else UI.toast(`Couldn't delete the photo: ${await resp.text()}`, true);
    });
  });
});

// ── Section background picker ──
const pickerModal = document.getElementById('picker-modal');
const pickerGrid = document.getElementById('picker-grid');
const pickerEmpty = document.getElementById('picker-empty');

function closePicker() { pickerModal.hidden = true; }

function openPicker(slotBtn) {
  pickerGrid.innerHTML = '';
  const rows = Array.from(document.querySelectorAll('.gallery-item[data-kind="image"]'));
  pickerEmpty.hidden = rows.length > 0;
  rows.forEach(row => {
    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'picker-thumb';
    thumb.appendChild(row.querySelector('img').cloneNode());
    thumb.addEventListener('click', async () => {
      const slot = slotBtn.dataset.slot;
      const resp = await fetch(`/gallery/background/${slot}`, {
        method: 'POST', body: new URLSearchParams({ item_id: row.dataset.id }),
      });
      if (!resp.ok) { UI.toast(`Couldn't change the photo: ${await resp.text()}`, true); return; }
      slotBtn.querySelector('img').src = `/gallery/background/${slot}?v=${Date.now()}`;
      closePicker();
    });
    pickerGrid.appendChild(thumb);
  });
  pickerModal.hidden = false;
}


// ── Video clip: the site's one video ──
const videoModal = document.getElementById('video-modal');
const videoCurrent = document.getElementById('video-current');
const videoEmpty = document.getElementById('video-empty');
const videoError = document.getElementById('video-error');
const videoProgress = document.getElementById('video-progress');
const videoBar = document.getElementById('video-progress-bar');
const videoProgressText = document.getElementById('video-progress-text');
const videoInput = document.getElementById('video-input');
const videoActions = document.getElementById('video-actions');
const videoRemove = document.getElementById('video-remove');
const videoReplace = document.getElementById('video-replace');
let videoBusy = false;

function videoThumb(itemId) {
  const video = document.createElement('video');
  video.src = `/gallery/media/${itemId}#t=0.5`;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';
  return video;
}

function showClip(itemId) {
  clipSlot.dataset.itemId = itemId || '';
  clipSlot.querySelector('video, .preview-slot__empty')?.remove();
  let media;
  if (itemId) {
    media = videoThumb(itemId);
  } else {
    media = document.createElement('span');
    media.className = 'preview-slot__empty';
    media.textContent = 'No video chosen';
  }
  clipSlot.prepend(media);
}

function renderVideoModal() {
  const itemId = clipSlot.dataset.itemId;
  videoCurrent.innerHTML = '';
  if (itemId) {
    const video = document.createElement('video');
    video.src = `/gallery/media/${itemId}`;
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    videoCurrent.appendChild(video);
  }
  videoCurrent.hidden = !itemId;
  videoEmpty.hidden = Boolean(itemId);
  videoRemove.hidden = !itemId;
  videoReplace.textContent = itemId ? 'Replace' : 'Upload';
}

function openVideoModal() {
  videoError.hidden = true;
  renderVideoModal();
  videoModal.hidden = false;
}

// Stays open while a video uploads; closing it stops the one playing.
videoModal.addEventListener('modal:close', e => { if (videoBusy) e.preventDefault(); });
videoModal.addEventListener('modal:closed', () => { videoCurrent.querySelector('video')?.pause(); });

function setVideoBusy(busy) {
  videoBusy = busy;
  videoActions.hidden = busy;
  videoProgress.hidden = !busy;
  document.getElementById('video-close').disabled = busy;
}

videoReplace.addEventListener('click', () => videoInput.click());
videoInput.addEventListener('change', async () => {
  const file = videoInput.files[0];
  videoInput.value = '';
  if (!file) return;
  videoError.hidden = true;
  videoCurrent.querySelector('video')?.pause();
  videoBar.value = 0;
  videoProgressText.textContent = 'Uploading';
  setVideoBusy(true);
  try {
    const xhr = await uploadFile('/gallery/public-video', 'video', file, pct => {
      videoBar.value = pct;
      videoProgressText.textContent = pct < 100 ? `Uploading ${pct}%` : 'Saving';
    });
    if (xhr.status !== 200) throw new Error(xhr.responseText || "Couldn't upload the video.");
    showClip(JSON.parse(xhr.responseText).item.id);
  } catch (err) {
    videoError.textContent = err.message;
    videoError.hidden = false;
  } finally {
    setVideoBusy(false);
    renderVideoModal();
  }
});

videoRemove.addEventListener('click', () => {
  askConfirm('Remove the video from the site?', 'Remove', async () => {
    const resp = await fetch('/gallery/public-video/remove', { method: 'POST' });
    if (!resp.ok) { UI.toast(`Couldn't remove the video: ${await resp.text()}`, true); return; }
    videoCurrent.querySelector('video')?.pause();
    showClip(null);
    renderVideoModal();
  });
});

document.querySelectorAll('.preview-slot').forEach(btn => {
  if (window.READ_ONLY) { btn.disabled = true; return; }
  btn.addEventListener('click', () => (btn === clipSlot ? openVideoModal() : openPicker(btn)));
});
