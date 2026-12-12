(() => {
  const $ = selector => document.querySelector(selector);
  const section = $('#clan-profile');
  const target = new URL(location.href).searchParams.get('member');
  const profileForm = $('#edit-clan-profile');
  const wallForm = $('#wall-form');
  const wallStatus = $('#wall-status');
  let signedIn;
  let client;
  let viewed;
  let revision = 0;
  let wallOffset = 0;
  let peopleOffset = 0;
  let peopleRequest = 0;
  let wallRequest = 0;

  function element(tag,value) {
    const node = document.createElement(tag);
    node.textContent = value;
    return node;
  }

  function action(label, handler) {
    const button = element('button',label);
    button.type = 'button';
    button.className = 'button';
    button.addEventListener('click',handler);
    return button;
  }

  async function loadWall() {
    const request = ++wallRequest;
    const {data,error} = await client.rpc('read_clan_wall',{member:viewed,page_offset:wallOffset});
    if (request !== wallRequest || !signedIn) return;
    const items = $('#wall-items');
    items.replaceChildren();
    $('#wall-prev').hidden = wallOffset === 0;
    $('#wall-next').hidden = error || data.length <= 15;
    if (error || !data.length) {
      items.textContent = error ? 'Wall posts are unavailable.' : 'No wall posts yet.';
      return;
    }
    for (const post of data.slice(0,15)) {
      const article = document.createElement('article');
      const author = element('a',post.author_name);
      author.href = 'Account.html?member='+encodeURIComponent(post.author_id);
      article.append(author,element('small',' · '+new Date(post.created_at).toLocaleString()));
      if (post.message) article.append(element('p',post.message));
      if (post.reaction) {
        const reaction = element('p',post.reaction);
        reaction.className = 'reaction';
        article.append(reaction);
      }
      if (post.has_photo) article.append(action('Show photo',async event => {
        const button = event.currentTarget;
        button.disabled = true;
        const result = await client.from('clan_wall_posts').select('photo').eq('id',post.id).single();
        if (!result.data?.photo) { button.textContent = 'Photo unavailable'; return; }
        const photo = new Image();
        photo.alt = 'Photo shared by '+post.author_name;
        photo.src = result.data.photo;
        button.replaceWith(photo);
      }));
      if (signedIn.id === viewed || signedIn.id === post.author_id) article.append(action('Remove post',async event => {
        if (!confirm('Remove this wall post?')) return;
        const button = event.currentTarget;
        button.disabled = true;
        const {data:removed,error:deleteError} = await client.from('clan_wall_posts').delete().eq('id',post.id).select('id');
        if (deleteError || !removed.length) { wallStatus.textContent = 'Could not remove the post.'; button.disabled = false; return; }
        wallStatus.textContent = 'Post removed.';
        if (data.length === 1) wallOffset = Math.max(0,wallOffset-15);
        await loadWall();
      }));
      items.append(article);
    }
  }

  async function loadPeople() {
    const request = ++peopleRequest;
    const {data,error} = await client.rpc('find_clan_profiles',{
      search_text:$('#profile-search').elements.query.value,page_offset:peopleOffset
    });
    if (request !== peopleRequest || !signedIn) return;
    const list = $('#profile-results');
    list.replaceChildren();
    $('#profiles-prev').hidden = peopleOffset === 0;
    $('#profiles-next').hidden = error || data.length <= 20;
    if (error || !data.length) {
      list.append(element('li',error ? 'Could not load member profiles.' : 'No matching members.'));
      return;
    }
    for (const member of data.slice(0,20)) {
      const row = element('li','');
      const label = member.gamertag && member.gamertag !== member.account_name
        ? member.account_name+' ('+member.gamertag+')' : member.account_name;
      const link = element('a',label);
      link.href = 'Account.html?member='+encodeURIComponent(member.user_id);
      row.append(link);
      list.append(row);
    }
  }

  async function loadProfile() {
    const request = ++revision;
    const own = signedIn.id === viewed;
    const {data,error} = await client.rpc('read_clan_profile',{member:viewed}).maybeSingle();
    if (request !== revision) return;
    $('#profile-heading').textContent = data?.account_name ?? (own ? 'My profile' : 'Member profile');
    $('#profile-tag').textContent = data?.gamertag ? 'Gamertag · '+data.gamertag : '';
    $('#profile-bio').textContent = data?.bio || '';
    $('#profile-feedback').textContent = error || !data ? 'This profile is unavailable.' : '';
    $('#clan-wall').hidden = !data;
    $('#profile-edit').hidden = !data || !own;
    $('#profile-rsvps').hidden = !data || !own;
    if (!data) return;
    if (own) {
      profileForm.elements.display.value = data.account_name;
      profileForm.elements.about.value = data.bio;
      profileForm.elements.birthday.value = data.birthdate ?? '';
      profileForm.elements.share.checked = data.share_birthday;
      void loadEvents(request);
    }
    void loadWall();
  }

  async function loadEvents(request) {
    const {data,error} = await client.rpc('upcoming_clan_rsvps');
    if (request !== revision) return;
    const list = $('#profile-events');
    list.replaceChildren();
    if (error || !data.length) {
      list.append(element('li',error ? 'Could not load your events.' : 'You haven’t joined any upcoming events.'));
      return;
    }
    for (const item of data) {
      const row = element('li','');
      const link = element('a',item.title);
      link.href = 'Events.html?date='+encodeURIComponent(item.event_date)+'&event='+encodeURIComponent(item.id);
      const date = new Date(item.event_date+'T'+item.event_time);
      const dateText = date.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});
      const time = date.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
      row.append(link,element('small',' · '+dateText+' at '+time+' ET'));
      list.append(row);
    }
  }

  async function preparePhoto(file) {
    if (!file?.size) return '';
    if (!file.type.startsWith('image/') || file.size > 10*1024*1024) throw Error('Choose an image under 10 MB.');
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      for (const longestSide of [720,520,360]) {
        const scale = Math.min(1,longestSide/Math.max(image.width,image.height));
        canvas.width = Math.max(1,Math.round(image.width*scale));
        canvas.height = Math.max(1,Math.round(image.height*scale));
        context.fillStyle = '#1c1527';
        context.fillRect(0,0,canvas.width,canvas.height);
        context.drawImage(image,0,0,canvas.width,canvas.height);
        const photo = canvas.toDataURL('image/jpeg',.76);
        if (photo.length <= 240000) return photo;
      }
      throw Error('Choose a smaller photo.');
    } finally { URL.revokeObjectURL(url); }
  }

  profileForm.elements.birthday.max = new Date().toLocaleDateString('en-CA');
  profileForm.addEventListener('submit',async event => {
    event.preventDefault();
    if (!signedIn || signedIn.id !== viewed) return;
    const submit = profileForm.querySelector('button[type=submit]');
    const status = $('#profile-save-status');
    const fields = profileForm.elements;
    submit.disabled = true;
    try {
      const {error} = await client.rpc('save_clan_profile',{
        display_name:fields.display.value.trim(),about:fields.about.value,
        birthday:fields.birthday.value || null,share:fields.share.checked
      });
      if (error) throw error;
      status.textContent = 'Profile saved.';
      await loadProfile();
      void loadPeople();
    } catch { status.textContent = 'Could not save. Check your account name and birthdate.'; }
    finally { submit.disabled = false; }
  });

  wallForm.addEventListener('submit',async event => {
    event.preventDefault();
    if (!signedIn || !viewed) return;
    const fields = wallForm.elements;
    const submit = wallForm.querySelector('button[type=submit]');
    const owner = viewed;
    const author = signedIn.id;
    const message = fields.message.value.trim();
    const reaction = fields.reaction.value;
    const file = fields.photo.files[0];
    submit.disabled = true;
    try {
      const photo = await preparePhoto(file);
      if (!message && !reaction && !photo) { wallStatus.textContent = 'Add a message, sticker, or photo.'; return; }
      if (author !== signedIn?.id || owner !== viewed) return;
      const {error} = await client.from('clan_wall_posts').insert({profile_id:owner,message,reaction,photo});
      if (error) { wallStatus.textContent = 'Could not publish the post. Try again.'; return; }
      wallForm.reset();
      wallStatus.textContent = 'Posted.';
      wallOffset = 0;
      await loadWall();
    } catch (error) { wallStatus.textContent = error.message || 'Could not prepare the post.'; }
    finally { submit.disabled = false; }
  });

  $('#profile-search').addEventListener('submit',event => {
    event.preventDefault(); peopleOffset = 0; void loadPeople();
  });
  for (const [selector,delta] of [['#profiles-prev',-20],['#profiles-next',20]]) {
    $(selector).addEventListener('click',() => { peopleOffset += delta; void loadPeople(); });
  }
  for (const [selector,delta] of [['#wall-prev',-15],['#wall-next',15]]) {
    $(selector).addEventListener('click',() => { wallOffset += delta; void loadWall(); });
  }

  window.hourClanProfile = {
    sync(accountClient,user) {
      ++revision; ++wallRequest; ++peopleRequest;
      client = accountClient;
      signedIn = user;
      section.hidden = !user;
      if (!user) return;
      viewed = target && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(target) ? target : user.id;
      $('#own-profile-link').hidden = viewed === user.id;
      wallOffset = peopleOffset = 0;
      void loadProfile();
      void loadPeople();
    }
  };
})();
