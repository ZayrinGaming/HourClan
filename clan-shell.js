(() => {
  const frame = document.getElementById('clan-view-frame');
  const display = document.getElementById('clan-workspace');
  const status = document.getElementById('clan-view-status');
  const router = window.hourClanRoutes;
  let observer;
  let requested;
  let firstLoad = true;

  function currentFrameUrl() {
    try { return new URL(frame.contentWindow.location.href); }
    catch { return null; }
  }

  function present(route) {
    display.hidden = !route;
    if (!route) {
      observer?.disconnect();
      if (requested) frame.removeAttribute('src');
      requested = null;
      return;
    }
    frame.title = route.title;
    const current = currentFrameUrl();
    if ((current?.searchParams.get('embed')==='1' && router.routeFor(current)===location.hash) ||
        current?.href===route.url.href || requested===route.url.href) return;
    requested = route.url.href;
    status.hidden = false;
    status.textContent = 'Loading '+route.title+'…';
    frame.style.height = '';
    frame.src = route.url.href;
    if (!firstLoad) window.scrollTo(0,0);
    firstLoad = false;
  }

  function handleLink(event,inside) {
    if (event.defaultPrevented || event.button!==0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const link = event.target.closest('a[href]');
    if (!link || link.hasAttribute('download') || (link.target && link.target!=='_self')) return;
    const href = link.getAttribute('href');
    if (!href || href.startsWith('#')) return;
    const url = new URL(link.href);
    const route = router.routeFor(url);
    if (!route && inside && url.protocol==='https:' && (url.origin!==location.origin || url.pathname.toLowerCase()==='/discord')) {
      link.target = '_top';
      return;
    }
    if (!route || (inside && router.isHandoff(url))) return;
    event.preventDefault();
    if (location.hash!==route) location.hash = route;
  }

  frame.addEventListener('load',() => {
    if (display.hidden || !requested) return;
    const url = currentFrameUrl();
    if (!url || url.origin!==location.origin) {
      if (url?.href==='about:blank') return;
      status.hidden = true;
      return;
    }
    const hash = router.routeFor(url);
    if (hash && !url.searchParams.has('embed') && !router.isHandoff(url)) {
      if (location.hash===hash) {
        requested = null;
        present(router.parse(hash));
      } else location.replace(hash);
      return;
    }
    const doc = frame.contentDocument;
    if (!doc?.body) return;
    status.hidden = true;
    observer?.disconnect();
    let previous = 0;
    const resize = () => {
      const height = Math.ceil(doc.body.getBoundingClientRect().height + Math.max(0,doc.body.offsetTop));
      if (Math.abs(previous-height)<2) return;
      previous = height;
      frame.style.height = Math.max(360,height)+'px';
    };
    observer = new ResizeObserver(resize);
    observer.observe(doc.body);
    resize();
    doc.addEventListener('click',event=>handleLink(event,true));
    frame.contentWindow.addEventListener('hashchange',() => {
      const current = currentFrameUrl();
      const updated = current && router.routeFor(current);
      if (!updated || !router.parse(updated)) return;
      requested = current.href;
      history.replaceState(null,'',updated);
    });
  });
  if (!new URLSearchParams(location.search).has('preview')) {
    document.addEventListener('click',event=>handleLink(event,false));
  }
  window.hourClanShell = {present};
})();
