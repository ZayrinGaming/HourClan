(() => {
  const $ = selector => document.querySelector(selector);
  const section = $('#clan-profile');
  const rsvpService = window.hourClanRsvps;
  const target = new URL(location.href).searchParams.get('member');
  const profileForm = $('#edit-clan-profile');
  const avatarForm = $('#profile-avatar-form');
  const avatarImage = $('#profile-avatar');
  const avatarPlaceholder = $('#profile-avatar-placeholder');
  const removeAvatar = $('#remove-profile-avatar');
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
  let eventsRequest = 0;
  let profileLoaded;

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
    avatarPlaceholder.textContent = (Array.from(data?.account_name?.trim() || '?')[0]).toUpperCase();
    $('#profile-tag').textContent = data?.gamertag ? 'Gamertag · '+data.gamertag : '';
    $('#profile-bio').textContent = data?.bio || '';
    $('#profile-feedback').textContent = error || !data ? 'This profile is unavailable.' : '';
    $('#clan-wall').hidden = !data;
    $('#profile-edit').hidden = !data || !own;
    $('#profile-rsvps').hidden = !data || !own;
    profileLoaded?.(data,own);
    if (!data) return;
    const picture = client.from('clan_profile_pictures').select('photo').eq('user_id',viewed).maybeSingle();
    void picture.then(({data:avatar}) => {
      if (request !== revision) return;
      renderAvatar(avatar?.photo,own);
    });
    if (own) {
      profileForm.elements.display.value = data.account_name;
      profileForm.elements.about.value = data.bio;
      profileForm.elements.birthday.value = data.birthdate ?? '';
      profileForm.elements.share.checked = data.share_birthday;
      const controls = {
        discord:profileForm.elements.shareDiscord,
        events:profileForm.elements.shareEvents,
        discord_new:profileForm.elements.shareDiscordNew
      };
      for (const field of Object.values(controls)) {
        field.checked = false;
        field.disabled = true;
      }
      void client.rpc('my_clan_birthday_sharing').then(({data,error})=>{
        if (request!==revision || error) return;
        for (const [key,field] of Object.entries(controls)) {
          field.checked = data?.[key] === true;
          field.disabled = false;
        }
      });
      void loadEvents();
    }
    void loadWall();
  }

  function eventRow(event) {
    const row = element('li','');
    const title = element(event.local ? 'span' : 'a',event.title);
    if (!event.local) title.href = 'Events.html?date='+encodeURIComponent(event.localDate)+'&event='+encodeURIComponent(event.id);
    const instant = event.instant;
    if (!Number.isNaN(instant.getTime())) {
      const date = instant.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});
      const time = instant.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
      row.append(title,element('small',' · '+date+' at '+time+(event.sample ? ' · Preview' : event.local ? ' · This browser' : '')));
    } else row.append(title);
    return row;
  }

  async function loadEvents() {
    const userId = signedIn?.id;
    if (!userId || userId !== viewed || $('#profile-rsvps').hidden) return;
    const request = ++eventsRequest;
    const active = () => request === eventsRequest && signedIn?.id === userId && viewed === userId;
    const published = new Map();
    let unavailable = false;
    try {
      await rsvpService.syncLegacyJoins(client,userId,active);
      for (let skip=0;active();skip+=250) {
        const {data,error} = await client.from('clan_event_rsvps')
          .select('event_id,site_events!inner(id,title,date,time)').eq('user_id',userId)
          .order('event_id').range(skip,skip+249);
        if (error) throw error;
        for (const entry of data) published.set(entry.event_id,entry.site_events);
        if (data.length < 250) break;
      }
    } catch { unavailable = true; }
    if (!active()) return;
    const local = rsvpService.localJoins(userId).filter(event => !published.has(event.id));
    const events = [...published.values(),...local].map(event => {
      const {date:localDate,instant} = rsvpService.localSchedule(event);
      return {...event,localDate,instant};
    }).sort((one,two) => one.instant-two.instant);
    const now = Date.now();
    const upcoming = events.filter(event => event.instant.getTime() >= now);
    const list = $('#profile-events');
    list.replaceChildren(...upcoming.map(eventRow));
    if (!upcoming.length) list.append(element('li',unavailable ? 'Could not load your event signups.' : 'You haven’t joined any upcoming events.'));
    else if (unavailable) list.append(element('li','Some event signups could not load.'));

    const activity = $('#wall-rsvps');
    const items = $('#wall-event-items');
    activity.hidden = !events.length;
    items.replaceChildren(...[...events].reverse().map(eventRow));
    if (events.length) $('#wall-rsvp-title').textContent = 'Events you joined ('+events.length+')';
  }

  function renderAvatar(photo,own) {
    avatarImage.hidden = !photo;
    avatarPlaceholder.hidden = Boolean(photo);
    removeAvatar.hidden = !photo || !own;
    if (photo) avatarImage.src = photo;
    else avatarImage.removeAttribute('src');
  }

  async function preparePhoto(file,sides=[720,520,360],maxLength=240000) {
    if (!file?.size) return '';
    if (!file.type.startsWith('image/') || file.size > 10*1024*1024) throw Error('Choose an image under 10 MB.');
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      for (const longestSide of sides) {
        const scale = Math.min(1,longestSide/Math.max(image.width,image.height));
        canvas.width = Math.max(1,Math.round(image.width*scale));
        canvas.height = Math.max(1,Math.round(image.height*scale));
        context.fillStyle = '#1c1527';
        context.fillRect(0,0,canvas.width,canvas.height);
        context.drawImage(image,0,0,canvas.width,canvas.height);
        const photo = canvas.toDataURL('image/jpeg',.76);
        if (photo.length <= maxLength) return photo;
      }
      throw Error('Choose a smaller photo.');
    } finally { URL.revokeObjectURL(url); }
  }

  async function changeAvatar(file) {
    const member = signedIn?.id;
    if (!member || member !== viewed) return;
    const upload = avatarForm.querySelector('button[type=submit]');
    const status = $('#profile-avatar-status');
    upload.disabled = removeAvatar.disabled = true;
    try {
      const photo = file ? await preparePhoto(file,[400,280,180],90000) : null;
      if (signedIn?.id !== member || viewed !== member) return;
      const pictures = client.from('clan_profile_pictures');
      const {error} = photo ? await pictures.upsert({user_id:member,photo}) : await pictures.delete().eq('user_id',member);
      if (signedIn?.id !== member || viewed !== member) return;
      if (error) throw new Error('Could not save your profile picture. Try again.');
      avatarForm.reset();
      renderAvatar(photo,true);
      status.textContent = photo ? 'Profile picture updated.' : 'Profile picture removed.';
    } catch (error) {
      if (signedIn?.id === member && viewed === member) status.textContent = error.message;
    } finally { upload.disabled = removeAvatar.disabled = false; }
  }

  avatarForm.addEventListener('submit',event => {
    event.preventDefault();
    const file = avatarForm.elements.picture.files[0];
    if (file) void changeAvatar(file);
  });
  removeAvatar.addEventListener('click',() => void changeAvatar(null));

  profileForm.elements.birthday.max = new Date().toLocaleDateString('en-CA');
  profileForm.addEventListener('submit',async event => {
    event.preventDefault();
    if (!signedIn || signedIn.id !== viewed) return;
    const submit = profileForm.querySelector('button[type=submit]');
    const status = $('#profile-save-status');
    const fields = profileForm.elements;
    submit.disabled = true;
    try {
      const {error} = await client.rpc('save_clan_profile_with_birthday_sharing',{
        display_name:fields.display.value.trim(),about:fields.about.value,
        birthday:fields.birthday.value || null,share:fields.share.checked,
        share_discord:fields.shareDiscord.disabled ? null : fields.shareDiscord.checked,
        share_events:fields.shareEvents.disabled ? null : fields.shareEvents.checked,
        share_discord_new:fields.shareDiscordNew.disabled ? null : fields.shareDiscordNew.checked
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

  addEventListener('pageshow',event => { if (event.persisted) void loadEvents(); });
  addEventListener('storage',event => {
    if (event.key === rsvpService.changeKey || event.key === rsvpService.storageKey) void loadEvents();
  });
  document.addEventListener('visibilitychange',() => { if (!document.hidden) void loadEvents(); });

  window.hourClanProfile = {
    sync(accountClient,user,onProfileLoaded) {
      ++revision; ++wallRequest; ++peopleRequest; ++eventsRequest;
      $('#wall-rsvps').hidden = true;
      $('#wall-rsvps').open = true;
      $('#profile-rsvps').hidden = true;
      $('#clan-wall').hidden = true;
      $('#wall-items').replaceChildren();
      $('#profile-events').replaceChildren();
      renderAvatar(null,false);
      avatarPlaceholder.textContent = '';
      avatarForm.reset();
      $('#profile-avatar-status').textContent = '';
      client = accountClient;
      signedIn = user;
      profileLoaded = onProfileLoaded;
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
