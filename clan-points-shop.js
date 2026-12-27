(() => {
  const $ = id => document.getElementById(id);
  const grid = $('reward-grid');
  const catalogStatus = $('reward-catalog-status');
  const actionStatus = $('reward-action-status');
  const history = $('reward-history');
  const historyList = $('reward-history-list');
  const previous = $('reward-history-prev');
  const next = $('reward-history-next');
  const admin = $('reward-admin');
  const adminStatus = $('reward-admin-status');
  const edit = $('reward-edit');
  const rewardMenu = edit.elements.reward;
  const photoFile = edit.elements.photo_file;
  const photoExtensions = {'image/jpeg':'jpg','image/png':'png','image/webp':'webp'};
  let uploadedPhoto;
  const queue = $('reward-queue');
  const dialog = $('reward-dialog');
  const confirm = $('reward-confirm');
  const dialogStatus = $('reward-dialog-status');
  const fields = 'id,title,kind,description,photo_url,points,stock,active';
  const pageSize = 20;
  const labels = {gear:'Gear',coupon:'Merch coupon',badge:'Profile badge',pending:'Awaiting fulfillment',fulfilled:'Fulfilled',refunded:'Points refunded'};
  let client;
  let refreshBalance;
  let member;
  let revision = 0;
  let catalogLoad = 0;
  let historyLoad = 0;
  let historyPage = 0;
  let rewards = [];
  let ownedBadges = new Set();
  let editable = [];
  let selected;
  let owner = false;
  let redeeming = false;
  const pending = new Map();

  function node(tag,text,className) {
    const item = document.createElement(tag);
    if (text) item.textContent = text;
    if (className) item.className = className;
    return item;
  }

  function points(value) {
    return Number(value).toLocaleString()+' Clan-Points';
  }

  function https(value) {
    try {
      const url = new URL(value);
      return url.protocol==='https:' && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
  }

  function rewardCard(reward) {
    const card = node('article','','reward-card');
    card.id = 'reward-'+reward.id;
    const src = https(reward.photo_url);
    if (src) {
      const image = node('img');
      image.alt = '';
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
      image.addEventListener('error',()=>image.remove());
      image.src = src;
      card.append(image);
    } else if (reward.kind==='badge') {
      const icon = node('span','','vault-badge-mark');
      icon.setAttribute('aria-hidden','true');
      card.append(icon);
    }
    card.append(node('small',labels[reward.kind]),node('h3',reward.title),node('p',points(reward.points),'reward-cost'));
    if (reward.description) card.append(node('p',reward.description));
    if (ownedBadges.has(reward.id)) card.append(node('p','On your profile','reward-status'));
    else if (!reward.stock) card.append(node('p','Sold out','reward-status'));
    else if (member) {
      const button = node('button','Redeem','button');
      button.type = 'button';
      button.setAttribute('aria-label','Redeem '+reward.title);
      button.addEventListener('click',()=>openReward(reward));
      card.append(button);
    }
    return card;
  }

  function renderRewards() {
    grid.replaceChildren(...rewards.map(rewardCard));
  }

  async function loadOwnedBadges() {
    const current = revision;
    try {
      const {data,error} = await client.from('clan_reward_claims').select('reward_id')
        .eq('kind','badge').eq('status','fulfilled');
      if (current!==revision || error) return;
      ownedBadges = new Set(data.map(claim=>claim.reward_id));
      renderRewards();
    } catch { /* Redemption still verifies ownership on the server. */ }
  }

  async function loadCatalog() {
    const request = ++catalogLoad;
    try {
      const {data,error} = await client.from('clan_rewards').select(fields).eq('active',true).order('created_at');
      if (request!==catalogLoad) return;
      if (error) throw error;
      rewards = data;
      catalogStatus.textContent = data.length ? '' : 'No rewards are available yet.';
      renderRewards();
      if (location.hash.startsWith('#reward-')) {
        const target = $(location.hash.slice(1));
        if (target && grid.contains(target)) target.scrollIntoView();
      }
    } catch {
      if (request===catalogLoad) catalogStatus.textContent = 'Could not load rewards. Refresh to try again.';
    }
  }

  function openReward(reward) {
    if (!member || redeeming) return;
    selected = reward;
    confirm.reset();
    $('reward-dialog-title').textContent = reward.title;
    $('reward-price').textContent = 'Redeem for '+points(reward.points)+'?';
    $('reward-note-label').hidden = reward.kind!=='gear';
    confirm.elements.note.disabled = reward.kind!=='gear';
    dialogStatus.textContent = '';
    dialog.showModal();
  }

  confirm.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!member || !selected || redeeming) return;
    const reward = selected;
    const current = revision;
    const note = reward.kind==='gear' ? confirm.elements.note.value.trim() : '';
    const fingerprint = JSON.stringify([reward.id,reward.points,note]);
    if (!pending.has(fingerprint)) pending.set(fingerprint,crypto.randomUUID());
    const submit = confirm.querySelector('button[type=submit]');
    redeeming = submit.disabled = true;
    dialogStatus.textContent = 'Redeeming reward.';
    try {
      const {error} = await client.rpc('redeem_clan_reward',{
        reward:reward.id,expected_points:reward.points,request_id:pending.get(fingerprint),note
      });
      if (current!==revision) return;
      if (error) throw error;
      pending.delete(fingerprint);
      dialog.close();
      if (reward.kind==='badge') {
        ownedBadges.add(reward.id);
        renderRewards();
      }
      actionStatus.textContent = reward.kind==='badge' ? reward.title+' added to your profile.'
        : reward.title+' redeemed. Check Your redemptions for fulfillment updates.';
      historyPage = 0;
      void refreshBalance();
      void loadCatalog();
      void loadHistory();
      if (owner) { void loadQueue(); void loadEditable(); }
    } catch (error) {
      if (current===revision) {
        if (error?.code==='22023') {
          pending.delete(fingerprint);
          dialogStatus.textContent = error.message;
          void loadCatalog();
        } else {
          dialogStatus.textContent = 'Could not confirm this redemption. Retry with the same details.';
        }
      }
    } finally {
      redeeming = submit.disabled = false;
    }
  });

  function replyMessage(value) {
    const block = node('p');
    for (const [index,line] of value.split('\n').entries()) {
      if (index) block.append(node('br'));
      const url = line.startsWith('https://') && !/\s/.test(line) ? https(line) : '';
      if (url) {
        const link = node('a',line);
        link.href = url;
        block.append(link);
      } else block.append(document.createTextNode(line));
    }
    return block;
  }

  async function loadHistory() {
    if (!member) return;
    const current = revision;
    const request = ++historyLoad;
    const offset = historyPage*pageSize;
    try {
      const {data,error} = await client.from('clan_reward_claims')
        .select('title,kind,points,status,reply').order('created_at',{ascending:false})
        .order('id',{ascending:false}).range(offset,offset+pageSize);
      if (current!==revision || request!==historyLoad) return;
      if (error) throw error;
      previous.hidden = historyPage===0;
      next.hidden = data.length<=pageSize;
      if (!data.length) { historyList.replaceChildren(node('li','You have no redemptions yet.')); return; }
      historyList.replaceChildren(...data.slice(0,pageSize).map(claim=>{
        const item = node('li');
        item.append(node('strong',claim.title),node('p',points(claim.points)+' | '+labels[claim.status],'reward-status'));
        if (claim.reply) item.append(replyMessage(claim.reply));
        return item;
      }));
    } catch {
      if (current===revision && request===historyLoad) historyList.replaceChildren(node('li','Could not load redemptions.'));
    }
  }

  previous.addEventListener('click',()=>{ if (historyPage>0) historyPage--; void loadHistory(); });
  next.addEventListener('click',()=>{ historyPage++; void loadHistory(); });

  async function loadEditable() {
    const current = revision;
    try {
      const {data,error} = await client.from('clan_rewards').select(fields).order('created_at');
      if (current!==revision || !owner) return;
      if (error) throw error;
      const selectedId = rewardMenu.value;
      editable = data;
      rewardMenu.replaceChildren(new Option('New reward',''),...data.map(item=>new Option(item.title,item.id)));
      rewardMenu.value = data.some(item=>item.id===selectedId) ? selectedId : '';
    } catch {
      if (current===revision) adminStatus.textContent = 'Could not load rewards for editing.';
    }
  }

  rewardMenu.addEventListener('change',()=>{
    photoFile.value = '';
    uploadedPhoto = null;
    const item = editable.find(reward=>reward.id===rewardMenu.value);
    if (!item) { edit.reset(); return; }
    for (const key of ['title','kind','description','photo_url','points','stock']) edit.elements[key].value = item[key];
    edit.elements.active.checked = item.active;
    edit.elements.stock.dataset.initial = String(item.stock);
  });

  photoFile.addEventListener('change',()=>{ uploadedPhoto = null; });

  async function uploadRewardPhoto(file) {
    if (uploadedPhoto?.file===file) return uploadedPhoto.url;
    const extension = photoExtensions[file.type];
    if (!extension || !file.size || file.size>5000000) {
      throw new Error('Choose a JPG, PNG, or WebP photo up to 5 MB.');
    }
    try {
      const bitmap = await createImageBitmap(file);
      bitmap.close();
    } catch {
      throw new Error('This photo could not be opened. Choose another file.');
    }
    const bucket = client.storage.from('clan-reward-photos');
    const path = crypto.randomUUID()+'.'+extension;
    const {error} = await bucket.upload(path,file,{contentType:file.type,cacheControl:'3600'});
    if (error) throw new Error('Could not upload the photo. Please try again.');
    const url = bucket.getPublicUrl(path).data.publicUrl;
    uploadedPhoto = {file,url};
    return url;
  }

  edit.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!owner) return;
    const current = revision;
    const values = new FormData(edit);
    const file = photoFile.files[0];
    const data = Object.fromEntries(['title','kind','description','photo_url'].map(key=>[key,values.get(key).trim()]));
    if (!data.title || (!file && data.photo_url && !https(data.photo_url))) {
      adminStatus.textContent = 'Enter a reward name and use an HTTPS photo URL.';
      return;
    }
    data.points = Number(values.get('points'));
    data.stock = Number(values.get('stock'));
    data.active = values.has('active');
    const id = rewardMenu.value;
    const submit = edit.querySelector('button[type=submit]');
    submit.disabled = rewardMenu.disabled = photoFile.disabled = true;
    try {
      if (file) {
        adminStatus.textContent = 'Uploading photo.';
        try { data.photo_url = await uploadRewardPhoto(file); }
        catch (error) {
          if (current===revision) adminStatus.textContent = error.message;
          return;
        }
        if (current!==revision) return;
      }
      adminStatus.textContent = 'Saving reward.';
      const table = client.from('clan_rewards');
      const result = id ? await table.update(data).eq('id',id).eq('stock',edit.elements.stock.dataset.initial).select('id')
        : await table.insert(data).select('id');
      if (current!==revision) return;
      if (result.error) throw result.error;
      if (!result.data.length) {
        await loadEditable();
        rewardMenu.dispatchEvent(new Event('change'));
        adminStatus.textContent = 'Stock changed while you were editing. Review the updated quantity and save again.';
        return;
      }
      adminStatus.textContent = 'Reward saved.';
      uploadedPhoto = null;
      edit.reset();
      await loadEditable();
      void loadCatalog();
    } catch {
      if (current===revision) adminStatus.textContent = 'Could not save this reward.';
    } finally { submit.disabled = rewardMenu.disabled = photoFile.disabled = false; }
  });

  function queueItem(claim) {
    const item = node('li');
    item.append(node('strong',claim.title),node('p',labels[claim.kind]+' | '+points(claim.points)));
    item.append(node('p',claim.member_name+(claim.email ? ' | '+claim.email : '')));
    if (claim.member_note) item.append(node('p','Size or color preference: '+claim.member_note));
    const form = node('form');
    const label = node('label',claim.kind==='coupon' ? 'Coupon or discounted checkout instructions' : 'Pickup, shipping, or tracking instructions');
    const instructions = node('textarea');
    instructions.maxLength = 600;
    instructions.rows = 3;
    label.append(instructions);
    const buttons = node('div','','reward-actions');
    for (const [decision,text] of [['fulfilled','Mark fulfilled'],['refunded','Refund points']]) {
      const button = node('button',text,'button');
      button.type = 'submit';
      button.value = decision;
      buttons.append(button);
    }
    form.append(label,buttons);
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if (!owner || !event.submitter) return;
      const current = revision;
      const decision = event.submitter.value;
      const message = instructions.value.trim();
      if (decision==='fulfilled' && !message) {
        adminStatus.textContent = 'Enter a message the member can use to claim their reward.';
        instructions.focus();
        return;
      }
      if (decision==='refunded' && !window.confirm('Refund the Clan-Points and return this reward to inventory?')) return;
      const controls = [...buttons.children];
      controls.forEach(button=>{button.disabled = true;});
      try {
        const {error} = await client.rpc('resolve_clan_reward',{claim:claim.id,decision,message});
        if (current!==revision) return;
        if (error) throw error;
        adminStatus.textContent = decision==='refunded' ? 'Clan-Points refunded.' : 'Reward fulfilled.';
        void loadQueue();
        void loadCatalog();
        void loadHistory();
        void refreshBalance();
        void loadEditable();
      } catch (error) {
        if (current===revision) adminStatus.textContent = error?.code==='22023' ? error.message : 'Could not update the redemption.';
      } finally { controls.forEach(button=>{button.disabled = false;}); }
    });
    item.append(form);
    return item;
  }

  async function loadQueue() {
    const current = revision;
    try {
      const {data,error} = await client.rpc('list_pending_clan_rewards');
      if (current!==revision || !owner) return;
      if (error) throw error;
      queue.replaceChildren(...(data.length ? data.map(queueItem) : [node('li','No pending redemptions.')]));
    } catch {
      if (current===revision) queue.replaceChildren(node('li','Could not load pending redemptions.'));
    }
  }

  window.hourClanRewards = {
    connect(supabase,refresh) {
      client = supabase;
      refreshBalance = refresh;
      void loadCatalog();
    },
    async session(user) {
      if (member?.id===user?.id && member!==undefined) return;
      member = user;
      const current = ++revision;
      ownedBadges = new Set();
      if (!member) {
        ++catalogLoad;
        rewards = [];
        catalogStatus.textContent = '';
      }
      owner = false;
      editable = [];
      pending.clear();
      actionStatus.textContent = adminStatus.textContent = '';
      historyList.replaceChildren();
      queue.replaceChildren();
      uploadedPhoto = null;
      edit.reset();
      rewardMenu.replaceChildren(new Option('New reward',''));
      previous.hidden = next.hidden = true;
      historyPage = 0;
      if (dialog.open) dialog.close();
      history.hidden = !member;
      admin.hidden = true;
      admin.open = false;
      $('points-shop-login').hidden = !!member;
      renderRewards();
      if (!member) return;
      void loadOwnedBadges();
      void loadHistory();
      const {data,error} = await client.rpc('is_shop_owner');
      if (current!==revision || error || data!==true) return;
      owner = true;
      admin.hidden = false;
      if (new URLSearchParams(location.search).get('rewards') === 'manage') {
        admin.open = true;
        admin.scrollIntoView();
      }
      void loadEditable();
      void loadQueue();
    }
  };
})();
