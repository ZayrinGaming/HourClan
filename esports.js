(() => {
  const launch = Date.parse('2027-01-01T00:00:00-05:00');
  if (Date.now()<launch && new URLSearchParams(location.search).get('preview')!=='1') {
    location.replace('index.html#home');
    return;
  }

  const views = [...document.querySelectorAll('[data-view]')];
  const navigation = [...document.querySelectorAll('.site-nav a')];
  function showView(focus = false) {
    const hash = location.hash.slice(1);
    if (hash==='main') return;
    const active = views.find(view=>view.id===hash) ?? views[0];
    for (const view of views) view.hidden = view!==active;
    for (const link of navigation) {
      if (link.hash==='#'+active.id) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    if (focus) {
      active.querySelector('h1,h2').focus({preventScroll:true});
      window.scrollTo(0,0);
    }
  }
  addEventListener('hashchange',()=>showView(true));
  showView();
})();
