const sites = {
  index:[['#story-title','broken-clock'],['#founders-title','old-oath']],
  forums:[['#birthday-title','quiet-bell']],
  bounties:[['#tags-title','iron-tag']],
  challenger:[['#board-title','crossed-blades']],
  events:[['#upcoming-birthdays-title','hour-mark']],
  shop:[['#gaming-collection-checkout h1','violet-lens'],['#points-shop-title','empty-purse']],
  sponsors:[['#gaimin-title','second-banner']],
  account:[['#gaming-accounts-title','sealed-name'],['#wall-title','dust-line']],
  cassino:[['#trade-hall h2','market-stamp']]
};
const pieceImage = name => 'puzzle-media/'+name+'.webp';
const emptyBoard = () => Array(12).fill(null);

export function mountFoundersPuzzle() {
  const root = document.querySelector('#founders-puzzle');
  const tab = document.querySelector('#founders-puzzle-tab');
  const path = (location.pathname.split('/').at(-1).replace(/\.html$/i,'') || 'index').toLowerCase();
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = 'founders-puzzle.css';
  document.head.append(stylesheet);

  const dialog = document.createElement('dialog');
  dialog.className = 'puzzle-dialog';
  dialog.setAttribute('aria-labelledby','puzzle-dialog-title');
  dialog.innerHTML = `
    <header><h2 id="puzzle-dialog-title"></h2><form method="dialog"><button type="submit" autofocus>Close</button></form></header>
    <p data-puzzle-message></p>
    <img data-puzzle-reward-image alt="" hidden>
    <form data-puzzle-riddle hidden>
      <label>Answer <input name="answer" required maxlength="100" autocomplete="off"></label>
      <button type="submit">Try answer</button>
      <p role="status"></p>
    </form>`;
  document.body.append(dialog);
  const message = dialog.querySelector('[data-puzzle-message]');
  const rewardImage = dialog.querySelector('[data-puzzle-reward-image]');
  const riddleForm = dialog.querySelector('[data-puzzle-riddle]');
  const riddleStatus = riddleForm.querySelector('[role="status"]');
  const spots = [];
  let client, member, refreshBalance, state, selected, activeSpot, request;
  let board = emptyBoard();

  function show(title,text,{spot=null,image=null}={}) {
    activeSpot = spot;
    dialog.querySelector('h2').textContent = title;
    message.textContent = text;
    rewardImage.hidden = !image;
    if (image) rewardImage.src = pieceImage(image);
    else rewardImage.removeAttribute('src');
    riddleForm.hidden = !spot;
    riddleForm.reset();
    riddleStatus.textContent = '';
    if (!dialog.open) dialog.showModal();
  }

  function saveBoard() {
    try { localStorage.setItem('hourclan:puzzle:'+member,JSON.stringify(board)); } catch {}
  }

  function loadBoard() {
    try {
      const stored = JSON.parse(localStorage.getItem('hourclan:puzzle:'+member));
      if (Array.isArray(stored) && stored.length===12) {
        board = stored.map((piece,index)=>state.pieces.includes(piece) && stored.indexOf(piece)===index ? piece : null);
      }
    } catch {}
  }

  function drawPiece(button,piece) {
    button.replaceChildren();
    if (!piece) return;
    const image = document.createElement('img');
    image.src = pieceImage(piece);
    image.alt = '';
    button.append(image);
  }

  function render() {
    spots.forEach(button=>{ button.hidden = !member || !state || state.completed; });
    if (!root) return;
    const visible = Boolean(member && state && !state.completed);
    if (tab.hidden===visible) {
      tab.hidden = !visible;
      if (!visible && location.hash===tab.hash) history.replaceState(history.state,'','#sands-of-fortune');
      window.dispatchEvent(new Event('hashchange'));
    }
    if (!visible) return;
    root.querySelector('[data-puzzle-start]').hidden = state.started;
    root.querySelector('[data-puzzle-workspace]').hidden = !state.started;
    root.querySelector('[data-puzzle-count]').textContent = state.pieces.length+' of 12 pieces found';
    const tray = root.querySelector('[data-puzzle-tray]');
    const items = [...state.pieces].sort();
    tray.replaceChildren(...items.filter(piece=>!board.includes(piece)).map(piece=>{
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.piece = piece;
      button.setAttribute('aria-label','Collected piece '+(items.indexOf(piece)+1));
      button.setAttribute('aria-pressed',String(piece===selected));
      drawPiece(button,piece);
      return button;
    }));
    root.querySelectorAll('[data-puzzle-slot]').forEach((button,index)=>{
      const piece = board[index];
      drawPiece(button,piece);
      button.setAttribute('aria-label','Row '+(Math.floor(index/3)+1)+', column '+(index%3+1)+(piece ? ', filled' : ', empty'));
      button.dataset.filled = String(Boolean(piece));
    });
    root.querySelector('[data-puzzle-solve]').disabled = Boolean(request) || state.pieces.length!==12 || board.some(piece=>!piece);
  }

  async function play(action,params={}) {
    if (!client || !member || request) return;
    const ticket = {};
    request = ticket;
    try {
      const {data,error} = await client.rpc('play_founders_puzzle',{action,...params});
      if (request!==ticket) return;
      if (error || !data) throw new Error('Puzzle request failed');
      state = data;
      return data;
    } catch {
      if (request!==ticket) return;
      return {result:'error'};
    } finally {
      if (request===ticket) {
        request = undefined;
        render();
      }
    }
  }

  async function inspect(spot) {
    const answer = await play('inspect',{location_code:spot});
    if (!answer) return;
    if (answer.result==='riddle') show('A hidden fragment',answer.riddle,{spot});
    if (answer.result==='not-started') show('A hidden fragment','This mark belongs to a puzzle board. Start the hunt in Cassino before collecting it.');
    if (answer.result==='already-found') show('Fragment already found','This piece is in your puzzle tray.',{image:answer.piece});
    if (answer.result==='error') show('Fragment unavailable','Try inspecting the mark again.');
  }

  for (const [selector,spot] of sites[path] ?? []) {
    const heading = document.querySelector(selector);
    if (!heading) continue;
    const button = document.createElement('button');
    button.className = 'puzzle-mark';
    button.type = 'button';
    button.hidden = true;
    button.textContent = '◇';
    button.setAttribute('aria-label','Inspect the faint mark beside '+heading.textContent.trim());
    heading.append(button);
    spots.push(button);
    let held = false, timer;
    const stop = ()=>clearTimeout(timer);
    button.addEventListener('pointerdown',event=>{
      if (!event.isPrimary || event.button!==0) return;
      held = false;
      timer = setTimeout(()=>{ held = true; void inspect(spot); },2100);
    });
    for (const event of ['pointerup','pointercancel','pointerleave','blur']) button.addEventListener(event,stop);
    button.addEventListener('click',event=>{
      if (event.detail===0) void inspect(spot);
      else if (!held) show('A faint mark','Some marks only answer when you hold them for a moment.');
    });
  }
  riddleForm.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!activeSpot || request) return;
    const answer = await play('collect',{location_code:activeSpot,guess:riddleForm.elements.answer.value});
    if (!answer) return;
    if (answer.result==='found' || answer.result==='already-found') {
      show('Puzzle piece found',answer.pieces.length+' of 12 pieces collected. Find the rest and assemble them in Cassino.',{image:answer.piece});
    } else {
      riddleStatus.textContent = answer.result==='wait' ? 'Give it a few seconds before trying again.'
        : answer.result==='incorrect' ? 'The mark stayed dark. Try another answer in a few seconds.'
        : 'Could not check your answer. Try again.';
    }
  });
  if (root) {
    const grid = root.querySelector('[data-puzzle-board]');
    const status = root.querySelector('[data-puzzle-status]');
    for (let index=0;index<12;index++) {
      const slot = document.createElement('button');
      slot.type = 'button';
      slot.dataset.puzzleSlot = String(index);
      grid.append(slot);
    }
    root.addEventListener('click',async event=>{
      const button = event.target.closest('button');
      if (!button || request || !state) return;
      if (button.hasAttribute('data-puzzle-start')) {
        const answer = await play('start');
        if (answer?.result==='error') status.textContent='Could not start the puzzle. Try again.';
        return;
      }
      if (button.dataset.piece) {
        selected = selected===button.dataset.piece ? null : button.dataset.piece;
        button.setAttribute('aria-pressed',String(Boolean(selected)));
        root.querySelectorAll('[data-piece]').forEach(tile=>{
          if (tile!==button) tile.setAttribute('aria-pressed','false');
        });
        status.textContent = selected ? 'Pick a board space.' : 'Piece deselected.';
        return;
      }
      if (button.hasAttribute('data-puzzle-slot')) {
        const index = Number(button.dataset.puzzleSlot);
        if (!selected && !board[index]) return;
        const displaced = board[index];
        board[index] = selected ?? null;
        selected = null;
        saveBoard();
        render();
        button.focus();
        status.textContent = displaced && !board[index] ? 'Piece returned to the tray.' : 'Piece placed.';
        return;
      }
      if (button.hasAttribute('data-puzzle-solve')) {
        button.disabled = true;
        const answer = await play('solve',{layout:board});
        if (answer?.completed) {
          show('The Founders & Shadows reunited',answer.awarded_now ? 'You earned 5,000 Clan-Points.' : 'You’ve already completed this puzzle.',{image:'completed'});
          if (answer.awarded_now) void refreshBalance?.();
        } else {
          status.textContent = answer?.result==='wrong-layout' ? 'The pieces don’t line up yet. Rearrange them and try again in a few seconds.'
            : answer?.result==='wait' ? 'Give it a few seconds before checking again.' : 'Could not check this board. Try again.';
        }
      }
    });
  }

  async function sync(supabase,user,refresh) {
    client = supabase;
    refreshBalance = refresh;
    if (member===user?.id) return;
    member = user?.id;
    request = undefined;
    state = selected = undefined;
    board = emptyBoard();
    dialog.close();
    render();
    if (!member) return;
    const current = member;
    const answer = await play('status');
    if (member===current && state && answer?.result!=='error') {
      if (root) loadBoard();
      render();
    }
  }
  return {sync};
}
