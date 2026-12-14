(() => {
  const $ = selector => document.querySelector(selector);
  const fireflies = $('#fireflies');
  for (let index=0;index<28;index++) {
    const firefly = document.createElement('i');
    firefly.style.cssText = `--x:${Math.random()*100}%;--y:${Math.random()*100}%;--dx:${Math.random()*24-12}vw;--dy:${Math.random()*22-11}vh;--duration:${6+Math.random()*9}s;--delay:${-Math.random()*12}s`;
    fireflies.append(firefly);
  }

  const form = $('#record-match');
  const challengeForm = $('#challenge-result-form');
  const challengeResultStatus = $('#challenge-result-status');
  const chosenChallenge = new URL(location.href).searchParams.get('challenge');
  let challengeRequest = 0;
  let pendingChallenge = null;
  const matches = $('#recent-matches');
  const matchStatus = $('#match-status');
  const pageSize = 12;
  let players = [];
  let playerNames = new Map();
  let client;
  let refreshBalance;
  let session;
  let authRevision = 0;
  let matchesRevision = 0;
  let boardRevision = 0;
  let page = 0;
  let pending = null;

  function node(tag,text) {
    const value = document.createElement(tag);
    value.textContent = text;
    return value;
  }

  function renderPlayers() {
    const filter = $('#player-search').value.trim().toLowerCase();
    const records = $('#records');
    const tags = $('#dog-tags');
    records.replaceChildren();
    tags.replaceChildren();
    const filtered = players.filter(player => player.tag_key.includes(filter));
    $('#players-status').textContent = filtered.length ? '' : 'No matching players.';
    for (const p of filtered) {
      const record = node('tr','');
      const dogTag = node('tr','');
      const player = node('th',p.gamertag);
      const recipient = node('th',p.gamertag);
      player.scope = recipient.scope = 'row';
      record.append(player,...[p.win_streak,p.loss_streak,p.wins,p.losses,p.draws].map(n => node('td',n)));
      dogTag.append(recipient,node('td',p.dog_tags));
      records.append(record);
      tags.append(dogTag);
    }
  }

  async function loadPlayers() {
    const revision = ++boardRevision;
    const all = [];
    for (let skip=0;;skip+=250) {
      const {data,error} = await client.from('war_room_players').select('*').order('tag_key').range(skip,skip+249);
      if (revision !== boardRevision) return;
      if (error) {
        $('#players-status').textContent = 'Could not load player records.';
        $('#bounties').textContent = 'Could not load bounties.';
        return;
      }
      all.push(...data);
      if (data.length < 250) break;
    }
    players = all;
    playerNames = new Map(players.map(player => [player.tag_key,player.gamertag]));
    $('#gamertags').replaceChildren(...players.map(player => new Option(player.gamertag)));
    const active = players.filter(player => player.win_streak >= 5).sort((a,b) => b.win_streak-a.win_streak);
    $('#bounties').replaceChildren(...active.map(player => {
      const card = node('article','');
      card.append(node('strong',player.gamertag),node('span',player.win_streak+' straight wins'));
      return card;
    }));
    if (!active.length) $('#bounties').textContent = 'No active bounties yet.';
    renderPlayers();
  }

  async function loadMatches() {
    const revision = ++matchesRevision;
    const first = page*pageSize;
    const {data,error} = await client.from('war_room_matches').select('*')
      .order('recorded_at',{ascending:false}).order('id',{ascending:false}).range(first,first+pageSize);
    if (revision !== matchesRevision) return;
    matches.replaceChildren();
    $('#matches-back').hidden = page === 0;
    $('#matches-more').hidden = error || data.length <= pageSize;
    $('#matches-status').textContent = error ? 'Could not load matches.' : data.length ? '' : 'No matches recorded here yet. Earlier results are included in the player records.';
    for (const match of (data ?? []).slice(0,pageSize)) {
      const one = playerNames.get(match.player_one) || match.player_one;
      const two = playerNames.get(match.player_two) || match.player_two;
      const outcome = match.outcome === 'draw' ? one+' drew with '+two
        : match.outcome === 'one' ? one+' defeated '+two : two+' defeated '+one;
      const day = new Date(match.recorded_at).toLocaleDateString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',year:'numeric'});
      matches.append(node('li',outcome+(match.claimed_bounty ? ' · Bounty claimed' : '')+' · '+day));
    }
  }

  form.addEventListener('submit',async event => {
    event.preventDefault();
    if (!session || $('#war-admin').hidden) return;
    const revision = authRevision;
    const first = form.elements.one.value.trim();
    const second = form.elements.two.value.trim();
    const outcome = form.elements.outcome.value;
    if (!first || !second || first.toLowerCase() === second.toLowerCase()) {
      matchStatus.textContent = 'Enter two different gamertags.'; return;
    }
    const fingerprint = JSON.stringify([first,second,outcome]);
    if (pending?.fingerprint !== fingerprint) pending = {fingerprint,id:crypto.randomUUID()};
    const submit = form.querySelector('button[type=submit]');
    submit.disabled = true;
    try {
      const {data,error} = await client.rpc('record_war_room_match',{
        request_id:pending.id,first_tag:first,second_tag:second,result:outcome
      });
      if (error) throw error;
      if (revision !== authRevision) return;
      pending = null;
      form.reset();
      matchStatus.textContent = data === 'awarded' ? 'Match recorded. Winner earned 100 Clan-Points.'
        : data === 'unlinked' ? 'Match recorded. The winner has no confirmed account linked to that gamertag.' : 'Draw recorded. Both streaks were preserved.';
      page = 0;
      await loadPlayers();
      void loadMatches();
      void refreshBalance();
      void loadChallenges();
    } catch { if (revision === authRevision) matchStatus.textContent = 'Could not confirm the result. Retry with the same players and outcome.'; }
    finally { submit.disabled = false; }
  });

  async function loadChallenges() {
    const request = ++challengeRequest;
    const control = challengeForm.elements.challenge;
    const selected = control.value || chosenChallenge;
    const choices = [];
    for (let skip=0;;skip+=24) {
      const {data,error} = await client.rpc('list_clan_challenges',{page_offset:skip});
      if (request!==challengeRequest) return;
      if (error) { challengeResultStatus.textContent = 'Could not load challenges.'; return; }
      choices.push(...data.slice(0,24).map(item=>new Option(
        item.mode+' · '+item.team_one_names.join(' & ')+' vs '+item.team_two_names.join(' & '),item.id
      )));
      if (data.length<=24) break;
    }
    control.replaceChildren(new Option(choices.length ? 'Select a challenge' : 'No active challenges',''),...choices);
    if (choices.some(option=>option.value===selected)) control.value=selected;
    challengeForm.querySelector('button[type=submit]').disabled = !choices.length;
  }

  challengeForm.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!session || $('#challenge-results').hidden) return;
    const current=authRevision;
    const challenge=challengeForm.elements.challenge.value;
    const outcome=challengeForm.elements.outcome.value;
    if (!challenge || !outcome) return;
    const fingerprint=JSON.stringify([challenge,outcome]);
    if (pendingChallenge?.fingerprint!==fingerprint) pendingChallenge={fingerprint,id:crypto.randomUUID()};
    const submit=challengeForm.querySelector('button[type=submit]');
    submit.disabled=true;
    let recorded=false;
    try {
      const {data,error}=await client.rpc('submit_clan_challenge_result',{
        challenge_id:challenge,request_id:pendingChallenge.id,result:outcome
      });
      if (error) throw error;
      if (current!==authRevision) return;
      recorded=true;
      pendingChallenge=null;
      challengeForm.reset();
      challengeResultStatus.textContent=data==='missing-gamertag'
        ? 'Challenge closed. Both players need linked gamertags to update the 1v1 records.'
        : data==='awarded' ? 'Challenge closed. Winner earned 100 Clan-Points.'
        : 'Result recorded. The challenge poster was removed.';
      page=0;
      await loadPlayers();
      void loadMatches();
      void refreshBalance();
    } catch {
      if (current===authRevision) challengeResultStatus.textContent='Could not confirm the challenge result. Try again.';
    } finally {
      if (current===authRevision) {
        if (recorded) await loadChallenges();
        else submit.disabled=false;
      }
    }
  });

  $('#player-search').addEventListener('input',renderPlayers);
  $('#matches-back').addEventListener('click',() => { page--; void loadMatches(); });
  $('#matches-more').addEventListener('click',() => { page++; void loadMatches(); });
  void window.hourClanAccount.observe({
    button:$('#account'),points:$('#points'),
    onReady(supabase,refresh) {
      client = supabase; refreshBalance = refresh;
      void loadPlayers().then(loadMatches);
    },
    onError() { $('#bounties').textContent = 'War Room unavailable. Try again later.'; },
    async onSession(user) {
      const revision = ++authRevision;
      session = user;
      $('#war-admin').hidden = $('#challenge-results').hidden = true;
      ++challengeRequest;
      if (!user) {
        matchStatus.textContent = challengeResultStatus.textContent = '';
        form.reset(); challengeForm.reset(); pending = pendingChallenge = null; return;
      }
      const {data,error} = await client.rpc('can_admin_site_section',{section_name:'war-room'});
      if (revision !== authRevision) return;
      $('#war-admin').hidden = $('#challenge-results').hidden = !!error || data !== true;
      if (!error && data===true) void loadChallenges();
    }
  });
})();
