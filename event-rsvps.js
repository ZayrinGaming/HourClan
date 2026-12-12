(() => {
  const storageKey = 'hour-clan-preview-rsvps';
  const calendarKey = 'hour-clan-preview-calendar';
  const changeKey = 'hour-clan-rsvps-changed';
  const eastern = new Intl.DateTimeFormat('en-CA',{
    timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
  });
  const templates = [
    ['rocket','Rocket Rumble','08','19:00','A private-match showdown built around rocket launchers.'],
    ['santa','Santa vs. The Grinch','17','20:00','Pick a side for a festive H.O.U.R. Clan private match.'],
    ['wwii','World War II','24','19:30','A private match featuring World War II-inspired loadouts.']
  ];

  function easternNow() {
    const {year,month,day,hour,minute,second} = Object.fromEntries(
      eastern.formatToParts().map(part => [part.type,part.value])
    );
    return year+'-'+month+'-'+day+'T'+hour+':'+minute+':'+second;
  }

  function samples() {
    const month = easternNow().slice(0,7);
    return templates.map(([artwork,title,day,time,description]) => ({
      id:'sample-'+artwork,title,date:month+'-'+day,time,description,artwork,sample:true
    }));
  }

  function readList(key) {
    try {
      const items = JSON.parse(localStorage.getItem(key));
      return Array.isArray(items) ? items.filter(item => item && typeof item === 'object') : [];
    } catch { return []; }
  }

  function localJoins(userId) {
    const calendar = [...readList(calendarKey),...samples()];
    return readList(storageKey).filter(entry => entry.profile === userId)
      .map(entry => entry.event ?? calendar.find(item => item.id === entry.id))
      .filter(event => typeof event?.title === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(event.date) &&
        /^\d{2}:\d{2}(?::\d{2})?$/.test(event.time))
      .map(event => ({...event,local:true}));
  }

  async function syncLegacyJoins(client,userId,active) {
    const localIds = new Set(readList(calendarKey).map(event => event.id));
    const oldIds = new Set(readList(storageKey).filter(entry => entry.profile === userId &&
      !entry.event && !localIds.has(entry.id) && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(entry.id))
      .map(entry => entry.id));
    for (const id of oldIds) {
      if (!active()) return;
      const {error} = await client.from('clan_event_rsvps').upsert(
        {event_id:id},{onConflict:'user_id,event_id',ignoreDuplicates:true}
      );
      if (!active()) return;
      if (error) continue;
      try {
        const remaining = readList(storageKey).filter(entry => entry.profile !== userId || entry.id !== id || entry.event);
        localStorage.setItem(storageKey,JSON.stringify(remaining));
      } catch {}
    }
  }

  function notifyChange() {
    try { localStorage.setItem(changeKey,crypto.randomUUID()); } catch {}
  }

  window.hourClanRsvps = {storageKey,changeKey,easternNow,samples,localJoins,syncLegacyJoins,notifyChange};
})();
