(() => {
  const preview = new URLSearchParams(location.search).get('preview') === '1';
  if (preview) {
    for (const shop of document.querySelectorAll('[data-shop-link]')) {
      shop.href = 'Shop.html?preview=1';
    }
    document.querySelector('[data-account-preview]').href = 'Account-preview.html';
  }

  const views = [...document.querySelectorAll('[data-view]')];
  const navigation = [...document.querySelectorAll('.site-nav a')];
  function showView(focus = false) {
    const requested = location.hash.slice(1);
    if (requested==='clan') {
      location.replace('/?classic=1#clan');
      return;
    }
    const hash = requested==='aboutus' ? 'about' : requested;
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
