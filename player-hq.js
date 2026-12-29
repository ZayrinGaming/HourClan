(() => {
  const get = id => document.getElementById(id);
  const view = get('account-member-view');
  const tabs = [...view.querySelectorAll('[data-hq-tab]')];
  const wallFilters = [...document.querySelectorAll('[data-wall-filter]')];
  const member = new URLSearchParams(location.search).get('member');
  const characterForm = get('profile-character-form');
  const characterSubmit = characterForm.querySelector('button');
  const characterStatus = get('profile-character-status');
  const missionCheck = get('hq-mission-check');
  const missionStatus = get('hq-mission-status');
  const number = new Intl.NumberFormat();
  const date = new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric'});
  const ranks = [[50,'Timekeeper'],[30,'Legend'],[15,'Elite'],[5,'Guardian'],[1,'Shadow'],[0,'Initiate']];
  let client;
  let viewer;
  let visiting = false;
  let revision = 0;
  let rankRevision = 0;
  let newsLoaded = false;
  let missionRevision = 0;
  let missionComplete;
  let refreshPoints;

  function text(tag,value) {
    const element = document.createElement(tag);
    element.textContent = value;
    return element;
  }

  function showView() {
    const selected = tabs.find(tab => tab.hash === location.hash && !tab.hidden) ?? tabs[0];
    view.dataset.hqView = selected.dataset.hqTab;
    for (const tab of tabs) {
      if (tab === selected) tab.setAttribute('aria-current','page');
      else tab.removeAttribute('aria-current');
    }
  }

  function showWall(filter) {
    const showingNews = filter === 'news';
    get('wall-form').hidden = showingNews;
    get('wall-feed-title').parentElement.hidden = showingNews;
    get('hq-news').hidden = !showingNews;
    for (const button of wallFilters) button.setAttribute('aria-pressed',String(button.dataset.wallFilter === filter));
    if (showingNews && !newsLoaded && viewer) void loadNews(revision);
  }

  async function loadNews(request) {
    const feed = get('hq-news');
    newsLoaded = true;
    feed.textContent = 'Loading clan news…';
    try {
      const {data,error} = await client.from('site_forum_threads')
        .select('title,message,author,created_at').eq('category','Clan update')
        .order('created_at',{ascending:false}).limit(5);
      if (request !== revision) return;
      if (error) throw error;
      feed.replaceChildren(...data.map(post => {
        const article = document.createElement('article');
        article.append(text('strong',post.author || 'HOUR Clan'),
          text('small',' · '+date.format(new Date(post.created_at))),
          text('h3',post.title),text('p',post.message));
        return article;
      }));
      if (!data.length) feed.textContent = 'No clan news has been posted yet.';
    } catch {
      if (request !== revision) return;
      feed.textContent = 'Clan news is unavailable here. Check the Forums for access.';
      newsLoaded = false;
    }
  }

  async function loadArena(request) {
    const status = get('hq-arena-status');
    try {
      const {data,error} = await client.rpc('list_clan_challenges',{page_offset:0});
      if (request !== revision) return;
      if (error) throw error;
      const matches = data.filter(match => match.status === 'accepted').slice(0,4);
      status.textContent = matches.length ? 'Accepted challenges' : 'No accepted challenges right now.';
      get('hq-matches').replaceChildren(...matches.map(match => {
        const row = document.createElement('li');
        row.append(text('strong',match.team_one_names.join(' & ')+' vs. '+match.team_two_names.join(' & ')),
          text('small',match.mode));
        return row;
      }));
    } catch {
      if (request === revision) status.textContent = 'Could not load accepted challenges.';
    }
  }

  async function loadVault(request) {
    const card = get('hq-reward-content');
    const status = get('hq-vault-status');
    try {
      const {data,error} = await client.from('clan_rewards').select('id,title,points,photo_url')
        .eq('active',true).gt('stock',0).order('created_at').limit(1).maybeSingle();
      if (request !== revision) return;
      if (error) throw error;
      if (!data) {
        status.textContent = 'No rewards are in stock right now.';
        return;
      }
      const photo = get('hq-reward-image');
      photo.removeAttribute('src');
      photo.hidden = true;
      if (/^https:\/\//i.test(data.photo_url ?? '')) {
        photo.src = data.photo_url;
        photo.hidden = false;
      }
      get('hq-reward-name').textContent = data.title;
      get('hq-reward-price').textContent = number.format(data.points)+' CP';
      get('hq-reward-link').href = 'Shop.html#reward-'+encodeURIComponent(data.id);
      status.textContent = '';
      card.hidden = false;
    } catch {
      if (request === revision) status.textContent = 'Could not load featured rewards.';
    }
  }

  async function loadStandings(request) {
    const status = get('hq-leaderboard-status');
    try {
      const {data,error} = await client.from('war_room_registered_players').select('gamertag,wins,win_streak')
        .order('wins',{ascending:false}).order('win_streak',{ascending:false}).order('gamertag').limit(10);
      if (request !== revision) return;
      if (error) throw error;
      status.textContent = data.length ? 'Ranked by recorded 1v1 wins' : 'No 1v1 results have been recorded.';
      get('hq-standings').replaceChildren(...data.map(player => {
        const row = document.createElement('li');
        row.append(text('strong',player.gamertag),text('span',number.format(player.wins)+' wins'));
        return row;
      }));
    } catch {
      if (request === revision) status.textContent = 'Could not load the standings.';
    }
  }

  async function profileLoaded(profile,own) {
    const badge = get('hq-rank');
    const badges = get('hq-profile-badges');
    const request = ++rankRevision;
    badge.hidden = true;
    badges.hidden = true;
    badges.replaceChildren();
    get('hq-age-verified').hidden = !own || !viewer?.app_metadata?.age_verified_at;
    delete view.dataset.rank;
    if (!profile || !viewer) return;
    void loadBadges(profile.user_id,request);
    if (!own) void loadAgeBadge(profile.user_id,request);
    void loadCharacter(profile.user_id,request,own);
    if (!own) return;
    try {
      const result = profile.gamertag
        ? await client.from('war_room_registered_players').select('wins').eq('tag_key',profile.gamertag.trim().toLowerCase()).maybeSingle()
        : {data:null};
      if (request !== rankRevision || result.error) return;
      const wins = Number(result.data?.wins ?? 0);
      const rank = ranks.find(([minimum]) => wins >= minimum)?.[1];
      if (!rank) return;
      badge.textContent = rank+' · '+number.format(wins)+' recorded 1v1 wins';
      badge.hidden = false;
      view.dataset.rank = rank.toLowerCase();
    } catch {
      // Keep the rank hidden when player records are unavailable.
    }
  }

  async function loadAgeBadge(member,request) {
    try {
      const {data,error} = await client.rpc('is_clan_age_verified',{member});
      if (request===rankRevision && !error) get('hq-age-verified').hidden = data!==true;
    } catch { /* Leave the badge hidden if verification status is unavailable. */ }
  }

  async function loadCharacter(memberId,request,own) {
    get('hq-profile-art').dataset.character = 'neutral';
    characterSubmit.disabled = true;
    try {
      const {data,error} = await client.from('clan_profile_characters').select('style').eq('member_id',memberId).maybeSingle();
      if (request!==rankRevision || error) return;
      const style = data?.style ?? 'neutral';
      get('hq-profile-art').dataset.character = style;
      if (own) {
        characterForm.elements.character.value = style;
        characterSubmit.disabled = false;
      }
    } catch { /* Keep the cloaked portrait when the choice is unavailable. */ }
  }

  characterForm.addEventListener('submit',async event => {
    event.preventDefault();
    if (!viewer || visiting || characterSubmit.disabled) return;
    const request = rankRevision;
    const style = characterForm.elements.character.value;
    characterSubmit.disabled = true;
    try {
      const {error} = await client.rpc('set_clan_profile_character',{new_style:style});
      if (request!==rankRevision) return;
      if (error) throw error;
      get('hq-profile-art').dataset.character = style;
      characterStatus.textContent = 'Character saved.';
    } catch {
      if (request===rankRevision) characterStatus.textContent = 'Could not save your character.';
    } finally {
      if (request===rankRevision) characterSubmit.disabled = false;
    }
  });

  async function loadBadges(memberId,request) {
    try {
      const {data,error} = await client.rpc('read_clan_profile_badges',{member:memberId});
      if (request!==rankRevision || error || !data?.length) return;
      const badges = get('hq-profile-badges');
      badges.replaceChildren(...data.map(badge => {
        const item = document.createElement('li');
        const medallion = document.createElement('span');
        medallion.className = 'hq-badge-medallion';
        medallion.setAttribute('aria-hidden','true');
        if (/^https:\/\//i.test(badge.photo_url ?? '')) {
          const photo = new Image();
          photo.alt = '';
          photo.referrerPolicy = 'no-referrer';
          photo.addEventListener('error',()=>photo.remove());
          photo.src = badge.photo_url;
          medallion.append(photo);
        }
        item.append(medallion,text('span',badge.title));
        return item;
      }));
      badges.hidden = false;
    } catch { /* Badges are independent of the rest of the profile. */ }
  }

  async function refreshMission() {
    if (!viewer || visiting || document.hidden) return;
    const request = ++missionRevision;
    const {data,error} = await Promise.resolve(client.rpc('clan_match_center_mission')).catch(() => ({error:true}));
    if (request!==missionRevision) return;
    if (error || typeof data!=='boolean') {
      missionStatus.textContent = 'Could not check mission status.';
      return;
    }
    if (missionComplete!==undefined && missionComplete!==data) void refreshPoints?.();
    missionComplete = data;
    missionCheck.classList.toggle('is-complete',data);
    missionStatus.textContent = data ? 'Completed today' : '0 / 1 completed';
  }

  function sync(accountClient,user,balanceRefresh) {
    ++missionRevision;
    missionComplete = undefined;
    refreshPoints = balanceRefresh;
    missionCheck.classList.remove('is-complete');
    missionStatus.textContent = 'Checking today’s results.';
    const request = ++revision;
    ++rankRevision;
    client = accountClient;
    viewer = user;
    visiting = Boolean(user && member && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(member) && member !== user.id);
    for (const item of document.querySelectorAll('[data-hq-own]')) item.hidden = visiting;
    const since = get('hq-member-since');
    const joined = new Date(user?.created_at ?? '');
    since.hidden = visiting || !Number.isFinite(joined.getTime());
    since.textContent = since.hidden ? '' : 'Member since '+joined.getUTCFullYear();
    get('hq-rank').hidden = true;
    get('hq-age-verified').hidden = visiting || !user?.app_metadata?.age_verified_at;
    get('hq-profile-art').dataset.character = 'neutral';
    characterStatus.textContent = '';
    characterSubmit.disabled = true;
    get('hq-profile-badges').hidden = true;
    get('hq-profile-badges').replaceChildren();
    delete view.dataset.rank;
    get('hq-matches').replaceChildren();
    get('hq-standings').replaceChildren();
    get('hq-reward-content').hidden = true;
    get('hq-arena-status').textContent = 'Loading matches…';
    get('hq-vault-status').textContent = 'Loading rewards…';
    get('hq-leaderboard-status').textContent = 'Loading 1v1 standings…';
    newsLoaded = false;
    showWall('posts');
    showView();
    if (!user || visiting) return;
    void refreshMission();
    void loadArena(request);
    void loadVault(request);
    void loadStandings(request);
  }

  get('hq-reward-image').addEventListener('error',event => { event.currentTarget.hidden = true; });
  for (const button of wallFilters) button.addEventListener('click',() => showWall(button.dataset.wallFilter));
  addEventListener('hashchange',showView);
  document.addEventListener('visibilitychange',refreshMission);
  setInterval(refreshMission,30000);
  window.hourClanHQ = {sync,profileLoaded};
})();
