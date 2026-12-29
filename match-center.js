(() => {
  const get = id => document.getElementById(id);
  const tabs = [...document.querySelectorAll('[data-match-tab]')];
  const buttons = [...document.querySelectorAll('[data-pick]')];
  const boardFrames = [
    {view:'challenge',frame:get('match-challenge-frame'),src:'Challenger.html?embed=1&compact=1#challenge-create'},
    {view:'bounties',frame:get('match-bounties-frame'),src:'Bounties.html?embed=1&compact=1'}
  ];
  const easternTime = new Intl.DateTimeFormat('en-US',{
    timeZone:'America/New_York',weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'
  });
  let client, refreshBalance, member, pickMatch;
  let matches = [], results = [], picks = new Map(), characters = new Map();
  let revision = 0, busy = false, loaded = false, failed = false;

  function element(tag,value) {
    const node = document.createElement(tag);
    node.textContent = value;
    return node;
  }

  const challengeLink = match => 'Challenger.html?challenge='+encodeURIComponent(match.id);
  const matchup = match => match.team_one_names.join(' & ')+' vs. '+match.team_two_names.join(' & ');
  const matchTime = match => match.confirmed ? easternTime.format(match.start) : 'Time to be confirmed';

  function rows(items,resultsTab) {
    return items.map(match => {
      const row = document.createElement('li');
      const text = document.createElement('span');
      const title = resultsTab ? match.outcome === 'draw'
        ? match.player_one+' drew with '+match.player_two
        : match.outcome === 'one' ? match.player_one+' defeated '+match.player_two : match.player_two+' defeated '+match.player_one
        : matchup(match);
      text.append(element('strong',title),element('small',resultsTab ? easternTime.format(new Date(match.recorded_at)) : match.mode+' · '+matchTime(match)));
      const link = element('a',resultsTab ? 'Records' : 'Details');
      link.className = 'button';
      link.href = resultsTab ? '#bounties' : challengeLink(match);
      row.append(text,link);
      return row;
    });
  }

  function render() {
    const tab = tabs.find(item=>item.hash===location.hash) ?? tabs[1];
    for (const item of tabs) {
      if (item===tab) item.setAttribute('aria-current','page');
      else item.removeAttribute('aria-current');
    }
    const view = tab.dataset.matchTab;
    get('match-board-content').hidden = boardFrames.some(panel=>panel.view===view);
    for (const panel of boardFrames) {
      panel.frame.hidden = panel.view!==view;
      if (!panel.frame.hidden && member && !panel.frame.hasAttribute('src')) panel.frame.src = panel.src;
    }
    const now = Date.now();
    const live = matches.filter(match=>match.confirmed && match.start<=now);
    const upcoming = matches.filter(match=>!match.confirmed || match.start>now);
    const resultsTab = view==='results';
    const shown = resultsTab ? results : (view==='live' ? live : upcoming);
    const featured = resultsTab ? null : shown.find(match=>match.mode==='1v1' && match.confirmed) ?? shown.find(match=>match.mode==='1v1');
    const card = get('match-feature');
    card.hidden = !featured;
    if (featured) {
      get('match-feature-one').textContent = featured.team_one_names[0];
      get('match-feature-two').textContent = featured.team_two_names[0];
      const styles = characters.get(featured.id);
      get('match-portrait-one').dataset.character = styles?.one ?? 'neutral';
      get('match-portrait-two').dataset.character = styles?.two ?? 'neutral';
      get('match-feature-label').textContent = view==='live' ? 'Awaiting result' : 'Featured 1v1';
      const time = get('match-feature-time');
      time.textContent = matchTime(featured);
      if (featured.confirmed) time.dateTime = new Date(featured.start).toISOString();
      else time.removeAttribute('datetime');
      get('match-feature-link').href = challengeLink(featured);
    }
    get('match-list').replaceChildren(...rows(shown.filter(match=>match!==featured),resultsTab));
    get('match-status').textContent = failed ? 'Could not load all match information. Retrying shortly.'
      : !loaded ? 'Loading matches…' : shown.length ? view==='live' ? 'Scheduled start passed. Results pending.' : ''
      : ({upcoming:'No upcoming challenges yet.',live:'No started matches awaiting results.',results:'No recent 1v1 results.'})[view];
    pickMatch = upcoming.find(match=>match.mode==='1v1' && match.confirmed && !match.your_action && !picks.has(match.id))
      ?? upcoming.find(match=>match.mode==='1v1' && match.confirmed && !match.your_action);
    const picked = pickMatch && picks.get(pickMatch.id);
    get('match-pick-options').hidden = !pickMatch || Boolean(picked);
    get('match-pick-match').hidden = !pickMatch;
    get('match-pick-match').textContent = pickMatch ? matchup(pickMatch) : '';
    get('match-pick-status').textContent = !loaded ? 'Loading Pick’ems…' : !pickMatch ? 'No upcoming spectator picks are open.'
      : picked ? 'Your pick: '+pickMatch['team_'+picked+'_names'][0] : '';
    if (pickMatch) for (const button of buttons) {
      button.textContent = pickMatch['team_'+button.dataset.pick+'_names'][0];
      button.disabled = busy;
    }
  }

  async function refresh() {
    if (!member || document.hidden) return;
    const request = ++revision;
    failed = false;
    const calls = await Promise.allSettled([
      client.rpc('list_clan_challenges',{page_offset:0}),
      client.from('war_room_registered_matches').select('player_one,player_two,outcome,recorded_at')
        .order('recorded_at',{ascending:false}).limit(16),
      client.rpc('read_clan_free_picks'),
      client.rpc('clan_match_center_mission')
    ]);
    if (request!==revision) return;
    const [board,history,owned,mission] = calls.map(reply=>reply.status==='fulfilled' && !reply.value.error ? reply.value.data : null);
    if (board) {
      const accepted = board.filter(match=>match.status==='accepted');
      const ids = accepted.map(match=>match.id);
      try {
        const [schedule,portrait] = ids.length ? await Promise.all([
          client.rpc('read_clan_challenge_times',{challenge_ids:ids}),
          client.rpc('read_match_center_characters',{challenge_ids:ids})
        ]) : [{data:[]},{data:[]}];
        if (request!==revision) return;
        const times = new Map((schedule.data ?? []).map(item=>[item.challenge_id,item]));
        characters = new Map((portrait.data ?? []).map(item=>[item.challenge_id,item]));
        matches = accepted.map(match=>{
          const item = times.get(match.id);
          const start = Date.parse(item?.starts_at);
          return {...match,start,confirmed:Boolean(item?.confirmed && Number.isFinite(start))};
        }).sort((a,b)=>(a.confirmed?a.start:Infinity)-(b.confirmed?b.start:Infinity));
        failed = Boolean(schedule.error);
      } catch {
        if (request!==revision) return;
        failed = true;
      }
    }
    if (history) results = history;
    if (owned) picks = new Map(owned.map(pick=>[pick.challenge_id,pick.side]));
    get('match-mission-check').classList.toggle('is-complete',mission===true);
    get('match-mission-status').textContent = mission===null ? 'Could not check mission status.' : mission ? '1 / 1 completed' : '0 / 1 completed';
    loaded = true;
    failed ||= !board || !history;
    render();
    void refreshBalance();
  }

  for (const button of buttons) button.addEventListener('click',async () => {
    if (!member || !pickMatch || busy || picks.has(pickMatch.id)) return;
    const id = pickMatch.id, side = button.dataset.pick, viewer = member.id;
    busy = true;
    for (const control of buttons) control.disabled = true;
    try {
      const {error} = await client.rpc('place_clan_free_pick',{match_id:id,pick:side});
      if (member?.id!==viewer) return;
      if (error) throw error;
      picks.set(id,side);
      render();
      if (pickMatch?.id!==id) get('match-pick-status').textContent = 'Pick saved. Choose another match when you’re ready.';
    } catch (error) {
      if (member?.id===viewer) get('match-pick-status').textContent = error?.code==='22023' ? error.message : 'Could not save your pick. Try again.';
    } finally {
      busy = false;
      for (const control of buttons) control.disabled = false;
    }
  });
  for (const {frame} of boardFrames) {
    let observer;
    frame.addEventListener('load',() => {
      observer?.disconnect();
      const doc = frame.contentDocument;
      if (!doc?.body) return;
      const resize = () => {
        frame.style.height = Math.max(360,Math.ceil(doc.body.getBoundingClientRect().height))+'px';
      };
      observer = new ResizeObserver(resize);
      observer.observe(doc.body);
      resize();
      doc.addEventListener('click',event => {
        const link = event.target.closest('a[href]');
        if (!link || link.target || link.hasAttribute('download') || link.getAttribute('href').startsWith('#')) return;
        link.target = '_top';
      });
    });
  }
  render();
  addEventListener('hashchange',render);
  document.addEventListener('visibilitychange',refresh);
  setInterval(refresh,30000);
  window.hourClanAccount.observe({
    button:get('match-account'),points:get('match-points'),
    onReady(accountClient,points) { client=accountClient; refreshBalance=points; },
    onSession(user) { member=user; ++revision; render(); void refresh(); }
  });
})();
