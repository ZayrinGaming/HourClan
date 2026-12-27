(() => {
  const url = new URL(location.href);
  const embedded = window.parent!==window && url.searchParams.get('embed')==='1';
  if (embedded) {
    document.documentElement.dataset.clanEmbedded = url.searchParams.get('compact')==='1' ? 'compact' : 'true';
    return;
  }
  if (window.parent!==window || !window.hourClanRoutes || window.hourClanRoutes.isHandoff(url)) return;
  if (url.searchParams.get('classic')==='1') return;
  const hash = window.hourClanRoutes.routeFor(url);
  if (hash) location.replace('/'+hash);
})();
