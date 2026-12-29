(() => {
  const wheel = document.querySelector('.wheel');
  const wheelPrizes = [5,10,15,25,5,10,15,50];
  wheelPrizes.forEach((points,index) => {
    const angle = index * Math.PI / 4;
    const label = document.createElement('span');
    label.className = 'wheel-value '+(index % 2 ? 'dark' : 'gold');
    label.style.left = 50 + 35 * Math.sin(angle) + '%';
    label.style.top = 50 - 35 * Math.cos(angle) + '%';
    label.style.transform = 'translate(-50%,-50%)';
    label.textContent = points;
    wheel.append(label);
  });

  const games = Object.fromEntries([...document.querySelectorAll('[data-arcade-game]')].map(panel =>
    [panel.dataset.arcadeGame,{button:panel.querySelector('button'),status:panel.querySelector('[role="status"]')}]
  ));
  const ticket = document.querySelector('.ticket-panels [data-result]');
  const history = document.getElementById('arcade-winnings');
  const historyStatus = document.getElementById('arcade-history-status');
  const date = new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'});
  const titles = {scratch:'Golden Scratch',wheel:'Timekeeper’s Wheel'};
  let client, refreshBalance, member;
  let plays = [];
  let today = '';
  let pending = false;
  let ready = false;
  let revision = 0;

  function render() {
    for (const [game,{button,status}] of Object.entries(games)) {
      const claim = plays.find(play=>play.game===game && play.day===today);
      button.disabled = !ready || pending || Boolean(claim);
      if (ready) status.textContent = claim ? 'Today’s reward · '+claim.points+' CP' : 'Available now';
      if (game==='scratch') {
        ticket.textContent = claim ? claim.points+' CP' : '?';
        ticket.classList.toggle('revealed',Boolean(claim));
      }
    }
    history.replaceChildren(...plays.map(play=>{
      const item = document.createElement('li');
      item.textContent = date.format(new Date(play.day+'T00:00:00Z'))+' · '+titles[play.game]+' · +'+play.points+' CP';
      return item;
    }));
    if (ready) historyStatus.textContent = plays.length ? '' : 'Your rewards will appear here after your first play.';
  }

  async function load() {
    if (!member || pending) return;
    const request = ++revision;
    try {
      const {data,error} = await client.rpc('read_clan_arcade');
      if (request!==revision) return;
      if (error) throw error;
      ({today,plays} = data);
      ready = true;
      render();
    } catch {
      if (request!==revision || ready) return;
      historyStatus.textContent = 'Could not load the arcade. Refresh this page to retry.';
      for (const {status} of Object.values(games)) status.textContent = 'Availability could not be checked.';
    }
  }

  for (const [game,{button,status}] of Object.entries(games)) {
    button.addEventListener('click',async () => {
      if (button.disabled || !member) return;
      const request = ++revision;
      pending = true;
      render();
      status.textContent = game==='scratch' ? 'Revealing your card…' : 'Spinning the wheel…';
      let message = '';
      try {
        const {data,error} = await client.rpc('play_clan_arcade',{game_name:game});
        if (request!==revision) return;
        if (error) throw error;
        if (game==='wheel') {
          const reduceMotion = matchMedia('(prefers-reduced-motion:reduce)').matches;
          wheel.style.transform = 'rotate('+(1800 - data.slot * 45)+'deg)';
          if (!reduceMotion) await new Promise(resolve=>setTimeout(resolve,1750));
        }
        if (request!==revision) return;
        ({today,plays} = data);
        void refreshBalance();
      } catch {
        message = 'Could not confirm your reward. Try again.';
      } finally {
        if (request===revision) {
          pending = false;
          render();
          if (message) status.textContent = message;
        }
      }
    });
  }

  window.hourClanAccount.observe({
    points:document.getElementById('arcade-points'),
    onReady(accountClient,refresh) { client=accountClient; refreshBalance=refresh; },
    onSession(user) {
      if (member?.id===user?.id) return;
      ++revision;
      pending = ready = false;
      plays = [];
      member = user;
      render();
      void load();
    }
  });
  document.addEventListener('visibilitychange',()=>{ if (!document.hidden) void load(); });
  setInterval(load,60000);
})();
