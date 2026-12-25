'use strict';

// The intern app, which serves the repertoire, the section backgrounds and
// the video (see SETUP.md).
const INTERN = 'https://intern.jamesband.dk';

// ---------- Nav background on scroll ----------
const nav = document.querySelector('.nav');
window.addEventListener('scroll', () => {
  nav.classList.toggle('scrolled', window.scrollY > 40);
});

// ---------- Mobile menu toggle ----------
const navToggle = document.querySelector('.nav__toggle');
navToggle.addEventListener('click', () => nav.classList.toggle('menu-open'));
document.querySelectorAll('.nav__links a').forEach((link) =>
  link.addEventListener('click', () => nav.classList.remove('menu-open'))
);

// ---------- Active nav link via scroll position ----------
const sections = document.querySelectorAll('section[id]');
const navLinks = document.querySelectorAll('.nav__links a');

const observer = new IntersectionObserver(
  (entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      navLinks.forEach((link) => {
        link.classList.toggle('active', link.getAttribute('href') === `#${entry.target.id}`);
      });
    });
  },
  { rootMargin: '-45% 0px -45% 0px' }
);

sections.forEach((section) => observer.observe(section));

// ---------- Video: the clip chosen on the intern Gallery page ----------
const videoFrame = document.querySelector('.video-frame');

fetch(`${INTERN}/public/video.json`)
  .then((r) => (r.ok ? r.json() : {}))
  .catch(() => ({}))
  .then((info) => {
    if (!videoFrame || !info || !info.file) return;
    const video = document.createElement('video');
    // #t=0.1 makes phones show the first frame instead of a black box.
    video.src = `${INTERN}/public/video/${encodeURIComponent(info.file)}#t=0.1`;
    video.controls = true;
    video.playsInline = true;
    video.preload = 'none';
    videoFrame.replaceChildren(video);
    videoFrame.classList.add('video-frame--ready');

    // Browsers fetch several MB just to show the first frame, so wait until
    // the visitor scrolls towards the video. The margin is small on purpose:
    // on many screens the frame starts right below the first screen, and a
    // larger one would load it for everybody.
    const nearby = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        nearby.disconnect();
        video.preload = 'metadata';
        // Safari doesn't start by itself when preload changes.
        if (video.readyState === 0 && video.paused) video.load();
      },
      { rootMargin: '0px 0px 120px 0px' }
    );
    nearby.observe(videoFrame);
  });

// ---------- Repertoire: fetch + search ----------
const repertoireList = document.getElementById('repertoire-list');
const search = document.querySelector('.repertoire__search');

const COLLAPSE_LIMIT = 30;
const singleColumnQuery = window.matchMedia('(max-width: 640px)');

// A cover from iTunes at the size it's shown here (28px, on sharp screens
// too) instead of the stored 600px.
const smallCover = (url) =>
  /^https:\/\/[^/]+\.mzstatic\.com\//.test(url)
    ? url.replace(/\/\d+x\d+(b[bf]\.[^/]*)$/, '/88x88$1')
    : url;

fetch(`${INTERN}/public/repertoire.json`)
  .then((r) => (r.ok ? r.json() : []))
  .catch(() => [])
  .then((songs) => {
    if (!repertoireList || !Array.isArray(songs)) return;
    repertoireList.innerHTML = songs
      .map((s) => {
        const art = s.cover
          ? `<img class="repertoire__art" src="${smallCover(s.cover)}" alt="" loading="lazy" />`
          : `<span class="repertoire__art repertoire__art--placeholder">&#9834;</span>`;
        return `<li>${art}<span class="repertoire__text"><span class="repertoire__title">${s.title}</span><span class="repertoire__artist">${s.artist}</span></span></li>`;
      })
      .join('');

    const songItems = Array.from(repertoireList.querySelectorAll('li'));
    let expanded = false;

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'repertoire__more';
    moreBtn.textContent = 'Vis alle';
    repertoireList.insertAdjacentElement('afterend', moreBtn);

    const lessBtn = document.createElement('button');
    lessBtn.type = 'button';
    lessBtn.className = 'repertoire__more';
    lessBtn.textContent = 'Vis færre';
    moreBtn.insertAdjacentElement('afterend', lessBtn);

    const updateVisibility = () => {
      const query = search?.value.trim().toLowerCase() ?? '';
      const searching = query.length > 0;
      const canCollapse = !searching && singleColumnQuery.matches && songItems.length > COLLAPSE_LIMIT;
      const shouldCollapse = canCollapse && !expanded;

      songItems.forEach((item, i) => {
        item.hidden = searching
          ? !item.textContent.toLowerCase().includes(query)
          : shouldCollapse && i >= COLLAPSE_LIMIT;
      });

      moreBtn.hidden = !shouldCollapse;
      lessBtn.hidden = !(canCollapse && expanded);
    };

    moreBtn.addEventListener('click', () => {
      expanded = true;
      updateVisibility();
    });

    lessBtn.addEventListener('click', () => {
      expanded = false;
      updateVisibility();
    });

    search?.addEventListener('input', updateVisibility);
    singleColumnQuery.addEventListener('change', updateVisibility);

    updateVisibility();
  });
