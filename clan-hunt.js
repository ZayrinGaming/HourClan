(() => {
  const monthClues = [
    'I begin a new year and end after thirty-one days. Find my hourglass on the last square.',
    'I am the shortest month, though some years grant me an extra day. Look on whichever day is my last.',
    'I arrive as winter leaves. Count to thirty-one and look for the glass.',
    'I have thirty days and a reputation for rain. Find the glass after the last shower.',
    'I follow the showers and close after thirty-one days. Look where my last square meets June.',
    'I bring the longest day, but the glass waits for my thirtieth.',
    'I arrive with fireworks and leave on day thirty-one. The glass waits at the farewell.',
    'I close with thirty-one days of summer. Look just before September begins.',
    'The season turns as I count to thirty. Follow the sand to my last square.',
    'My month ends when the masks come out. Look for the glass beside day thirty-one.',
    'I end after thirty days. Find the glass just before the calendar turns to December.',
    'I am the last month of the year. Look where thirty-one gives way to one.'
  ];
  const clues = {
    'dog-tag':'Five wins put a price on your head.\nBut your next lead is hidden where the clan makes plans.\nFind the day marked by an hourglass.',
    crest:'You found the crest. The trail begins where five wins put a price on a player’s head.',
    engraving:'Gold holds the sand, and the glass holds a mark. What you found can keep watch over your desktop.',
    wordmark:'Four letters, four stops. Begin where the name begins, then follow each dot in the order you read them.'
  };
  let client, member, refreshPoints, dialog, busy = false, nextDot = 1;

  function show(title,text,download=false) {
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'hunt-dialog';
      dialog.setAttribute('aria-labelledby','hunt-dialog-title');
      dialog.innerHTML = `<h2 id="hunt-dialog-title"></h2>
        <p class="hunt-riddle"></p>
        <div class="hunt-dialog-actions">
          <a href="hour-clan-secret-wallpaper.webp" download hidden>Download wallpaper</a>
          <form method="dialog"><button>Close</button></form>
        </div>`;
      document.body.append(dialog);
    }
    dialog.querySelector('h2').textContent = title;
    dialog.querySelector('.hunt-riddle').textContent = text;
    dialog.querySelector('[download]').hidden = !download;
    if (!dialog.open) dialog.showModal();
  }

  function calendarMessage(month,hasDogTag) {
    const next = Number(month);
    const nextName = new Intl.DateTimeFormat('en-US',{month:'long',timeZone:'UTC'})
      .format(new Date(Date.UTC(2026,next,1)));
    const clue = hasDogTag
      ? 'Your final clue\nGo back to the place every visit begins. Look low for the clan’s crest, where the links say their goodbyes.'
      : 'A last day holds the glass, but the trail begins with a tag where five wins draw a bounty.';
    return clue+'\n\nFor '+nextName+'\n'+monthClues[next%12];
  }

  async function discover(discovery,month) {
    if (busy) return;
    if (!member || !client) {
      show('Members’ discovery','Sign in to save your clues and claim your discoveries.');
      return;
    }
    const current = member;
    busy = true;
    try {
      const {data,error} = await client.rpc('advance_clan_hunt',{discovery});
      if (current!==member) return;
      if (error || !data) throw new Error('Discovery unavailable');
      switch (discovery) {
        case 'dog-tag':
          show('The Bounty Vault',clues['dog-tag']);
          break;
        case 'calendar':
          show('The Calendar Hourglass',calendarMessage(month,data.dog_tag));
          break;
        case 'crest':
          if (data.points) {
            show('Treasure claimed',data.awarded_now
              ? (data.awarded_now===250 ? 'First to the crest! You earned 250 Clan-Points.' : 'You followed the trail and earned 100 Clan-Points.')
              : 'You already claimed '+data.points+' Clan-Points for this hunt.');
            void refreshPoints?.();
          } else {
            show('The Hidden Crest',data.dog_tag
              ? 'You have the tag. Find the little hourglass at the end of a month where the clan makes plans.'
              : clues.crest);
          }
          break;
        case 'engraving':
          show('The Golden Engraving',clues.engraving,data.wallpaper);
          break;
        case 'wordmark':
          document.querySelector('[data-hunt-badge]').hidden = !data.badge;
          show('Timekeeper badge unlocked','Four dots, one name. Your Timekeeper badge now appears on your account.');
          break;
      }
    } catch {
      if (current===member) show('Discovery unavailable','Your discovery could not be checked. Try the same clue again.');
    } finally {
      busy = false;
    }
  }

  function sync(supabase,user,refreshBalance) {
    client = supabase;
    refreshPoints = refreshBalance;
    if (member===user?.id) return;
    member = user?.id;
    nextDot = 1;
    dialog?.close();
    const badge = document.querySelector('[data-hunt-badge]');
    if (!badge) return;
    badge.hidden = true;
    if (!member) return;
    const current = member;
    void (async () => {
      try {
        const {data,error} = await client.rpc('advance_clan_hunt',{discovery:'status'});
        if (current===member && !error && data?.badge) badge.hidden = false;
      } catch { /* The badge stays hidden if account status cannot be read. */ }
    })();
  }

  const tag = document.querySelector('[data-hunt="dog-tag"]');
  if (tag) {
    let timer, held = false;
    function cancelHold() {
      clearTimeout(timer);
      tag.classList.remove('holding');
    }
    tag.addEventListener('pointerdown',event => {
      if (!event.isPrimary || event.button!==0) return;
      cancelHold();
      held = false;
      tag.classList.add('holding');
      timer = setTimeout(() => {
        held = true;
        cancelHold();
        tag.classList.add('flipped');
        void discover('dog-tag');
      },3000);
    });
    for (const event of ['pointerup','pointerleave','pointercancel','blur']) tag.addEventListener(event,cancelHold);
    tag.addEventListener('click',event => {
      if (event.detail===0) {
        tag.classList.add('flipped');
        void discover('dog-tag');
      } else if (!held) {
        show('An old bounty tag','Turn the tag and see what time left behind. Hold it for three seconds.');
      }
    });
  }

  document.addEventListener('click',event => {
    const button = event.target.closest('button[data-hunt]');
    if (!button || button===tag) return;
    const {hunt,month,dot} = button.dataset;
    if (hunt==='wordmark') {
      if (!member) {
        show('The H.O.U.R. Wordmark','Sign in to save a discovery on your account.\n\n'+clues.wordmark);
        return;
      }
      if (Number(dot)!==nextDot) {
        nextDot = Number(dot)===1 ? 2 : 1;
        show('The H.O.U.R. Wordmark',clues.wordmark);
        return;
      }
      if (++nextDot<=4) return;
      nextDot = 1;
    }
    void discover(hunt,month);
  });

  window.hourClanHunt = {sync};
})();
