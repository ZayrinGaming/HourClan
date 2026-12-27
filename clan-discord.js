(() => {
  const controls = document.querySelector('[data-discord-page]');
  if (!controls) return;
  const discordLink = controls.querySelector('[data-discord-destination]');
  const websiteLink = controls.querySelector('[data-website-link]');
  const destinationPattern = /^https:\/\/discord\.com\/(?:channels\/\d{17,25}\/\d{17,25}(?:\/\d{17,25})?|events\/\d{17,25}\/\d{17,25})\/?$/;
  let revision = 0;

  async function copy(button,link) {
    const status = button.parentElement.querySelector('[data-copy-status]');
    const fallback = button.parentElement.querySelector('[data-website-link]');
    fallback.hidden = true;
    try {
      await navigator.clipboard.writeText(link);
      status.textContent = 'Website link copied.';
    } catch {
      fallback.value = link;
      fallback.hidden = false;
      fallback.select();
      status.textContent = 'Select and copy the website link.';
    }
  }

  controls.querySelector('[data-copy-page]').addEventListener('click',event => {
    const url = new URL(location.pathname,location.origin);
    void copy(event.currentTarget,url.href);
  });

  window.hourClanDiscord = {
    async sync(client,user) {
      const current = ++revision;
      discordLink.href = '/Discord';
      controls.hidden = !user;
      websiteLink.hidden = true;
      controls.querySelector('[data-copy-status]').textContent = '';
      if (!user) return;
      const {data,error} = await client.rpc('read_clan_discord_settings');
      const destination = data?.[controls.dataset.discordPage];
      if (current === revision && !error && destinationPattern.test(destination)) discordLink.href = destination;
    },
    copyEvent(button,event) {
      const url = new URL(location.pathname,location.origin);
      url.searchParams.set('date',event.date);
      url.searchParams.set('event',event.id);
      void copy(button,url.href);
    }
  };
})();
