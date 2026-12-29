(() => {
  if (window.top!==window) return;
  const soundtrack = document.getElementById('soundtrack');
  const tracks = [soundtrack.dataset.src,'./time-is-ours.mp3','./born-from-the-shadows.mp3'];
  let track = 0;
  soundtrack.volume = .2475;
  soundtrack.src = tracks[track];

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
  soundtrack.addEventListener('ended', () => {
    track = (track+1)%tracks.length;
    soundtrack.src = tracks[track];
    startMusic();
  });
  startMusic();
})();
