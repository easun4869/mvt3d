// MVT-3D — header behaviour shared by every page and language.
// Loaded synchronously right after </header>, so the header layout is settled before the first paint.
// 1) When the page nav does not fit on one line (depends on language and screen width) the header gets
//    class "compact": the nav becomes a drop-down opened by the menu button. Without JS the nav stays
//    a sideways-scrolling row.
// 2) Language links carry the current #section over, so switching language keeps the reader's place.
(() => {
  const header = document.querySelector('.site-header');
  const btn = header && header.querySelector('.nav-toggle');
  const nav = header && header.querySelector('.site-nav');

  if (header && btn && nav) {
    const setOpen = (open) => {
      header.classList.toggle('menu-open', open);
      btn.setAttribute('aria-expanded', String(open));
    };
    const fit = () => {
      const wasCompact = header.classList.contains('compact');
      header.classList.remove('compact');
      const tooWide = nav.scrollWidth > nav.clientWidth + 1;   // nav shrinks and scrolls when it does not fit
      header.classList.toggle('compact', tooWide);
      if (wasCompact && !tooWide) setOpen(false);
    };
    fit();
    let last = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth !== last) { last = window.innerWidth; fit(); }   // ignore mobile URL-bar height changes
    });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);   // web fonts change label widths

    btn.addEventListener('click', () => setOpen(btn.getAttribute('aria-expanded') !== 'true'));
    nav.addEventListener('click', (e) => { if (e.target.closest('a')) setOpen(false); });
    document.addEventListener('click', (e) => { if (!header.contains(e.target)) setOpen(false); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && header.classList.contains('menu-open')) { setOpen(false); btn.focus(); }
    });
  }

  for (const a of document.querySelectorAll('.lang-switch a[hreflang]')) {
    a.addEventListener('click', () => {
      if (location.hash) a.href = a.href.split('#')[0] + location.hash;
    });
  }
})();
