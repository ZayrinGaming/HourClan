(() => {
  const views = Object.freeze({
    account:['Account.html','Player HQ'],
    shop:['Shop.html','Shop'],
    'match-center':['Match-Center.html','Match Center'],
    challenger:['Challenger.html','Challenge'],
    forums:['Forums.html','Forums'],
    events:['Events.html','Events'],
    bounties:['Bounties.html','Bounties'],
    'golden-vault-arcade':['Golden-Vault-Arcade.html','Golden Vault Arcade'],
    sponsors:['Sponsors.html','Partners'],
    join:['Join.html','Join the Clan'],
    classic:['index.html','Classic Hourglass']
  });

  function routeFor(url) {
    if (url.origin!==location.origin) return null;
    const path = url.pathname.replace(/^\/|\/$/g,'').replace(/\.html$/i,'').toLowerCase();
    if (path==='' || path==='index' || path==='esports') {
      const anchor = url.hash.slice(1);
      if (url.searchParams.get('classic')==='1' || anchor==='clan') return viewHash('classic',url);
      return '#'+(anchor==='aboutus' ? 'about' : anchor || 'home');
    }
    if (!Object.hasOwn(views,path) || path==='classic') return null;
    return viewHash(path,url);
  }

  function viewHash(view,url) {
    const params = new URLSearchParams(url.search);
    params.delete('embed');
    params.delete('compact');
    params.delete('standalone');
    params.delete('section');
    if (url.hash) params.set('section',url.hash.slice(1));
    return '#'+view+(params.size ? '?'+params : '');
  }

  function parse(hash) {
    const [view,query=''] = hash.slice(1).split('?',2);
    if (!Object.hasOwn(views,view)) return null;
    const [page,title] = views[view];
    const url = new URL(page,location.origin);
    const params = new URLSearchParams(query);
    url.hash = params.get('section') ?? '';
    params.delete('section');
    params.set('embed','1');
    if (view==='classic') {
      params.set('classic','1');
      url.pathname = '/';
    }
    url.search = params.toString();
    return {view,title,url};
  }

  function isHandoff(url) {
    const params = url.searchParams;
    return params.get('standalone')==='1' || params.get('preview')==='1' ||
      params.has('code') || params.has('error') || params.has('error_code') ||
      params.has('token_hash') || params.has('steam_state') || params.has('discord') ||
      /(?:^#|&)(?:access_token|error_description)=/.test(url.hash);
  }

  window.hourClanRoutes = {routeFor,parse,isHandoff};
})();
