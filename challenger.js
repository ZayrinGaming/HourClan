(() => {
  const $ = selector => document.querySelector(selector);
  const form = $('#challenge-form');
  const status = $('#challenge-status');
  const list = $('#challenge-list');
  const pageSize = 24;
  const artworkUrls = new Map();
  const savingArtwork = new Set();
  const readingCards = new WeakSet();
  const chosenChallenge = new URL(location.href).searchParams.get('challenge');
  let showChosen = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(chosenChallenge ?? '');
  const imageFormats = ['image/jpeg','image/png','image/webp'];
  let client;
  let member;
  let canRecord = false;
  let revision = 0;
  let listRequest = 0;
  let page = 0;
  let lastBoard = '';
  let pending;
  let posting = false;

  for (let index=0;index<28;index++) {
    const firefly = document.createElement('i');
    firefly.style.cssText = `--x:${Math.random()*100}%;--y:${Math.random()*100}%;--dx:${Math.random()*24-12}vw;--dy:${Math.random()*22-11}vh;--duration:${6+Math.random()*9}s;--delay:${-Math.random()*12}s`;
    $('#fireflies').append(firefly);
  }

  function node(tag,text,className) {
    const el = document.createElement(tag);
    el.textContent = text;
    if (className) el.className = className;
    return el;
  }

  function button(text,run) {
    const el = node('button',text,'button');
    el.type = 'button';
    el.addEventListener('click',run);
    return el;
  }

  async function validatePoster(file) {
    if (!file || !imageFormats.includes(file.type) || !file.size) return 'Choose a JPG, PNG, or WebP image.';
    if (file.size>4000000) return 'Choose an image that is 4 MB or smaller.';
    try {
      const bitmap = await createImageBitmap(file);
      bitmap.close();
      return '';
    } catch {
      return 'This image could not be opened. Choose another file.';
    }
  }

  async function artwork(id,method='GET',file) {
    const current = revision;
    const {data:{session}} = await client.auth.getSession();
    if (!session || session.user.id!==member?.id || current!==revision) return null;
    const response = await fetch('/api/challenger/art/'+id,{
      method,body:file,headers:{Authorization:'Bearer '+session.access_token}
    });
    if (!response.ok) {
      if (method==='GET') return null;
      const failure = await response.json().catch(()=>null);
      throw new Error(failure?.stage ?? 'connection');
    }
    const format = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
    if (!imageFormats.includes(format)) throw new Error('image-format');
    const blob = await response.blob();
    if (current!==revision) return null;
    const saved = artworkUrls.get(id);
    if (method==='GET' && (saved || savingArtwork.has(id))) return saved ?? null;
    if (saved) URL.revokeObjectURL(saved.url);
    const result = {url:URL.createObjectURL(blob),uploaded:response.headers.get('X-Artwork-Source')==='upload'};
    artworkUrls.set(id,result);
    return result;
  }

  function showArt(card,result) {
    const poster = card.querySelector('.challenge-poster');
    const image = poster.querySelector('img') ?? new Image();
    image.alt = result.uploaded ? 'Custom challenge artwork' : '';
    image.src = result.url;
    if (!image.parentElement) poster.prepend(image);
    poster.classList.toggle('custom-art',result.uploaded);
    poster.querySelector('.challenge-names').hidden = result.uploaded;
    card.querySelector('.challenge-caption').hidden = !result.uploaded;
    card.querySelectorAll('.art-action').forEach(control=>{ control.hidden = true; });
  }

  async function refreshCardArt(card) {
    const id = card.dataset.challenge;
    const saved = artworkUrls.get(id);
    if (saved) { showArt(card,saved); return; }
    if (readingCards.has(card) || savingArtwork.has(id)) return;
    readingCards.add(card);
    const result = await artwork(id).catch(()=>null);
    readingCards.delete(card);
    if (!card.isConnected || savingArtwork.has(id)) return;
    const available = artworkUrls.get(id) ?? result;
    if (available) showArt(card,available);
    else card.querySelectorAll('.art-action').forEach(control=>{ control.hidden = false; });
  }

  async function saveArt(id,file) {
    if (savingArtwork.has(id)) return;
    savingArtwork.add(id);
    const current = revision;
    const findCard = () => [...list.children].find(card=>card.dataset.challenge===id);
    findCard()?.querySelectorAll('.art-action').forEach(control=>{ control.disabled = true; });
    status.textContent = file ? 'Uploading artwork...' : 'Generating artwork...';
    let result;
    let error;
    try { result = await artwork(id,file ? 'PUT' : 'POST',file); }
    catch (failure) { error = failure; }
    if (current!==revision) return;
    savingArtwork.delete(id);
    const card = findCard();
    if (result) {
      if (card) showArt(card,result);
      status.textContent = 'Challenge posted with artwork.';
      return;
    }
    card?.querySelectorAll('.art-action').forEach(control=>{
      control.disabled = false;
      control.hidden = false;
    });
    const messages = {
      cooldown:'Artwork is on cooldown. Try again later.',
      'image-format':'The image format could not be read.',
      'file-size':'Choose an image that is 4 MB or smaller.',
      'artwork-exists':'This challenge already has artwork.'
    };
    status.textContent = 'Challenge posted. '+(messages[error?.message] ?? 'Artwork could not be saved. Try again from the challenge card.');
    if (card && error?.message==='artwork-exists') void refreshCardArt(card);
  }

  async function respond(challenge,decision,control) {
    const memberRevision = revision;
    control.disabled = true;
    try {
      const {error} = await client.rpc('respond_to_clan_challenge',{challenge_id:challenge.id,decision});
      if (error) throw error;
      if (memberRevision!==revision) return;
      status.textContent = decision==='accept' ? 'Your response was saved.' : 'Challenge removed.';
      await loadBoard();
      if (!list.children.length && page>0) { page--; await loadBoard(); }
    } catch {
      if (memberRevision===revision) status.textContent = 'Could not update the challenge. Try again.';
    } finally { control.disabled = false; }
  }

  function scheduleControls(challenge,schedule) {
    const section = node('div','','challenge-time');
    const time = schedule.starts_at && new Date(schedule.starts_at);
    if (time) section.append(node('p',(schedule.confirmed ? 'Scheduled: ' : 'Proposed: ')+time.toLocaleString(undefined,{
      dateStyle:'medium',timeStyle:'short'
    })));
    if (!schedule.can_schedule) return section;
    const label = node('label','Match date and time (your local time)');
    const input = document.createElement('input');
    input.type = 'datetime-local';
    label.append(input);
    const feedback = node('p','');
    feedback.setAttribute('role','status');
    async function save(start,control) {
      const current = revision;
      control.disabled = true;
      const {error} = await client.rpc('schedule_clan_challenge',{challenge:challenge.id,proposed_start:start,
        expected_proposal:schedule.proposal_id ?? null});
      if (current!==revision) return;
      if (error) {
        feedback.textContent = error.code==='22023' ? error.message : 'Could not save the match time.';
        control.disabled = false;
        return;
      }
      await loadBoard();
    }
    if (time && !schedule.confirmed && !schedule.your_confirmation && time.getTime()>Date.now()) {
      const accept = button('Confirm this time',()=>void save(null,accept));
      section.append(accept);
    }
    const propose = button(time ? 'Propose a different time' : 'Propose time',()=>{
      const date = new Date(input.value);
      if (!input.value || Number.isNaN(date.getTime()) || date.getTime()<=Date.now()) {
        feedback.textContent='Choose a date and time in the future.';
        input.focus();
        return;
      }
      void save(date.toISOString(),propose);
    });
    section.append(label,propose,feedback);
    return section;
  }

  function challengeCard(challenge,schedule) {
    const card = node('article','','challenge-card');
    card.dataset.challenge = challenge.id;
    const poster = node('div','','challenge-poster');
    const names = node('div','','challenge-names');
    const title = node('div','','challenge-title');
    const mode = challenge.mode.toUpperCase();
    title.append(node('span','CALL OF DUTY','challenge-game'),node('strong','HOUR CLAN','challenge-clan'),
      node('span',mode+' CHALLENGE','challenge-mode'));
    const logo = node('div','','challenge-logo');
    const mark = node('span','','challenge-mark');
    mark.setAttribute('aria-label','HOUR');
    const hourglass = node('i','','challenge-hourglass');
    hourglass.setAttribute('aria-hidden','true');
    mark.append(node('span','H'),hourglass,node('span','UR'));
    logo.append(mark,node('small','YOUR TIME IS TICKING'));
    const matchup = node('div','','challenge-matchup');
    const heading = node('h3','');
    const namesFor = players => {
      const team = node('span','','challenge-team');
      team.append(...players.map(player=>node('span',player)));
      return team;
    };
    heading.append(namesFor(challenge.team_one_names),node('span','VS','challenge-versus'),namesFor(challenge.team_two_names));
    matchup.append(heading,node('div','THE HOUR '+mode+' SERIES','challenge-series'));
    names.append(title,logo,matchup);
    poster.append(names);
    const controls = node('div','','challenge-actions');
    controls.append(node('p',challenge.status==='accepted' ? 'Accepted' : 'Awaiting responses'));
    if (schedule) controls.append(scheduleControls(challenge,schedule));
    if (challenge.your_action==='respond') {
      const yes=button('Accept',()=>void respond(challenge,'accept',yes));
      const no=button('Decline',()=>void respond(challenge,'decline',no));
      controls.append(yes,no);
    } else if (challenge.your_action) {
      const creator = challenge.your_action==='cancel';
      const withdraw=button(creator ? 'Cancel challenge' : 'Withdraw',
        ()=>void respond(challenge,creator ? 'cancel' : 'decline',withdraw));
      controls.append(withdraw);
    }
    if (canRecord) {
      const record = node('a','Record result','button');
      record.href = 'Bounties.html?challenge='+encodeURIComponent(challenge.id)+(challenge.mode === '2v2' ? '#challenge-results' : '#war-admin');
      controls.append(record);
    }
    if (challenge.can_generate) {
      const generate = button('Generate artwork',()=>void saveArt(challenge.id));
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.accept = imageFormats.join(',');
      picker.hidden = true;
      const upload = button('Upload artwork',()=>picker.click());
      for (const control of [generate,upload]) {
        control.classList.add('art-action');
        control.hidden = true;
      }
      picker.addEventListener('change',async ()=>{
        const current = revision;
        const file = picker.files[0];
        picker.value = '';
        if (!file) return;
        const issue = await validatePoster(file);
        if (current!==revision || !card.isConnected) return;
        if (issue) { status.textContent = issue; return; }
        void saveArt(challenge.id,file);
      });
      controls.append(generate,upload,picker);
    }
    const caption = node('h3',mode+' | '+challenge.team_one_names.join(' & ')+' vs '+challenge.team_two_names.join(' & '),'challenge-caption');
    caption.hidden = true;
    card.append(poster,caption,controls);
    return card;
  }

  async function loadBoard() {
    if (!member) return;
    const request = ++listRequest;
    const {data,error} = await client.rpc('list_clan_challenges',showChosen
      ? {chosen_id:chosenChallenge} : {page_offset:page*pageSize});
    if (request!==listRequest || !member) return;
    $('#challenge-back').hidden = page===0;
    $('#challenge-more').hidden = !!error || data.length<=pageSize;
    if (error) {
      $('#challenge-board-status').textContent = 'Could not load challenges.';
      return;
    }
    const visible = data.slice(0,pageSize);
    const accepted = visible.filter(challenge=>challenge.status==='accepted').map(challenge=>challenge.id);
    const times = accepted.length ? await client.rpc('read_clan_challenge_times',{challenge_ids:accepted}) : {data:[]};
    if (request!==listRequest || !member) return;
    $('#challenge-board-status').textContent = times.error ? 'Match scheduling could not load.'
      : data.length ? '' : showChosen ? 'This challenge is no longer active.' : 'No active challenges.';
    if (showChosen) {
      const all = button('View all challenges',()=>{ showChosen=false; page=0; void loadBoard(); });
      $('#challenge-board-status').append(' ',all);
    }
    const fingerprint = JSON.stringify([data,times.data,canRecord]);
    if (fingerprint!==lastBoard) {
      lastBoard = fingerprint;
      const shown = new Set(data.slice(0,pageSize).map(item=>item.id));
      for (const [id,result] of artworkUrls) {
        if (!shown.has(id)) { URL.revokeObjectURL(result.url); artworkUrls.delete(id); }
      }
      const schedules = new Map((times.data ?? []).map(schedule=>[schedule.challenge_id,schedule]));
      list.replaceChildren(...visible.map(challenge=>challengeCard(challenge,schedules.get(challenge.id))));
    }
    for (const card of list.children) {
      if (!card.querySelector('.challenge-poster img')) void refreshCardArt(card);
    }
  }

  async function loadMembers(current) {
    const members=[];
    for (let offset=0;;offset+=20) {
      const {data,error} = await client.rpc('find_clan_profiles',{page_offset:offset});
      if (current!==revision) return;
      if (error) { status.textContent = 'Could not load clan members.'; return; }
      members.push(...data.slice(0,20).filter(player=>player.user_id!==member.id));
      if (data.length<=20) break;
    }
    for (const field of [form.elements.partner,form.elements.opponent,form.elements.rival]) {
      field.replaceChildren(new Option('Select member',''),...members.map(player=>{
        const name = player.gamertag && player.gamertag!==player.account_name
          ? player.account_name+' ('+player.gamertag+')' : player.account_name;
        return new Option(name,player.user_id);
      }));
    }
  }

  form.elements.mode.addEventListener('change',()=>{
    const doubles = form.elements.mode.value==='2v2';
    $('#partner-field').hidden = $('#rival-field').hidden = !doubles;
    form.elements.partner.required = form.elements.rival.required = doubles;
  });
  const uploadField = $('#challenge-artwork-field');
  function syncArtworkChoice() {
    const upload = form.elements.artwork.value==='upload';
    uploadField.hidden = !upload;
    form.elements.poster.disabled = !upload;
    form.elements.poster.required = upload;
  }
  form.elements.artwork.addEventListener('change',syncArtworkChoice);
  syncArtworkChoice();

  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!member || posting) return;
    const current = revision;
    const fields=form.elements;
    const doubles = fields.mode.value==='2v2';
    const args = {
      match_mode:fields.mode.value,partner:doubles ? fields.partner.value : null,
      opponent:fields.opponent.value,second_opponent:doubles ? fields.rival.value : null
    };
    const chosen = [args.opponent,...(doubles?[args.partner,args.second_opponent]:[])];
    if (new Set(chosen).size!==chosen.length || chosen.some(id=>!id)) {
      status.textContent = 'Choose a different member for each slot.'; return;
    }
    const useUpload = fields.artwork.value==='upload';
    const file = useUpload ? fields.poster.files[0] : undefined;
    const fingerprint=JSON.stringify(args);
    if (pending?.fingerprint!==fingerprint) pending={fingerprint,id:crypto.randomUUID()};
    const submit=form.querySelector('button[type=submit]');
    posting = submit.disabled = true;
    status.textContent = '';
    try {
      if (useUpload) {
        const issue = await validatePoster(file);
        if (current!==revision) return;
        if (issue) { status.textContent = issue; return; }
      }
      const {data,error} = await client.rpc('create_clan_challenge',{request_id:pending.id,...args});
      if (error) throw error;
      if (current!==revision) return;
      pending=null;
      page=0;
      showChosen=false;
      fields.poster.value = '';
      void saveArt(data,file);
      try { await loadBoard(); }
      catch { $('#challenge-board-status').textContent = 'Could not refresh challenges.'; }
    } catch (error) {
      if (current===revision) status.textContent = error.code==='22023'
        ? error.message : 'Could not post the challenge. Try again.';
    } finally { posting = submit.disabled = false; }
  });

  $('#challenge-back').addEventListener('click',()=>{ if(page>0)page--; void loadBoard(); });
  $('#challenge-more').addEventListener('click',()=>{ page++; void loadBoard(); });
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void loadBoard();});
  setInterval(()=>{if(!document.hidden)void loadBoard();},20000);
  void window.hourClanAccount.observe({
    button:$('#account'),points:$('#points'),
    onReady(supabase) { client=supabase; },
    onError() { $('#challenge-session').textContent='Could not load the account service.'; },
    async onSession(user) {
      void window.hourClanDiscord.sync(client,user);
      const current=++revision;
      ++listRequest;
      member=user;
      canRecord=false;
      pending=null;
      lastBoard='';
      page=0;
      savingArtwork.clear();
      form.elements.poster.value = '';
      for (const result of artworkUrls.values()) URL.revokeObjectURL(result.url);
      artworkUrls.clear();
      list.replaceChildren();
      const create = $('#challenge-create');
      const openForm = Boolean(user && create.hidden && location.hash==='#challenge-create');
      create.hidden = $('#challenge-board').hidden = !user;
      $('#challenge-session').textContent = user ? '' : 'Sign in to challenge clan members and see active posters.';
      status.textContent='';
      if (!user) return;
      if (openForm) create.scrollIntoView();
      void loadMembers(current);
      const {data}=await client.rpc('can_admin_site_section',{section_name:'war-room'});
      if (current!==revision) return;
      canRecord=data===true;
      await loadBoard();
    }
  });
})();
