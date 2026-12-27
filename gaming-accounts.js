(() => {
  const section = document.querySelector('#gaming-accounts');
  const status = document.querySelector('#gaming-accounts-status');
  const connect = document.querySelector('#link-steam');
  const steamProfile = document.querySelector('#linked-steam-profile');
  const unlink = document.querySelector('#unlink-steam');
  const form = document.querySelector('#activision-form');
  const save = form.querySelector('button');
  const input = form.elements.activision;
  const url = new URL(location.href);
  const discordConnect = document.querySelector('#link-discord');
  const discordDisconnect = document.querySelector('#unlink-discord');
  const discordStatus = document.querySelector('#gaming-discord-status');
  let linkResult = url.searchParams.get('discord');
  if (linkResult) { url.searchParams.delete('discord'); history.replaceState(history.state,'',url); }
  let callback = url.searchParams.has('steam_state') ? url.searchParams.toString() : '';
  if (callback) {
    for (const name of new Set(url.searchParams.keys())) {
      if (name==='steam_state' || name.startsWith('openid.')) url.searchParams.delete(name);
    }
    history.replaceState(history.state,'',url);
  }

  let member;
  let revision = 0;
  let api;

  function showDiscord(name) {
    discordConnect.hidden = Boolean(name);
    discordDisconnect.hidden = !name;
    const messages = {linked:'Discord account linked.', 'already-linked':'That Discord account is already linked to another member.',
      expired:'Link request expired. Try again.',cancelled:'Discord linking was cancelled.',failed:'Could not link Discord. Try again.'};
    discordStatus.textContent = name ? 'Linked Discord account: '+name : messages[linkResult] ?? '';
    linkResult = null;
  }

  async function syncDiscord(current) {
    discordConnect.disabled = discordDisconnect.disabled = true;
    discordDisconnect.hidden = true;
    discordStatus.textContent = '';
    const {data,error} = await api.rpc('my_clan_discord_link');
    if (current!==revision) return;
    if (error) { discordStatus.textContent='Discord linking is unavailable.'; return; }
    showDiscord(data);
    discordConnect.disabled = discordDisconnect.disabled = false;
  }

  discordConnect.addEventListener('click',async()=>{
    const current = revision;
    discordConnect.disabled = true;
    try {
      const {data:{session}} = await api.auth.getSession();
      if (current!==revision || session?.user.id!==member) return;
      const response = await fetch('/api/discord/start',{method:'POST',headers:{Authorization:'Bearer '+session.access_token}});
      const data = await response.json();
      if (current!==revision) return;
      if (!response.ok) throw Error(data.error || 'Could not start Discord linking.');
      window.top.location.assign(data.url);
    } catch (error) {
      if (current===revision) { discordStatus.textContent=error.message; discordConnect.disabled=false; }
    }
  });

  discordDisconnect.addEventListener('click',async()=>{
    const current = revision;
    discordDisconnect.disabled = true;
    const {error} = await api.rpc('unlink_clan_discord');
    if (current!==revision) return;
    if (error) discordStatus.textContent='Could not disconnect Discord.';
    else { showDiscord(null); discordStatus.textContent='Discord account disconnected.'; }
    discordDisconnect.disabled=false;
  });

  async function call(route='',method='GET',body) {
    const current = revision;
    const {data:{session}} = await api.auth.getSession();
    if (current!==revision || !session || session.user.id!==member) throw new Error('Sign in to manage gaming accounts.');
    const response = await fetch('/api/account/gaming'+route,{
      method,body,headers:{Authorization:'Bearer '+session.access_token}
    });
    const data = await response.json().catch(()=>null);
    if (!response.ok || !data) throw new Error(data?.error ?? 'Gaming accounts are temporarily unavailable.');
    return data;
  }

  function showSteam(steam) {
    connect.hidden = Boolean(steam);
    unlink.hidden = steamProfile.hidden = !steam;
    if (steam) steamProfile.href = 'https://steamcommunity.com/profiles/'+steam;
    else steamProfile.removeAttribute('href');
  }

  async function run(button,action,success) {
    const current = revision;
    button.disabled = true;
    status.textContent = '';
    try {
      const result = await action();
      if (current===revision) success(result);
    } catch (error) {
      if (current===revision) status.textContent = error.message;
    } finally {
      if (current===revision) button.disabled = false;
    }
  }

  connect.addEventListener('click',()=>run(connect,()=>call('/steam/start','POST'),
    result=>window.top.location.assign(result.url)));
  unlink.addEventListener('click',()=>run(unlink,()=>call('/steam','DELETE'),()=>{
    showSteam(null);
    status.textContent = 'Steam account disconnected.';
  }));
  form.addEventListener('submit',event=>{
    event.preventDefault();
    void run(save,()=>call('/activision','PUT',input.value),result=>{
      status.textContent = result.activision ? 'Activision ID saved.' : 'Activision ID removed.';
    });
  });

  window.hourClanGaming = {
    async sync(client,user) {
      if (member===user?.id && !callback) return;
      const current = ++revision;
      member = user?.id;
      api = client;
      section.hidden = !user || url.searchParams.has('member');
      showSteam(null);
      input.value = '';
      status.textContent = '';
      if (section.hidden) return;
      void syncDiscord(current);
      connect.disabled = unlink.disabled = save.disabled = input.disabled = true;
      try {
        if (callback) {
          const query = callback;
          callback = '';
          try {
            await call('/steam/complete','POST',query);
            if (current===revision) status.textContent = 'Steam account linked.';
          } catch (error) {
            if (current===revision) status.textContent = error.message;
          }
        }
        if (current!==revision) return;
        const accounts = await call();
        if (current!==revision) return;
        showSteam(accounts.steam);
        input.value = accounts.activision ?? '';
        connect.disabled = unlink.disabled = save.disabled = input.disabled = false;
      } catch (error) {
        if (current===revision) status.textContent = error.message;
      }
    }
  };
})();
