(() => {
  const section = document.querySelector('#daily-login');
  const list = section.querySelector('ol');
  const button = section.querySelector('button');
  const status = section.querySelector('[role="status"]');
  const artworkCenters = [213,484,756,1029,1301,1573,1854];
  const tiles = artworkCenters.map((center,index) => {
    const tile = document.createElement('li');
    const artwork = document.createElement('span');
    artwork.className = 'daily-login-art';
    artwork.style.setProperty('--hourglass-x',((center-125)/1798*100)+'%');
    artwork.setAttribute('aria-hidden','true');
    const caption = document.createElement('span');
    caption.textContent = 'Day '+(index+1);
    const state = document.createElement('span');
    state.className = 'daily-login-state';
    const points = document.createElement('span');
    points.className = 'daily-login-points';
    tile.append(artwork,caption,points,state);
    list.append(tile);
    return {tile,state,points};
  });
  let retry;
  const format = new Intl.NumberFormat('en-US');

  function render(data) {
    tiles.forEach(({tile,state,points},index) => {
      const claimed = index<(data?.claimed_days ?? 0);
      const available = data && !data.claimed_today && index===data.claimed_days;
      tile.dataset.state = claimed ? 'claimed' : available ? 'available' : 'upcoming';
      state.textContent = claimed ? 'Claimed' : available ? 'Ready' : 'Upcoming';
      points.textContent = data?.payouts?.[index] ? format.format(data.payouts[index])+' pts' : '';
      if (available) tile.setAttribute('aria-current','step');
      else tile.removeAttribute('aria-current');
    });
  }

  function show(data) {
    render(data);
    button.hidden = Boolean(data);
    status.textContent = !data ? 'Daily Login could not be checked. Try again.'
      : data.claimed_today
        ? 'Day '+data.claimed_days+' claimed · '+format.format(data.points_today)+' Clan-Points. '
          +(data.claimed_days===7 ? 'Your next cycle starts at midnight Eastern.' : 'Next check-in opens at midnight Eastern.')
        : 'Visit again to record your check-in.';
  }

  function sync(user,checkIn) {
    retry = checkIn;
    section.hidden = !user;
    button.hidden = true;
    status.textContent = user ? 'Loading your check-ins.' : '';
    render(null);
  }

  button.addEventListener('click',() => {
    button.hidden = true;
    status.textContent = 'Checking your streak.';
    void retry?.();
  });
  window.hourClanDailyLogin = {sync,show};
})();
