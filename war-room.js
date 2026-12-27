(() => {
  const $ = selector => document.querySelector(selector);
  const fireflies = $('#fireflies');
  for (let index=0;index<28;index++) {
    const firefly = document.createElement('i');
    firefly.style.cssText = `--x:${Math.random()*100}%;--y:${Math.random()*100}%;--dx:${Math.random()*24-12}vw;--dy:${Math.random()*22-11}vh;--duration:${6+Math.random()*9}s;--delay:${-Math.random()*12}s`;
    fireflies.append(firefly);
  }

  const form = $('#record-match');
  const bountyForm = $('#fund-player-bounty');
  const bountyTarget = bountyForm.elements.target;
  const bountyAmount = bountyForm.elements.amount;
  const bountySubmit = bountyForm.querySelector('button');
  const bountyStatus = $('#bounty-funding-status');
  const betForm = $('#fund-match-bet');
  const betSelect = betForm.elements.match;
  const betSide = betForm.elements.side;
  const betAmount = betForm.elements.amount;
  const betSubmit = betForm.querySelector('button');
  const betStatus = $('#match-bet-status');
  const bountyMode = $('#bounty-mode');
  const cassinoTag = $('#cassino-dog-tag');
  const pointFormat = new Intl.NumberFormat('en-US');
  let bountyBusy = false;
  let bountyPending;
  let potLoad = 0;
  let lastBountyBoard;
  let matchBetMode = false;
  let matchBetLoad = 0;
  let matchBetBusy = false;
  let matchBetSnapshot;
  let eligibleBets = new Map();
  const challengeForm = $('#challenge-result-form');
  const challengeResultStatus = $('#challenge-result-status');
  let chosenChallenge = new URL(location.href).searchParams.get('challenge');
  const pendingResults = new Map();
  const submitting = new Set();
  let challengeRequest = 0;
  const matches = $('#recent-matches');
  const matchDeleteStatus = $('#match-delete-status');
  const deletingMatches = new Set();
  let canDeleteMatch = false;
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
    const savedTarget = bountyTarget.value;
    bountyTarget.replaceChildren(new Option('Choose a player',''),...players.map(player=>new Option(player.gamertag,player.tag_key)));
    if (playerNames.has(savedTarget)) bountyTarget.value = savedTarget;
    bountyTarget.disabled = bountySubmit.disabled = !players.length || bountyBusy;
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

  async function loadBountyPots() {
    const revision = ++potLoad;
    let rows;
    try {
      const {data,error} = await client.rpc('list_clan_player_bounties');
      if (!error) rows = data;
    } catch { /* Show the load error below. */ }
    if (revision!==potLoad || !session) return;
    const board = $('#player-bounty-pots');
    if (!rows) {
      if (lastBountyBoard===undefined) board.textContent = 'Could not load bounty pots.';
      return;
    }
    const snapshot = JSON.stringify(rows);
    if (snapshot===lastBountyBoard) return;
    if (lastBountyBoard!==undefined) void refreshBalance();
    lastBountyBoard = snapshot;
    const cards = rows.filter(pot=>!pot.paid_at).map(pot=>{
      const card = node('article','');
      card.append(node('strong',pot.gamertag),node('span',pointFormat.format(pot.points)+' Clan-Points'));
      if (pot.tag_key) {
        const add = node('button','Add points');
        add.type = 'button';
        add.className = 'button';
        add.addEventListener('click',()=>{
          bountyTarget.value = pot.tag_key;
          bountyAmount.focus();
        });
        card.append(add);
      }
      return card;
    });
    board.replaceChildren(...cards);
    if (!cards.length) board.textContent='No player-funded bounties yet.';
    const paid = rows.filter(pot=>pot.paid_at).slice(0,8);
    $('#player-bounty-paid').replaceChildren(...paid.map(pot=>
      node('li',(pot.winner || 'Clan member')+' won '+pointFormat.format(pot.points)+' Clan-Points by beating '+pot.gamertag+'.')));
    $('#player-bounty-results').hidden = !paid.length;
  }

  function betMatchName(match) {
    return match.mode+' · '+match.team_one.join(' & ')+' vs '+match.team_two.join(' & ');
  }

  function updateBetFields() {
    betSelect.disabled = matchBetBusy || !eligibleBets.size;
    betSide.disabled = betAmount.disabled = matchBetBusy || !eligibleBets.has(betSelect.value);
    betSubmit.disabled = betSide.disabled || !betSide.value;
  }

  function updateBetSides() {
    const selected = eligibleBets.get(betSelect.value);
    const previous = betSide.dataset.match===betSelect.value ? betSide.value : '';
    betSide.dataset.match = betSelect.value;
    betSide.replaceChildren(new Option(selected ? 'Choose a side' : 'Choose a challenge first',''));
    if (selected) {
      for (const [side,names] of [['one',selected.team_one],['two',selected.team_two]]) {
        if (!selected.your_side || selected.your_side===side) betSide.add(new Option(names.join(' & '),side));
      }
      betSide.value = selected.your_side || previous;
    }
    updateBetFields();
  }
  betSelect.addEventListener('change',updateBetSides);
  betSide.addEventListener('change',updateBetFields);

  async function loadMatchBets() {
    const revision = ++matchBetLoad;
    const member = session?.id;
    if (!member) return;
    let rows;
    try {
      const {data,error} = await client.rpc('list_clan_match_predictions');
      if (!error) rows = data;
    } catch { /* Keep the previous result if a refresh fails. */ }
    if (revision!==matchBetLoad || session?.id!==member) return;
    const board = $('#match-bet-pots');
    if (!rows) {
      if (matchBetSnapshot===undefined) board.textContent = 'Could not load match pots. Try again in a moment.';
      return;
    }
    const snapshot = JSON.stringify(rows);
    if (snapshot===matchBetSnapshot) return;
    if (matchBetSnapshot!==undefined) void refreshBalance();
    matchBetSnapshot = snapshot;
    const eligible = rows.filter(match=>match.status==='accepted');
    eligibleBets = new Map(eligible.map(match=>[match.id,match]));
    const selection = betSelect.value;
    betSelect.replaceChildren(new Option(eligible.length ? 'Choose a challenge' : 'No accepted challenges',''),
      ...eligible.map(match=>new Option(betMatchName(match),match.id)));
    if (eligible.some(match=>match.id===selection)) betSelect.value=selection;
    updateBetSides();
    const cards = rows.filter(match=>!match.finished_at).map(match=>{
      const card = node('article','');
      card.append(node('strong',betMatchName(match)),node('span','Jackpot: '+pointFormat.format(match.points)+' Clan-Points'));
      if (match.your_side) {
        const pick = match.your_side==='one' ? match.team_one : match.team_two;
        card.append(node('small','Your pick: '+pick.join(' & ')+' · '+pointFormat.format(match.your_points)+' Clan-Points'));
      }
      if (match.status==='accepted') {
        const add = node('button',match.your_side ? 'Add to bet' : 'Pick a side');
        add.type = 'button';
        add.className = 'button';
        add.addEventListener('click',()=>{
          if (matchBetBusy) return;
          betSelect.value = match.id;
          updateBetSides();
          (match.your_side ? betAmount : betSide).focus();
        });
        card.append(add);
      } else {
        card.append(node('small','Waiting for players to accept.'));
      }
      return card;
    });
    board.replaceChildren(...cards);
    if (!cards.length) board.textContent = 'No accepted matches to bet on. Members can create and accept challenges on the Challenger page.';
    const recent = rows.filter(match=>match.finished_at && match.points>0).slice(0,8);
    $('#match-bet-paid').replaceChildren(...recent.map(match=>{
      let outcome;
      if (match.refunded) {
        outcome = pointFormat.format(match.points)+' Clan-Points returned to bettors.';
      } else {
        const winner = match.outcome==='one' ? match.team_one : match.team_two;
        const bettors = match.correct_count===1 ? '1 correct bettor' : pointFormat.format(match.correct_count)+' correct bettors';
        outcome = winner.join(' & ')+' won. '+pointFormat.format(match.points)+' Clan-Points paid to '+bettors+'.';
        if (match.your_payout>0) outcome += ' You received '+pointFormat.format(match.your_payout)+' Clan-Points.';
      }
      return node('li',betMatchName(match)+' · '+outcome);
    }));
    $('#match-bet-results').hidden = !recent.length;
  }

  bountyMode.addEventListener('click',()=>{
    matchBetMode = !matchBetMode;
    $('#player-bounties-title').textContent = matchBetMode ? 'Bet-Bounties' : 'Clan-Points Bounties';
    bountyMode.textContent = matchBetMode ? 'Clan-Points Bounties' : 'Bet-Bounties';
    $('#player-bounties-view').hidden = matchBetMode;
    $('#match-bets-view').hidden = !matchBetMode;
    if (matchBetMode) void loadMatchBets();
  });

  betForm.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!session || matchBetBusy || !betForm.reportValidity()) return;
    const member = session.id;
    const match_id = betSelect.value;
    const side = betSide.value;
    const amount = Number(betAmount.value);
    if (!eligibleBets.has(match_id) || !side || !Number.isInteger(amount) || amount<1 || amount>2147483647) return;
    const key = 'hourclan:match-bet:'+member;
    let pending;
    try { pending = JSON.parse(sessionStorage.getItem(key)); } catch {}
    if (pending?.match_id!==match_id || pending?.side!==side || pending?.amount!==amount) {
      pending = {request_id:crypto.randomUUID(),match_id,side,amount};
    }
    try { sessionStorage.setItem(key,JSON.stringify(pending)); } catch {}
    matchBetBusy = true;
    updateBetFields();
    betStatus.textContent = 'Confirming your bet.';
    try {
      const {error} = await client.rpc('place_clan_match_prediction',pending);
      if (session?.id!==member) return;
      if (error && !['P0001','P0002','22023','23514'].includes(error.code)) throw error;
      try { sessionStorage.removeItem(key); } catch {}
      if (error) {
        betStatus.textContent = error.code==='P0001' ? 'You don’t have enough Clan-Points.'
          : error.code==='P0002' ? 'That challenge is no longer accepting bets.'
          : error.code==='23514' ? 'You already picked the other side.' : 'Choose a challenge, a side, and a valid amount.';
      } else {
        betStatus.textContent = 'Bet placed for '+pointFormat.format(amount)+' Clan-Points.';
        betAmount.value = '';
        void refreshBalance();
      }
      void loadMatchBets();
    } catch {
      if (session?.id===member) betStatus.textContent = 'Could not confirm the bet. Retry with the same match, side, and amount.';
    } finally {
      if (session?.id===member) {
        matchBetBusy = false;
        updateBetFields();
      }
    }
  });

  bountyForm.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!session || bountyBusy || !bountyForm.reportValidity()) return;
    const member = session.id;
    const revision = authRevision;
    const target_tag = bountyTarget.value;
    const amount = Number(bountyAmount.value);
    if (!playerNames.has(target_tag) || !Number.isSafeInteger(amount) || amount<1) return;
    const key = 'hourclan:bounty-funding:'+member;
    let pending = bountyPending;
    try { pending ??= JSON.parse(sessionStorage.getItem(key)); } catch {}
    if (pending?.target_tag!==target_tag || pending?.amount!==amount) {
      pending = {request_id:crypto.randomUUID(),target_tag,amount};
    }
    bountyPending = pending;
    try { sessionStorage.setItem(key,JSON.stringify(pending)); } catch {}
    bountyBusy = true;
    bountySubmit.disabled = true;
    bountyStatus.textContent='Confirming your contribution…';
    try {
      const {error} = await client.rpc('fund_clan_player_bounty',pending);
      if (revision!==authRevision) return;
      if (error && !['P0001','P0002','22023'].includes(error.code)) throw error;
      bountyPending = undefined;
      try { sessionStorage.removeItem(key); } catch {}
      if (error) {
        bountyStatus.textContent = error.code==='P0001' ? 'You don’t have enough Clan-Points.'
          : error.code==='P0002' ? 'That player is no longer available.'
          : 'Choose another registered player and enter a valid amount.';
        return;
      }
      bountyStatus.textContent=pointFormat.format(amount)+' Clan-Points added to '+playerNames.get(target_tag)+'’s bounty.';
      bountyAmount.value='';
      void refreshBalance();
      void loadBountyPots();
    } catch {
      if (revision===authRevision) bountyStatus.textContent='Could not confirm the contribution. Retry with the same player and amount.';
    } finally {
      if (revision===authRevision) {
        bountyBusy = false;
        bountySubmit.disabled = false;
      }
    }
  });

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
      const row = document.createElement('li');
      row.append(node('span',outcome+(match.claimed_bounty ? ' · Bounty claimed' : '')+' · '+day));
      if (canDeleteMatch) {
        const button = node('button','Delete');
        button.className = 'button war-match-delete';
        button.type = 'button';
        button.disabled = deletingMatches.has(match.id);
        button.setAttribute('aria-label','Delete match: '+outcome);
        button.addEventListener('click',() => void deleteMatch(match.id,outcome,button));
        row.append(button);
      }
      matches.append(row);
    }
  }

  async function deleteMatch(id,outcome,button) {
    if (!canDeleteMatch || deletingMatches.has(id)) return;
    if (!window.confirm('Delete this 1v1 result?\n\n'+outcome+'\n\nAny points awarded for this result will be reversed.')) return;
    const revision = authRevision;
    deletingMatches.add(id);
    button.disabled = true;
    matchDeleteStatus.textContent = 'Deleting match…';
    try {
      const {data,error} = await client.rpc('void_war_room_match',{match_key:id});
      if (error || data!==true) throw error ?? new Error('Match deletion was not confirmed.');
      if (revision!==authRevision) return;
      page = 0;
      matchDeleteStatus.textContent = 'Match deleted.';
      if (matchBetMode) void loadMatchBets();
      await Promise.all([loadPlayers().then(loadMatches),loadBountyPots(),refreshBalance(),loadChallenges()]);
    } catch {
      if (revision===authRevision) matchDeleteStatus.textContent = 'Could not confirm the update. Reload the page to check the match.';
    } finally {
      deletingMatches.delete(id);
      button.disabled = false;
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
        if (matchBetMode) void loadMatchBets();
        void refreshBalance();
        if (target===form) {
          page=0;
          void loadBountyPots();
          await loadPlayers();
          void loadMatches();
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
  cassinoTag.addEventListener('click',()=>{
    if (!session) return;
    try {
      sessionStorage.setItem('hourclan:cassino-entry',JSON.stringify({
        memberId:session.id,
        expiresAt:Date.now()+60000
      }));
    } catch {
      const status = $('#cassino-entry-status');
      status.textContent = 'The Casino entrance needs browser storage. Enable it and try the tag again.';
      status.hidden = false;
      return;
    }
    if (window.top!==window && new URLSearchParams(location.search).get('embed')==='1') {
      window.top.location.hash = '#cassino';
    } else {
      location.assign('Cassino.html');
    }
  });
  $('#matches-back').addEventListener('click',() => { page--; void loadMatches(); });
  $('#matches-more').addEventListener('click',() => { page++; void loadMatches(); });
  function refreshVisibleBounties() {
    if (!session || document.hidden) return;
    void loadBountyPots();
    if (matchBetMode) void loadMatchBets();
  }
  document.addEventListener('visibilitychange',refreshVisibleBounties);
  window.addEventListener('pageshow',event=>{ if (event.persisted) refreshVisibleBounties(); });
  window.setInterval(refreshVisibleBounties,10000);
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
      canDeleteMatch = false;
      matches.querySelectorAll('.war-match-delete').forEach(button => button.remove());
      matchDeleteStatus.textContent = '';
      if (session?.id!==user?.id) {
        lastBountyBoard = matchBetSnapshot = undefined;
        eligibleBets = new Map();
        matchBetBusy = false;
        betForm.reset();
        betSelect.replaceChildren(new Option('Loading challenges',''));
        updateBetSides();
        betStatus.textContent = '';
        $('#match-bet-pots').textContent = 'Loading match pots.';
        $('#match-bet-results').hidden = true;
      }
      session = user;
      cassinoTag.hidden = !user;
      bountyBusy = false;
      bountyPending = undefined;
      if (user) void loadBountyPots();
      if (user && matchBetMode) void loadMatchBets();
      $('#war-admin').hidden = $('#challenge-results').hidden = true;
      ++challengeRequest;
      if (!user) {
        matchStatus.textContent = challengeResultStatus.textContent = '';
        form.reset(); challengeForm.reset(); pendingResults.clear(); syncOneOnOneFields(); return;
      }
      const {data,error} = await client.rpc('can_admin_site_section',{section_name:'war-room'});
      if (revision !== authRevision) return;
      canDeleteMatch = !error && data===true;
      $('#war-admin').hidden = $('#challenge-results').hidden = !canDeleteMatch;
      if (canDeleteMatch) {
        void loadChallenges();
        void loadMatches();
      }
    }
  });
})();
