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
    result=>location.assign(result.url)));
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
