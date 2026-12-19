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
  let chosenChallenge = new URL(location.href).searchParams.get('challenge');
  const pendingResults = new Map();
  const submitting = new Set();
  let challengeRequest = 0;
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
    $('#players-status').textContent = filtered.length ? '' : filter ? 'No matching players.' : 'No registered players yet.';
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
      const {data,error} = await client.from('war_room_registered_players').select('*').order('tag_key').range(skip,skip+249);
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
    const {data,error} = await client.from('war_room_registered_matches').select('*')
      .order('recorded_at',{ascending:false}).order('id',{ascending:false}).range(first,first+pageSize);
    if (revision !== matchesRevision) return;
    matches.replaceChildren();
    $('#matches-back').hidden = page === 0;
    $('#matches-more').hidden = error || data.length <= pageSize;
    $('#matches-status').textContent = error ? 'Could not load matches.' : data.length ? '' : 'No 1v1 matches between registered players yet.';
    for (const match of (data ?? []).slice(0,pageSize)) {
      const one = playerNames.get(match.player_one) || match.player_one;
      const two = playerNames.get(match.player_two) || match.player_two;
      const outcome = match.outcome === 'draw' ? one+' drew with '+two
        : match.outcome === 'one' ? one+' defeated '+two : two+' defeated '+one;
      const day = new Date(match.recorded_at).toLocaleDateString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',year:'numeric'});
      matches.append(node('li',outcome+(match.claimed_bounty ? ' · Bounty claimed' : '')+' · '+day));
    }
  }

  function syncOneOnOneFields() {
    const manual = !form.elements.challenge.value;
    form.querySelector('.manual-players').hidden = !manual;
    for (const player of [form.elements.one,form.elements.two]) {
      player.disabled = !manual;
      player.required = manual;
    }
  }

  function renderChallengeOptions(target,items,manual) {
    const control = target.elements.challenge;
    const selected = control.value || chosenChallenge;
    const empty = manual ? 'Enter gamertags manually' : items.length ? 'Select a 2v2 challenge' : 'No active 2v2 challenges';
    control.replaceChildren(new Option(empty,''),...items.map(item=>new Option(
      item.team_one_names.join(' & ')+' vs '+item.team_two_names.join(' & '),item.id
    )));
    const hasSelection = items.some(item=>item.id===selected);
    if (hasSelection) control.value = selected;
    control.disabled = !manual && !items.length;
    target.querySelector('button[type=submit]').disabled = submitting.has(target) || (!manual && !items.length);
    return hasSelection && selected===chosenChallenge;
  }

  async function loadChallenges() {
    const request = ++challengeRequest;
    const choices = [];
    for (let skip=0;;skip+=24) {
      const {data,error} = await client.rpc('list_clan_challenges',{page_offset:skip});
      if (request!==challengeRequest) return;
      if (error) { challengeResultStatus.textContent = 'Could not load challenges.'; return; }
      choices.push(...data.slice(0,24));
      if (data.length<=24) break;
    }
    const oneSelected = renderChallengeOptions(form,choices.filter(item=>item.mode==='1v1'),true);
    const twoSelected = renderChallengeOptions(challengeForm,choices.filter(item=>item.mode==='2v2'),false);
    syncOneOnOneFields();
    if (oneSelected || twoSelected) {
      (oneSelected ? form : challengeForm).closest('section').scrollIntoView({block:'start'});
    }
    chosenChallenge = null;
  }

  function resultMessage(data,challenge) {
    if (data==='missing-gamertag') return 'Challenge closed. Both players need linked gamertags to update the 1v1 records.';
    if (data==='awarded') return (challenge ? 'Challenge closed.' : 'Match recorded.')+' Winner earned 100 Clan-Points.';
    if (data==='unlinked') return 'Match recorded. The winner has no confirmed account linked to that gamertag.';
    if (challenge) return 'Result recorded. The challenge poster was removed.';
    return 'Draw recorded. Both streaks were preserved.';
  }

  form.elements.challenge.addEventListener('change',syncOneOnOneFields);
  for (const [target,status] of [[form,matchStatus],[challengeForm,challengeResultStatus]]) {
    target.addEventListener('submit',async event=>{
      event.preventDefault();
      if (!session || target.closest('section').hidden || submitting.has(target)) return;
      const current=authRevision;
      const challenge=target.elements.challenge.value;
      const result=target.elements.outcome.value;
      if (!result || (target===challengeForm && !challenge)) return;
      let args={challenge_id:challenge,result};
      if (!challenge) {
        const first = target.elements.one.value.trim();
        const second = target.elements.two.value.trim();
        if (!first || !second || first.toLowerCase()===second.toLowerCase()) {
          status.textContent='Enter two different gamertags.'; return;
        }
        args={first_tag:first,second_tag:second,result};
      }
      const fingerprint=JSON.stringify(args);
      if (pendingResults.get(target)?.fingerprint!==fingerprint) {
        pendingResults.set(target,{fingerprint,id:crypto.randomUUID()});
      }
      const submit=target.querySelector('button[type=submit]');
      submitting.add(target);
      submit.disabled=true;
      try {
        const {data,error}=await client.rpc(challenge ? 'submit_clan_challenge_result' : 'record_war_room_match',{
          request_id:pendingResults.get(target).id,...args
        });
        if (error) throw error;
        if (current!==authRevision) return;
        pendingResults.delete(target);
        if (challenge) target.elements.challenge.querySelectorAll('option').forEach(option=>{
          if (option.value===challenge) option.remove();
        });
        target.reset();
        syncOneOnOneFields();
        status.textContent=resultMessage(data,challenge);
        if (target===form) {
          page=0;
          await loadPlayers();
          void loadMatches();
          void refreshBalance();
        }
      } catch {
        if (current===authRevision) status.textContent='Could not confirm the result. Retry with the same match and outcome.';
      } finally {
        submitting.delete(target);
        if (current===authRevision) {
          submit.disabled=target===challengeForm && target.elements.challenge.options.length<=1;
          void loadChallenges();
        }
      }
    });
  }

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
      void window.hourClanDiscord.sync(client,user);
      const revision = ++authRevision;
      session = user;
      $('#war-admin').hidden = $('#challenge-results').hidden = true;
      ++challengeRequest;
      if (!user) {
        matchStatus.textContent = challengeResultStatus.textContent = '';
        form.reset(); challengeForm.reset(); pendingResults.clear(); syncOneOnOneFields(); return;
      }
      const {data,error} = await client.rpc('can_admin_site_section',{section_name:'war-room'});
      if (revision !== authRevision) return;
      $('#war-admin').hidden = $('#challenge-results').hidden = !!error || data !== true;
      if (!error && data===true) void loadChallenges();
    }
  });
})();
