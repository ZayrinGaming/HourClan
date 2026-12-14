(() => {
  const storageKey = 'hour-clan-preview-rsvps';
  const calendarKey = 'hour-clan-preview-calendar';
  const changeKey = 'hour-clan-rsvps-changed';
  const dateOptions = {year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'};
  const eastern = new Intl.DateTimeFormat('en-CA',{...dateOptions,timeZone:'America/New_York'});
  const local = new Intl.DateTimeFormat('en-CA',dateOptions);
  const templates = [
    ['rocket','Rocket Rumble','08','19:00','A private-match showdown built around rocket launchers.'],
    ['santa','Santa vs. The Grinch','17','20:00','Pick a side for a festive H.O.U.R. Clan private match.'],
    ['wwii','World War II','24','19:30','A private match featuring World War II-inspired loadouts.']
  ];

  function dateTimeKey(formatter,instant) {
    const {year,month,day,hour,minute,second} = Object.fromEntries(
      formatter.formatToParts(instant).map(part => [part.type,part.value])
    );
    return year+'-'+month+'-'+day+'T'+hour+':'+minute+':'+second;
  }

  function easternNow() {
    return dateTimeKey(eastern,new Date());
  }

  function localToday() {
    return dateTimeKey(local,new Date()).slice(0,10);
  }

  function localSchedule(event) {
    const wallTime = event.date+'T'+event.time.slice(0,8);
    const expected = wallTime.length === 16 ? wallTime+':00' : wallTime;
    const wall = Date.parse(expected+'Z');
    const offsetAt = stamp => Date.parse(dateTimeKey(eastern,new Date(stamp))+'Z')-stamp;
    // Use the earlier occurrence in a repeated hour. Advance across a spring gap.
    const candidates = [wall-offsetAt(wall-86400000),wall-offsetAt(wall+86400000)].sort((a,b)=>a-b);
    const stamp = candidates.find(value => dateTimeKey(eastern,new Date(value)) === expected) ?? candidates[1];
    const instant = new Date(stamp);
    const [date,time] = dateTimeKey(local,instant).split('T');
    return {date,time,instant};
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

  window.hourClanRsvps = {storageKey,changeKey,localToday,localSchedule,localJoins,syncLegacyJoins,notifyChange};
})();
