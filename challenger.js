(() => {
  const $ = selector => document.querySelector(selector);
  const form = $('#challenge-form');
  const status = $('#challenge-status');
  const list = $('#challenge-list');
  const pageSize = 24;
  const artworkUrls = new Map();
  const generating = new Set();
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

  async function artwork(id,method='GET') {
    const user = member?.id;
    const {data:{session}} = await client.auth.getSession();
    if (!session || session.user.id!==user || member?.id!==user) return null;
    const response = await fetch('/api/challenger/art/'+id,{
      method,headers:{Authorization:'Bearer '+session.access_token}
    });
    if (!response.ok) {
      if (method==='GET') return null;
      const failure = await response.json().catch(()=>null);
      throw new Error(failure?.detail ? failure.stage+': '+failure.detail : failure?.stage ?? 'connection');
    }
    const format = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
    if (!['image/jpeg','image/png','image/webp'].includes(format)) throw new Error('image-format');
    if (member?.id!==user) return null;
    const blob = await response.blob();
    if (member?.id!==user) return null;
    if (artworkUrls.has(id)) URL.revokeObjectURL(artworkUrls.get(id));
    const url = URL.createObjectURL(blob);
    artworkUrls.set(id,url);
    return url;
  }

  async function renderArtworkPreview(current) {
    if (!new URLSearchParams(location.search).has('art-preview')) return;
    const {data:owner} = await client.rpc('is_shop_owner');
    if (!owner || current!==revision) return;
    const panel = node('section','','panel');
    panel.id = 'artwork-preview';
    const output = node('p','');
    output.setAttribute('role','status');
    const preview = node('div','','challenge-poster');
    preview.hidden = true;
    const control = button('Generate private artwork preview',async()=>{
      control.disabled = true;
      output.textContent = 'Generating preview…';
      try {
        const url = await artwork('preview','POST');
        if (!url) throw new Error('connection');
        showArt(preview,url);
        await preview.querySelector('img').decode();
        preview.hidden = false;
        output.textContent = 'Artwork preview loaded.';
      } catch (error) {
        output.textContent = 'Artwork preview failed: '+error.message;
      } finally { control.disabled = false; }
    });
    panel.append(control,output,preview);
    document.querySelector('main').append(panel);
  }

  function showArt(poster,url) {
    if (!url || !poster?.isConnected) return;
    const existing = poster.querySelector('img');
    if (existing) { existing.src = url; return; }
    const image = new Image();
    image.alt = '';
    image.src = url;
    poster.prepend(image);
  }

  async function generateArt(id) {
    if (generating.has(id)) return;
    generating.add(id);
    const current = revision;
    const findCard = () => [...list.children].find(card => card.dataset.challenge === id);
    const readButton = () => findCard()?.querySelector('.generate-art');
    const control = readButton();
    if (control) { control.disabled = true; control.textContent = 'Generating artwork…'; }
    let url;
    let error;
    try { url = await artwork(id,'POST'); } catch (failure) { error=failure; }
    if (current!==revision) return;
    generating.delete(id);
    const updated = readButton();
    if (url) {
      showArt(findCard()?.querySelector('.challenge-poster'),url);
      if (updated) updated.hidden = true;
    } else {
      if (updated) { updated.disabled = false; updated.textContent = 'Retry artwork'; updated.hidden = false; }
      status.textContent = error?.message==='cooldown' ? 'Artwork is on cooldown. Try again later.'
        : 'Your challenge is posted. Artwork could not load. Use Retry artwork to try again.';
    }
  }

  async function respond(challenge,decision,control) {
    const memberRevision = revision;
    control.disabled = true;
    try {
      const {error} = await client.rpc('respond_to_clan_challenge',{challenge_id:challenge.id,decision});
      if (error) throw error;
      if (memberRevision!==revision) return;
      status.textContent = decision==='accept' ? 'Challenge accepted.' : 'Challenge removed.';
      await loadBoard();
      if (!list.children.length && page>0) { page--; await loadBoard(); }
    } catch {
      if (memberRevision===revision) status.textContent = 'Could not update the challenge. Try again.';
    } finally { control.disabled = false; }
  }

  function challengeCard(challenge) {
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
    const generate = button('Generate artwork',()=>void generateArt(challenge.id));
    generate.classList.add('generate-art');
    generate.hidden = true;
    if (challenge.can_generate) controls.append(generate);
    card.append(poster,controls);
    const existing = artworkUrls.get(challenge.id);
    if (existing) {
      const image = new Image();
      image.alt = '';
      image.src = existing;
      poster.prepend(image);
    } else if (!generating.has(challenge.id)) {
      void artwork(challenge.id).then(url=>{
        if (!card.isConnected) return;
        if (url) showArt(poster,url);
        else if (challenge.can_generate && !artworkUrls.has(challenge.id) && !generating.has(challenge.id)) generate.hidden = false;
      }).catch(()=>{if (card.isConnected && challenge.can_generate && !artworkUrls.has(challenge.id) && !generating.has(challenge.id)) generate.hidden = false;});
    }
    return card;
  }

  async function loadBoard() {
    if (!member) return;
    const request = ++listRequest;
    const {data,error} = await client.rpc('list_clan_challenges',{page_offset:page*pageSize});
    if (request!==listRequest || !member) return;
    $('#challenge-back').hidden = page===0;
    $('#challenge-more').hidden = !!error || data.length<=pageSize;
    if (error) {
      $('#challenge-board-status').textContent = 'Could not load challenges.';
      return;
    }
    $('#challenge-board-status').textContent = data.length ? '' : 'No active challenges.';
    const fingerprint = JSON.stringify([data,canRecord]);
    if (fingerprint===lastBoard) return;
    lastBoard = fingerprint;
    const shown = new Set(data.slice(0,pageSize).map(item=>item.id));
    for (const [id,url] of artworkUrls) {
      if (!shown.has(id)) { URL.revokeObjectURL(url); artworkUrls.delete(id); }
    }
    list.replaceChildren(...data.slice(0,pageSize).map(challengeCard));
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
    const fingerprint=JSON.stringify(args);
    if (pending?.fingerprint!==fingerprint) pending={fingerprint,id:crypto.randomUUID()};
    const submit=form.querySelector('button[type=submit]');
    posting = submit.disabled = true;
    status.textContent = '';
    try {
      const {data,error} = await client.rpc('create_clan_challenge',{request_id:pending.id,...args});
      if (error) throw error;
      if (current!==revision) return;
      pending=null;
      page=0;
      status.textContent = 'Challenge posted. Generating artwork…';
      await loadBoard();
      if (current===revision) {
        status.textContent = 'Challenge posted.';
        void generateArt(data);
      }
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
      const current=++revision;
      ++listRequest;
      member=user;
      canRecord=false;
      pending=null;
      lastBoard='';
      page=0;
      generating.clear();
      for (const url of artworkUrls.values()) URL.revokeObjectURL(url);
      artworkUrls.clear();
      list.replaceChildren();
      $('#artwork-preview')?.remove();
      $('#challenge-create').hidden = $('#challenge-board').hidden = !user;
      $('#challenge-session').textContent = user ? '' : 'Sign in to challenge clan members and see active posters.';
      status.textContent='';
      if (!user) return;
      void loadMembers(current);
      void renderArtworkPreview(current);
      const {data}=await client.rpc('can_admin_site_section',{section_name:'war-room'});
      if (current!==revision) return;
      canRecord=data===true;
      await loadBoard();
    }
  });
})();
