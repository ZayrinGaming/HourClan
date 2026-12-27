(() => {
  if (window.top!==window) return;
  const soundtrack = document.getElementById('soundtrack');
  soundtrack.volume = .2475;
  soundtrack.src = soundtrack.dataset.src;

  function startMusic() {
    void soundtrack.play().catch(() => {
      // Some browsers require a page interaction before starting audio.
    });
  }

  document.addEventListener('click', startMusic, true);
  document.addEventListener('keydown', startMusic, true);
  soundtrack.addEventListener('playing', () => {
    document.removeEventListener('click', startMusic, true);
    document.removeEventListener('keydown', startMusic, true);
  }, {once:true});
  startMusic();
})();
