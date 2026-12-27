(() => {
  const video = document.getElementById('arena-motion');
  const toggle = document.getElementById('arena-motion-toggle');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let wantsMotion = !motion.matches;
  let inView = false;
  let failed = false;
  let revision = 0;

  async function sync() {
    const request = ++revision;
    const visible = inView && !document.hidden;
    toggle.hidden = !visible || failed;
    const shouldPlay = visible && wantsMotion && !failed;
    toggle.textContent = shouldPlay ? 'Pause animation' : 'Play animation';
    if (!shouldPlay) {
      video.pause();
      return;
    }

    if (!video.hasAttribute('src')) video.src = video.dataset.src;
    try {
      await video.play();
    } catch {
      if (request !== revision || failed) return;
      wantsMotion = false;
      toggle.textContent = 'Play animation';
    }
  }

  video.addEventListener('playing',() => {
    video.hidden = false;
  });
  video.addEventListener('error',() => {
    failed = true;
    video.hidden = true;
    void sync();
  });
  toggle.addEventListener('click',() => {
    wantsMotion = !wantsMotion;
    void sync();
  });
  motion.addEventListener('change',event => {
    wantsMotion = !event.matches;
    if (!wantsMotion) video.hidden = true;
    void sync();
  });
  document.addEventListener('visibilitychange',sync);
  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    void sync();
  }).observe(video.parentElement);
})();
