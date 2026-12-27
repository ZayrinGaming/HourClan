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
    if (requested==='matches') {
      location.replace('#match-center');
      return;
    }
    const hash = requested==='aboutus' ? 'about' : requested==='clan' ? 'classic?section=clan' : requested;
    if (hash==='main') return;
    const route = window.hourClanRoutes.parse('#'+hash);
    window.hourClanShell.present(route);
    const active = views.find(view=>view.id===hash) ?? views[0];
    for (const view of views) view.hidden = Boolean(route) || view!==active;
    for (const link of navigation) {
      const mapped = window.hourClanRoutes.routeFor(new URL(link.href));
      if (route ? mapped?.split('?')[0]==='#'+route.view : link.hash==='#'+active.id) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    if (focus && !route) {
      active.querySelector('h1,h2').focus({preventScroll:true});
      window.scrollTo(0,0);
    }
  }
  addEventListener('hashchange',()=>showView(true));
  showView();
  void window.hourClanAccount.observe({verifyMember:true,sessionOnly:true});
})();
