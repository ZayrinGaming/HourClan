export function mountDailyLogin({accountButton,host,checkIn}) {
  if (!document.querySelector('[data-daily-login-styles]')) {
    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = 'daily-login.css?v=popup';
    stylesheet.dataset.dailyLoginStyles = '';
    document.head.append(stylesheet);
  }
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'daily-popup-button';
  trigger.textContent = "Daily's";
  trigger.hidden = true;
  trigger.setAttribute('aria-haspopup','dialog');
  trigger.setAttribute('aria-controls','daily-login');
  if (!host) {
    host = document.createElement('span');
    host.className = 'daily-account-links';
    accountButton.before(host);
    host.append(accountButton);
  }
  host.append(trigger);

  const section = document.createElement('dialog');
  section.id = 'daily-login';
  section.className = 'daily-login';
  section.setAttribute('aria-labelledby','daily-login-title');
  section.innerHTML = `
    <div class="daily-login-header">
      <h2 id="daily-login-title">Daily Login</h2>
      <form method="dialog"><button class="daily-popup-button" type="submit" aria-label="Close Daily Login" autofocus>Close</button></form>
    </div>
    <p class="daily-login-copy">Visit while signed in each day to earn Clan-Points. Missing a day restarts the streak.</p>
    <ol aria-label="Seven-day login streak"></ol>
    <div class="daily-login-actions">
      <button class="daily-popup-button" type="button" data-daily-retry hidden>Try again</button>
      <p role="status"></p>
    </div>`;
  document.body.append(section);
  const list = section.querySelector('ol');
  const button = section.querySelector('[data-daily-retry]');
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

  function sync(signedIn,data) {
    trigger.hidden = !signedIn;
    if (!signedIn && section.open) section.close();
    render(data);
    button.hidden = data!==null;
    status.textContent = data===undefined ? 'Loading your check-ins.'
      : data===null ? 'Daily Login could not be checked. Try again.'
      : data.claimed_today
        ? 'Day '+data.claimed_days+' claimed · '+format.format(data.points_today)+' Clan-Points. '
          +(data.claimed_days===7 ? 'Your next cycle starts at midnight Eastern.' : 'Next check-in opens at midnight Eastern.')
        : 'Visit again to record your check-in.';
  }

  trigger.addEventListener('click',() => {
    section.showModal();
    void checkIn();
  });
  button.addEventListener('click',() => {
    button.hidden = true;
    status.textContent = 'Checking your streak.';
    void checkIn();
  });
  return {sync};
}
