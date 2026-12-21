'use strict';
/* Intelligent: browser client. The server owns the rules; this file draws and sends intents. */
(() => {
  const $ = (id) => document.getElementById(id);
  const SUITS = ['♠', '♥', '♦', '♣'];
  const NAMES = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const rank = (c) => (c % 13) + 1;
  const suit = (c) => Math.floor(c / 13);
  const label = (c) => NAMES[rank(c) - 1] + SUITS[suit(c)];
  const points = (c) => (suit(c) === 0 ? rank(c) : rank(c) === 1 ? 1 : suit(c) === 2 && rank(c) === 10 ? 6 : 0);
  const hue = (i) => (i * 47 + 10) % 360;

  let ws = null;
  let build = null;
  let code = null;
  let token = null;
  let seat = -1;
  let players = [];
  let lobby = null;
  let state = null;
  let hand = [];
  let lifted = -1; // hand card tapped once
  let picks = []; // table cards chosen while picking
  let autoTimer = null;
  let deadlineAt = null;
  let overTimer = null;
  let lastTurnKey = '';

  /* ------------------------------ voice ------------------------------ */
  let voiceState = { on: false, muted: false, roster: {}, talking: new Set() };
  const voice = window.createVoice({
    send: (o) => sendMsg(o),
    onChange: (v) => {
      voiceState = v;
      renderVoice();
      if (state && state.status !== 'lobby') renderSeats(); else if (lobby) renderLobby();
    },
  });
  const onVoiceIcon = (i) => (voiceState.roster[i] ? (voiceState.roster[i].muted ? ' 🔇' : ' 🎧') : '');
  function renderVoice() {
    const v = voiceState;
    const narrow = window.innerWidth <= 820;
    $('btnVoice').textContent = narrow ? (v.on ? '🎙' : '🎤') : (v.on ? '🎙 Leave' : '🎤 Voice');
    $('btnVoice').title = v.on ? 'Leave voice chat' : 'Join voice chat';
    $('btnVoice').classList.toggle('on', v.on);
    $('btnMute').classList.toggle('hidden', !v.on);
    $('btnMute').textContent = v.muted ? '🔇' : '🔊';
    $('btnMute').title = v.muted ? 'Unmute' : 'Mute';
    $('btnVoiceLobby').textContent = v.on ? (v.muted ? '🔇 Muted' : '🎙 Leave') : '🎤 Voice';
    $('btnVoiceLobby').classList.toggle('on', v.on);
  }
  async function toggleVoice() {
    SFX.unlock();
    if (voice.isOn()) { voice.leave(); toast('Left voice chat', 1400); return; }
    try {
      await voice.join();
      toast('🎤 You are on voice. Tap 🔊 to mute.', 2200);
    } catch (e) {
      // Chrome says "by system" when the phone or computer itself blocks the browser.
      const msg = !window.isSecureContext || !navigator.mediaDevices
        ? 'Voice needs the https link, opened in Chrome or Safari, not inside another app.'
        : e && /system/i.test(e.message || '')
          ? (/Android/i.test(navigator.userAgent)
            ? 'Your phone blocks the mic for Chrome. Settings → Apps → Chrome → Permissions → Microphone → Allow.'
            : 'Your computer blocks the mic for this browser. Mac: System Settings → Privacy & Security → Microphone → turn on your browser, then restart it.')
          : e && e.name === 'NotAllowedError'
            ? 'Mic blocked. Allow the mic for this site in your browser settings.'
            : e && e.name === 'NotReadableError'
              ? 'Another app is using the mic. Close it and try again.'
              : 'No mic found.';
      toast(msg, 7000);
    }
  }

  /* ----------------------------- helpers ---------------------------- */
  function toast(text, ms = 2200) {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.remove('show'), ms);
  }
  const sendMsg = (o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
  const nameOf = (i) => (i === seat ? 'You' : (players[i] ? players[i].name : '?'));
  const myName = () => ($('name').value.trim() || localStorage.getItem('int-name') || 'Player');

  // Every subset of the table that adds up to v (capped).
  function allCombos(table, v, cap = 60) {
    const cards = table.slice().sort((a, b) => rank(a) - rank(b));
    const out = [];
    const pick = [];
    (function dfs(i, s) {
      if (out.length >= cap) return;
      if (s === v) { out.push(pick.slice()); return; }
      for (let j = i; j < cards.length; j++) {
        if (s + rank(cards[j]) > v) break;
        pick.push(cards[j]); dfs(j + 1, s + rank(cards[j])); pick.pop();
      }
    })(0, 0);
    return out;
  }

  function cardEl(c, cls = '') {
    const el = document.createElement('div');
    el.className = `card ${suit(c) === 1 || suit(c) === 2 ? 'red' : 'black'} ${cls}`;
    el.dataset.c = c;
    el.setAttribute('aria-label', label(c) + (points(c) ? `, ${points(c)} points` : ''));
    const r = NAMES[rank(c) - 1];
    const s = SUITS[suit(c)];
    const corner = (k) => {
      const d = document.createElement('div');
      d.className = `corner ${k}`;
      const a = document.createElement('b'); a.textContent = r;
      const b = document.createElement('i'); b.textContent = s;
      d.append(a, b);
      return d;
    };
    const mid = document.createElement('div');
    mid.className = rank(c) > 10 ? 'mid face' : 'mid';
    mid.textContent = rank(c) > 10 ? r : s;
    if (rank(c) > 10) { const sm = document.createElement('i'); sm.textContent = s; mid.append(sm); }
    el.append(corner('tl'), mid, corner('br'));
    if (points(c)) {
      const p = document.createElement('div');
      p.className = 'pts';
      p.textContent = points(c);
      p.title = `${points(c)} points`;
      el.append(p);
    }
    return el;
  }

  /* ------------------------------ lobby ----------------------------- */
  function showScreen(id) {
    $('lobby').classList.toggle('hidden', id !== 'lobby');
    $('game').classList.toggle('hidden', id !== 'game');
  }

  function renderLobby() {
    if (!lobby) return;
    $('entry').classList.add('hidden');
    $('room').classList.remove('hidden');
    $('roomCode').textContent = lobby.code;
    const ol = $('players');
    ol.textContent = '';
    lobby.players.forEach((p) => {
      const li = document.createElement('li');
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = `hsl(${hue(p.i)} 70% 55%)`;
      const nm = document.createElement('span');
      nm.textContent = p.name + (p.i === seat ? ' (you)' : '') + (p.i === 0 ? ' · host' : '');
      nm.textContent += onVoiceIcon(p.i);
      li.append(dot, nm);
      if (!p.online) li.classList.add('offline');
      if (voiceState.talking.has(p.i)) li.classList.add('talk');
      ol.append(li);
    });
    const host = seat === 0;
    $('hostCtl').classList.toggle('hidden', !host);
    $('guestWait').classList.toggle('hidden', host);
    $('optLive').checked = !!lobby.opts.livePoints;
    $('optLevel').value = lobby.opts.botLevel || 'genius';
    $('optTimer').value = String(lobby.opts.turnSecs || 0);
    const n = lobby.players.length;
    $('btnStart').disabled = n < 3;
    $('btnAddBot').disabled = n >= 8;
    $('startHint').textContent = n < 3 ? `Need ${3 - n} more. Add bots or share the link.` : `${n} players. Each gets ${(52 - openCount(n)) / n} cards. ${openCount(n)} start open.`;
    $('liveNote').textContent = (lobby.opts.livePoints ? 'Live points are on: everyone sees pile points during play.' : 'Piles stay hidden until the round ends. Remember what was picked.')
      + (lobby.opts.botLevel === 'smart' ? ' Bots are Smart.' : ' Bots are Genius.')
      + (lobby.opts.turnSecs ? ` Each turn has ${lobby.opts.turnSecs} seconds; then a bot plays for you.` : ' No turn timer.');
  }
  function openCount(n) { let r = 52 % n; if (r < 3) r += n; return r; }

  /* ------------------------------ game ------------------------------ */
  const myTurn = () => state && state.status === 'playing' && state.turn === seat;

  function renderSeats() {
    // Everyone sits round the table at equal angles. You are at the bottom, and play
    // goes round clockwise from you, in seat order.
    const box = $('seats');
    box.textContent = '';
    const n = players.length;
    const me = Math.max(0, seat);
    for (let k = 0; k < n; k++) {
      const i = (me + k) % n;
      const a = Math.PI / 2 + (k * 2 * Math.PI) / n;
      const el = seatEl(i, i === seat);
      el.style.left = `${50 + 44 * Math.cos(a)}%`;
      el.style.top = `${50 + 44 * Math.sin(a)}%`;
      box.append(el);
      // First hand throws first this round; last hand (the seat before) throws last.
      // Drawn as its own layer, so held fans never cover it.
      if (Number.isInteger(state.starter)) {
        const first = state.starter, last = (state.starter + n - 1) % n;
        if (i === first || i === last) {
          const hb = document.createElement('div');
          hb.className = `hand-badge ${i === first ? 'first' : 'last'}`;
          hb.textContent = i === first ? '1st hand' : 'Last hand';
          hb.title = i === first ? 'Throws first this round' : 'Throws last this round';
          hb.style.left = el.style.left;
          hb.style.top = el.style.top;
          hb.style.setProperty('--dy', `${el.offsetHeight / 2}px`);
          box.append(hb);
        }
      }
      // Cards are held face down, fanned toward the table. Your own hand is below.
      const rot = `${(a * 180) / Math.PI + 270}deg`;
      const count = state.handCount ? state.handCount[i] : 0;
      // Held cards face their owner: the grip is toward the table, the wide top toward the player.
      if (i !== seat && count) box.append(placed(holdEl(i, count), a, 33.5, `${(a * 180) / Math.PI + 90}deg`));
      // The pile of picked cards sits face down beside each player.
      const pc = state.pileCount ? state.pileCount[i] : 0;
      if (pc) box.append(placed(pileEl(i, pc), a + (i === seat ? 0.42 : 0.3), i === seat ? 31 : 32, rot));
    }
  }

  function placed(el, a, r, rot) {
    el.style.left = `${50 + r * Math.cos(a)}%`;
    el.style.top = `${50 + r * Math.sin(a)}%`;
    el.style.setProperty('--rot', rot);
    return el;
  }
  function backEl() { const b = document.createElement('div'); b.className = 'back'; return b; }
  function holdEl(i, count) {
    const el = document.createElement('div');
    el.className = 'hold';
    el.dataset.hold = i;
    el.title = `${players[i] ? players[i].name : ''}: ${count} cards`;
    const spread = Math.min(11, 70 / Math.max(1, count));
    for (let k = 0; k < count; k++) {
      const b = backEl();
      b.style.setProperty('--f', `${(k - (count - 1) / 2) * spread}deg`);
      el.append(b);
    }
    if (state.turn === i && state.status === 'playing') el.classList.add('turn');
    return el;
  }
  function pileEl(i, count) {
    const el = document.createElement('div');
    el.className = 'pile';
    el.dataset.pile = i;
    el.title = 'Picked cards, face down';
    const layers = Math.min(7, 1 + Math.floor(count / 4));
    for (let k = 0; k < layers; k++) {
      const b = backEl();
      b.style.setProperty('--o', `${k * 1.6}px`);
      el.append(b);
    }
    return el;
  }

  // Size table cards so they all fit inside the round felt.
  /* ------------------- scattered table, no overlaps ------------------- */
  // Each table card keeps a random spot and tilt. Units: the felt's width = 1, centre = 0,0.
  // Cards only shrink in place when space runs out, so a spot never starts to overlap.
  const S0 = 0.135; // starting card width
  const SMIN = 0.06;
  const RIM = 0.44; // keep cards inside this radius, clear of the fans and piles
  const layout = new Map(); // card -> { x, y, r }
  let scale = S0;
  function resetLayout() { layout.clear(); scale = S0; }

  // Corners of a card at (x, y), turned by r, grown by gap g.
  function corners(p, w, h) {
    const c = Math.cos(p.r), s = Math.sin(p.r);
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [p.x + a * w * c - b * h * s, p.y + a * w * s + b * h * c]);
  }
  // Two turned boxes overlap unless some edge direction separates them.
  function hits(A, B) {
    for (const P of [A, B]) {
      for (let i = 0; i < 2; i++) {
        const nx = P[i + 1][1] - P[i][1], ny = P[i][0] - P[i + 1][0];
        let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
        for (const [x, y] of A) { const d = x * nx + y * ny; a0 = Math.min(a0, d); a1 = Math.max(a1, d); }
        for (const [x, y] of B) { const d = x * nx + y * ny; b0 = Math.min(b0, d); b1 = Math.max(b1, d); }
        if (a1 < b0 || b1 < a0) return false;
      }
    }
    return true;
  }
  function fits(p, others) {
    const w = scale / 2 + scale * 0.06, h = scale * 0.7 + scale * 0.06;
    const me = corners(p, w, h);
    if (me.some(([x, y]) => Math.hypot(x, y) > RIM)) return false;
    // The middle stays free: the thrown card and the cards being picked show there.
    if (hits(me, corners({ x: 0, y: 0, r: 0 }, scale * 1.45, scale * 1.05))) return false;
    return others.every((q) => !hits(me, corners(q, w, h)));
  }
  function placeCard(c) {
    const others = [...layout.values()];
    for (;;) {
      for (let t = 0; t < 500; t++) {
        const a = Math.random() * Math.PI * 2;
        const d = Math.sqrt(Math.random()) * RIM;
        const p = { x: d * Math.cos(a), y: d * Math.sin(a), r: ((Math.random() - 0.5) * 80 * Math.PI) / 180 };
        if (fits(p, others)) { layout.set(c, p); return; }
      }
      if (scale <= SMIN) break;
      scale = Math.max(SMIN, scale * 0.92); // shrink everyone in place, then try again
    }
    layout.set(c, { x: (Math.random() - 0.5) * RIM, y: (Math.random() - 0.5) * RIM, r: 0 });
  }

  function fitTable() {
    sizeRing();
    const D = $('felt').clientWidth;
    $('ring').style.setProperty('--cw', `${Math.round(scale * D)}px`);
    document.querySelectorAll('#table .card').forEach((el) => {
      const p = layout.get(+el.dataset.c);
      if (!p) return;
      el.style.left = `${50 + p.x * 100}%`;
      el.style.top = `${50 + p.y * 100}%`;
      el.style.setProperty('--r', `${p.r}rad`);
    });
  }

  function seatEl(i, mine) {
    const p = players[i] || { name: '?' };
    const el = document.createElement('div');
    el.className = 'seat' + (mine ? ' mine' : '');
    el.dataset.seat = i;
    el.style.setProperty('--h', hue(i));
    if (state.turn === i && state.status === 'playing') el.classList.add('turn');
    if (lobby && lobby.players[i] && !lobby.players[i].online) el.classList.add('offline');
    const av = document.createElement('div');
    av.className = 'av';
    av.textContent = p.bot ? '🤖' : (p.name[0] || '?').toUpperCase();
    const info = document.createElement('div');
    info.className = 'info';
    const nm = document.createElement('div');
    nm.className = 'nm';
    nm.textContent = mine ? `${p.name} (you)` : p.name;
    const st = document.createElement('div');
    st.className = 'st';
    st.textContent = state.pilePoints ? `${state.pilePoints[i]} pts` : '';
    info.append(nm, st);
    el.append(av, info);
    // On voice: a headphone badge, and a green glow while they speak.
    if (voiceState.roster[i]) {
      const vb = document.createElement('div');
      vb.className = 'vbadge';
      vb.textContent = voiceState.roster[i].muted ? '🔇' : '🎧';
      vb.title = voiceState.roster[i].muted ? 'On voice, muted' : 'On voice';
      el.append(vb);
    }
    if (voiceState.talking.has(i)) el.classList.add('talk');
    const lost = state.losses ? state.losses[i] : 0;
    if (lost) { const b = document.createElement('div'); b.className = 'lost'; b.textContent = `✖${lost}`; b.title = `Lost ${lost} rounds`; el.append(b); }
    if (state.lastTaker === i && state.status === 'playing') { const m = document.createElement('div'); m.className = 'mag'; m.textContent = '🧲'; m.title = 'Picked last: gets the table at the end'; el.append(m); }
    if (lobby && lobby.players[i] && !lobby.players[i].online) { const o = document.createElement('div'); o.className = 'away'; o.textContent = 'away'; el.append(o); }
    return el;
  }

  function renderTable() {
    const t = $('table');
    t.textContent = '';
    const picking = myTurn() && state.phase === 'take';
    const on = new Set(state.table || []);
    [...layout.keys()].forEach((c) => { if (!on.has(c)) layout.delete(c); });
    (state.table || []).forEach((c) => { if (!layout.has(c)) placeCard(c); });
    (state.table || []).forEach((c) => {
      const el = cardEl(c, picks.includes(c) ? 'pick' : '');
      if (picking) {
        el.classList.add('tap');
        el.onclick = () => togglePick(c);
      }
      t.append(el);
    });
    $('tableNote').textContent = state.table && state.table.length ? '' : 'Table is empty';
    fitTable();
    const pend = $('pending');
    pend.textContent = '';
    if (state.pending) {
      const p = state.pending;
      const lab = document.createElement('div');
      lab.className = 'plab';
      lab.textContent = p.seat === seat ? `You threw ${label(p.card)}` : `${nameOf(p.seat)} threw ${label(p.card)}`;
      const row = document.createElement('div');
      row.className = 'prow';
      row.append(cardEl(p.card, 'thrown'));
      p.taken.forEach((c) => row.append(cardEl(c, 'taken')));
      pend.append(lab, row);
    }
  }

  let dragActive = false; // a redraw mid-drag would orphan the dragged card
  let redrawLater = false;
  function renderHand() {
    if (dragActive) { redrawLater = true; return; }
    const h = $('hand');
    h.textContent = '';
    const can = myTurn() && state.phase === 'throw';
    h.classList.toggle('active', can);
    const n = hand.length;
    const cw = parseFloat(getComputedStyle(h).getPropertyValue('--hw')) || 70;
    const W = h.clientWidth - 16;
    h.style.setProperty('--ov', `${n > 1 ? Math.min(6, (W - n * cw) / (n - 1)) : 0}px`);
    const half = Math.max(1, (n - 1) / 2);
    h.style.setProperty('--drop', `${Math.min(0.6, 14 / (half * half))}px`);
    h.style.setProperty('--tilt', `${Math.min(1.2, 9 / half)}deg`);
    syncOrder();
    order.forEach((c, k) => {
      const el = cardEl(c, c === lifted ? 'lift' : '');
      el.style.setProperty('--k', k - (n - 1) / 2);
      el.onclick = () => { if (!noClick) tapHand(c); };
      el.onpointerdown = (e) => startDrag(e, c, el);
      h.append(el);
    });
    $('btnSort').classList.toggle('hidden', !hand.length);
  }

  /* --------------------- arranging your own hand --------------------- */
  // Your order is yours alone: it lives in this browser and is never sent anywhere.
  let order = [];
  let noClick = false;
  let sortMode = 0;
  const SORTS = [
    ['by suit', (a, b) => suit(a) - suit(b) || rank(a) - rank(b)],
    ['by number', (a, b) => rank(a) - rank(b) || suit(a) - suit(b)],
    ['by points', (a, b) => points(b) - points(a) || rank(a) - rank(b)],
  ];
  const orderKey = () => `int-order-${code}`;
  function syncOrder() {
    if (!order.length) { try { order = JSON.parse(localStorage.getItem(orderKey()) || '[]'); } catch { order = []; } }
    const keep = order.filter((c) => hand.includes(c));
    order = keep.concat(hand.filter((c) => !keep.includes(c)));
  }
  const saveOrder = () => localStorage.setItem(orderKey(), JSON.stringify(order));

  function sortHand() {
    const [name, fn] = SORTS[sortMode];
    sortMode = (sortMode + 1) % SORTS.length;
    const before = snapshot();
    order = hand.slice().sort(fn);
    saveOrder();
    renderHand();
    animate(before, []);
    $('btnSort').textContent = `Sort ${SORTS[sortMode][0]}`;
    toast(`Sorted ${name}.`, 1200);
  }

  // Drag a card sideways to move it. On your turn, drag it up onto the table to throw it.
  function startDrag(e, c, el) {
    if (e.button > 0) return;
    const h = $('hand');
    let x0 = e.clientX;
    const y0 = e.clientY;
    let dragging = false;
    let dy = 0;
    const move = (ev) => {
      const dx = ev.clientX - x0;
      dy = ev.clientY - y0;
      if (!dragging) {
        if (Math.hypot(dx, dy) < 8) return;
        dragging = true;
        dragActive = true;
        el.classList.add('drag');
      }
      el.style.transform = `translate(${dx}px, ${dy}px) scale(1.08)`;
      el.classList.toggle('toss', dy < -70 && myTurn() && state.phase === 'throw');
      // Where would it go? Count the other cards whose centre is left of the pointer.
      const others = [...h.children].filter((x) => x !== el);
      const px = el.offsetLeft + el.offsetWidth / 2 + dx;
      const idx = others.filter((x) => x.offsetLeft + x.offsetWidth / 2 < px).length;
      const cur = [...h.children].indexOf(el);
      if (idx !== cur) {
        const before = new Map(others.map((x) => [x, x.getBoundingClientRect()]));
        const oldLeft = el.offsetLeft;
        h.insertBefore(el, others[idx] || null);
        x0 += el.offsetLeft - oldLeft; // keep the card under the finger
        el.style.transform = `translate(${ev.clientX - x0}px, ${dy}px) scale(1.08)`;
        [...h.children].forEach((x, k) => x.style.setProperty('--k', k - (h.children.length - 1) / 2));
        others.forEach((x) => flip(x, before.get(x), x.getBoundingClientRect()));
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (!dragging) return;
      dragActive = false;
      noClick = true;
      setTimeout(() => { noClick = false; }, 0);
      el.classList.remove('drag', 'toss');
      order = [...h.children].map((x) => +x.dataset.c);
      saveOrder();
      if (dy < -70 && myTurn() && state.phase === 'throw') {
        lifted = -1;
        sendMsg({ type: 'throw', card: c });
        if (redrawLater) { redrawLater = false; renderHand(); }
        return;
      }
      el.style.transform = '';
      redrawLater = false;
      renderHand();
    };
    // Listen on the window: moving the card in the page would drop element-level tracking.
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  function renderPrompt() {
    const pt = $('promptText');
    $('prompt').classList.remove('me');
    if (!state) { pt.textContent = ''; return; }
    if (state.status === 'between') { pt.textContent = 'Round over.'; return; }
    if (myTurn()) {
      $('prompt').classList.add('me');
      if (state.phase === 'throw') pt.textContent = lifted >= 0 ? `Tap ${label(lifted)} again to throw it.` : 'Your turn. Tap a card, then tap again to throw.';
      else {
        const v = state.pending.v;
        const sum = picks.reduce((s, c) => s + rank(c), 0);
        pt.textContent = picks.length
          ? `Pick cards that add up to ${v}: ${picks.map((c) => rank(c)).join(' + ')} = ${sum}`
          : `You must pick table cards that add up to ${v}.`;
      }
      return;
    }
    const who = nameOf(state.turn);
    pt.textContent = state.phase === 'take' ? `${who} is picking cards that add up to ${state.pending.v}.` : `${who} is thinking…`;
  }

  function renderBoard() {
    const body = $('scoreBody');
    body.textContent = '';
    const last = state.history && state.history.length ? state.history[state.history.length - 1] : null;
    const most = Math.max(0, ...(state.losses || []));
    players.forEach((p, i) => {
      const tr = document.createElement('tr');
      if (i === seat) tr.classList.add('me');
      if (most > 0 && state.losses[i] === most) tr.classList.add('worst');
      const a = document.createElement('td');
      const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = `hsl(${hue(i)} 70% 55%)`;
      const nm = document.createElement('span'); nm.textContent = p.name;
      a.append(dot, nm);
      const b = document.createElement('td'); b.textContent = state.losses ? state.losses[i] : 0;
      const c = document.createElement('td'); c.textContent = last ? last.pts[i] : '–';
      if (last && last.losers.includes(i)) c.classList.add('bad');
      tr.append(a, b, c);
      body.append(tr);
    });
    const hl = $('historyList');
    hl.textContent = '';
    (state.history || []).slice().reverse().forEach((h) => {
      const li = document.createElement('li');
      li.textContent = `${h.losers.map((i) => players[i] ? players[i].name : '?').join(' & ')} lost · ${Math.max(...h.pts)} pts`;
      hl.append(li);
    });
    $('roundInfo').textContent = state.status === 'between' ? `Round ${state.rounds}` : `Round ${state.rounds + 1}`;
  }

  function nextStarter(r) {
    const n = players.length;
    const order = (i) => (i - r.starter + n) % n;
    const loser = r.result.losers.reduce((a, b) => (order(b) > order(a) ? b : a));
    return { loser, start: (loser + 1) % n };
  }

  function renderOver() {
    const m = $('over');
    if (!(state.status === 'between' && state.result)) { m.classList.add('hidden'); return; }
    const res = state.result;
    const lostMe = res.losers.includes(seat);
    $('overTitle').textContent = res.losers.length > 1
      ? `${res.losers.map(nameOf).join(' & ')} tie for most points`
      : lostMe ? 'You lose this round' : `${nameOf(res.losers[0])} loses this round`;
    const ol = $('overList');
    ol.textContent = '';
    players.map((p, i) => i).sort((a, b) => res.pts[a] - res.pts[b]).forEach((i) => {
      const li = document.createElement('li');
      if (res.losers.includes(i)) li.classList.add('bad');
      const nm = document.createElement('span'); nm.className = 'onm'; nm.textContent = nameOf(i);
      const pts = document.createElement('b'); pts.textContent = `${res.pts[i]}`;
      const cards = document.createElement('span'); cards.className = 'ocards';
      (state.piles ? state.piles[i] : []).filter(points).sort((a, b) => points(b) - points(a)).forEach((c) => {
        const s = document.createElement('span');
        s.className = suit(c) === 1 || suit(c) === 2 ? 'r' : '';
        s.textContent = label(c);
        cards.append(s);
      });
      li.append(nm, cards, pts);
      ol.append(li);
    });
    const nx = nextStarter(state);
    $('overNext').textContent = `Next round: ${nameOf(nx.start)} starts, and ${nx.loser === seat ? 'you throw' : nameOf(nx.loser) + ' throws'} last.`;
    if (!resultsClosed) m.classList.remove('hidden');
    renderReady();
  }

  // Between rounds every player marks ready. The round starts when all who are here are ready.
  let resultsClosed = false;
  function renderReady() {
    const between = state && state.status === 'between';
    const ready = new Set(between ? state.ready || [] : []);
    const waiting = between ? state.waiting || [] : [];
    const mine = ready.has(seat);
    const box = $('readyList');
    box.textContent = '';
    if (between) {
      players.forEach((p, i) => {
        const chip = document.createElement('span');
        const away = !p.bot && lobby && lobby.players[i] && !lobby.players[i].online;
        const ok = p.bot || ready.has(i);
        chip.className = `rchip ${ok ? 'ok' : away ? 'away' : 'wait'}`;
        chip.textContent = `${ok ? '✓' : away ? '–' : '…'} ${i === seat ? 'You' : p.name}`;
        chip.title = ok ? 'Ready' : away ? 'Away: will not hold up the round' : 'Not ready yet';
        box.append(chip);
      });
    }
    const left = waiting.filter((i) => i !== seat).map(nameOf);
    const text = mine
      ? (left.length ? `Waiting for ${left.join(', ')}…` : 'Starting…')
      : 'Round over. Get ready for the next one.';
    for (const id of ['btnNext', 'btnReadyBar']) {
      $(id).textContent = mine ? 'Not ready' : "I'm ready";
      $(id).classList.toggle('primary', !mine);
    }
    $('readyText').textContent = text;
    $('readyBar').classList.toggle('hidden', !(between && resultsClosed));
  }
  const toggleReady = () => sendMsg({ type: 'ready', on: !(state && (state.ready || []).includes(seat)) });

  // Shuffle again: open until the first card is played. Shows how many have agreed.
  function renderShuffle() {
    const b = $('btnShuffle');
    const show = !!(state && state.fresh && seat >= 0);
    b.classList.toggle('hidden', !show);
    if (!show) return;
    const votes = new Set(state.shuffle || []);
    const humans = players.filter((p, i) => !p.bot && !(lobby && lobby.players[i] && !lobby.players[i].online)).map((p) => p.i);
    const yes = humans.filter((i) => votes.has(i)).length;
    const mine = votes.has(seat);
    b.textContent = mine ? `✓ Shuffle again (${yes}/${humans.length})` : `🔀 Shuffle again${yes ? ` (${yes}/${humans.length})` : ''}`;
    b.classList.toggle('on', mine);
    b.title = mine ? 'Tap to take back your vote' : 'If everyone agrees before the first card, all cards are dealt again';
  }

  function render() {
    if (!state) return;
    renderShuffle();
    renderReady();
    renderSeats();
    renderTable();
    renderHand();
    renderPrompt();
    renderBoard();
  }

  /* --------------------------- animation ---------------------------- */
  function snapshot() {
    const m = new Map();
    document.querySelectorAll('#game [data-c]').forEach((el) => m.set(+el.dataset.c, el.getBoundingClientRect()));
    return m;
  }
  // Thrown cards leave from the player's held fan; picked cards land on their pile.
  const seatRect = (i, kind) => {
    const el = (kind && document.querySelector(`#game [data-${kind}="${i}"]`)) || document.querySelector(`#game [data-seat="${i}"]`);
    return el && el.getBoundingClientRect();
  };

  function flip(el, from, to, fromSeat) {
    const s = fromSeat ? 0.35 : from.width / to.width;
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    el.style.transition = 'none';
    // Table cards sit centred on their spot and tilted; keep that under the slide.
    const base = el.parentElement && el.parentElement.id === 'table' ? ' translate(-50%, -50%) rotate(var(--r))' : '';
    el.style.transform = `translate(${dx}px, ${dy}px) scale(${s})${base}`;
    el.getBoundingClientRect();
    el.style.transition = 'transform 460ms cubic-bezier(.2,.8,.2,1)';
    el.style.transform = '';
    setTimeout(() => { el.style.transition = ''; }, 500);
  }

  function flyAway(c, from, to, delay) {
    if (!to) return;
    const el = cardEl(c, 'fly');
    el.style.left = `${from.left}px`;
    el.style.top = `${from.top}px`;
    el.style.width = `${from.width}px`;
    el.style.height = `${from.height}px`;
    document.body.append(el);
    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height / 2 - (from.top + from.height / 2);
    setTimeout(() => {
      el.style.transform = `translate(${dx}px, ${dy}px) scale(0.3) rotate(${(Math.random() - 0.5) * 40}deg)`;
      el.style.opacity = '0.1';
    }, 30 + delay);
    setTimeout(() => el.remove(), 700 + delay);
  }

  // Every thrown card is shown big in the middle for everyone, then it goes to its spot.
  const SPOT_IN = 380, SPOT_HOLD = 1500, SPOT_OUT = 460;
  let spot = null; // { el, tag, target, timers }
  function endSpot() {
    if (!spot) return;
    spot.timers.forEach(clearTimeout);
    spot.el.remove();
    spot.tag.remove();
    if (spot.target && spot.target.isConnected) spot.target.style.visibility = '';
    spot = null;
  }
  function spotlight(c, p, from) {
    endSpot();
    const target = document.querySelector(`#table [data-c="${c}"], #pending [data-c="${c}"]`);
    if (target) target.style.visibility = 'hidden';
    const felt = $('felt').getBoundingClientRect();
    const w = Math.min(150, felt.width * 0.26);
    const h = w * 1.4;
    const cx = felt.left + felt.width / 2, cy = felt.top + felt.height / 2;
    const el = cardEl(c, 'spot');
    el.style.cssText += `left:${cx - w / 2}px;top:${cy - h / 2}px;width:${w}px;--w:${w}px;`;
    const tag = document.createElement('div');
    tag.className = 'spotTag';
    tag.textContent = `${p === seat ? 'You' : nameOf(p)} played ${label(c)}`;
    tag.style.left = `${cx}px`;
    tag.style.top = `${cy - h / 2 - 14}px`;
    document.body.append(el, tag);
    // Fly in from the player's hand.
    if (from) {
      const dx = from.left + from.width / 2 - cx, dy = from.top + from.height / 2 - cy;
      el.style.transform = `translate(${dx}px, ${dy}px) scale(${Math.max(0.2, from.width / w)})`;
    } else el.style.transform = 'scale(0.4)';
    el.getBoundingClientRect();
    el.style.transition = `transform ${SPOT_IN}ms cubic-bezier(.2,.9,.3,1.2)`;
    el.style.transform = 'rotate(-3deg)';
    spot = { el, tag, target, timers: [] };
    const s = spot;
    // Then fly to where it lands on the table (or the pick area).
    s.timers.push(setTimeout(() => {
      tag.classList.add('out');
      const t = s.target && s.target.isConnected ? s.target.getBoundingClientRect() : null;
      if (!t) { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; return; }
      el.style.transition = `transform ${SPOT_OUT}ms cubic-bezier(.4,0,.2,1)`;
      el.style.transform = `translate(${t.left + t.width / 2 - cx}px, ${t.top + t.height / 2 - cy}px) scale(${t.width / w})`;
    }, SPOT_IN + SPOT_HOLD));
    s.timers.push(setTimeout(() => { if (spot === s) endSpot(); }, SPOT_IN + SPOT_HOLD + SPOT_OUT + 20));
  }

  function animate(before, events) {
    const owner = new Map();
    const thrower = new Map();
    events.forEach((e) => {
      if (e.k === 'pile' || e.k === 'sweep') e.cards.forEach((c) => owner.set(c, e.p));
      if (e.k === 'throw') thrower.set(e.card, e.p);
    });
    // Thrown cards get the spotlight instead of a plain slide.
    thrower.forEach((p, c) => {
      if (!document.querySelector(`#game [data-c="${c}"]`)) return;
      spotlight(c, p, before.get(c) || seatRect(p, 'hold'));
    });
    document.querySelectorAll('#game [data-c]').forEach((el) => {
      const c = +el.dataset.c;
      if (thrower.has(c)) return;
      let from = before.get(c);
      let fromSeat = false;
      if (!from && thrower.has(c)) { from = seatRect(thrower.get(c), 'hold'); fromSeat = true; }
      if (from) flip(el, from, el.getBoundingClientRect(), fromSeat);
    });
    let k = 0;
    before.forEach((r, c) => {
      if (document.querySelector(`#game [data-c="${c}"]`) || !owner.has(c)) return;
      flyAway(c, r, seatRect(owner.get(c), 'pile'), 40 * k++);
    });
  }

  /* ----------------------------- input ------------------------------ */
  function tapHand(c) {
    SFX.unlock();
    if (!myTurn() || state.phase !== 'throw') { toast(myTurn() ? 'Pick your cards first.' : 'Wait for your turn.'); return; }
    if (lifted === c) {
      lifted = -1;
      sendMsg({ type: 'throw', card: c });
      return;
    }
    lifted = c;
    renderHand();
    renderPrompt();
  }

  function togglePick(c) {
    SFX.unlock();
    if (!myTurn() || state.phase !== 'take') return;
    clearTimeout(autoTimer);
    const v = state.pending.v;
    picks = picks.includes(c) ? picks.filter((x) => x !== c) : picks.concat(c);
    const sum = picks.reduce((s, x) => s + rank(x), 0);
    if (sum === v) {
      sendMsg({ type: 'take', cards: picks });
    } else if (sum > v) {
      toast(`${picks.map(rank).join(' + ')} = ${sum}. That is more than ${v}.`);
      picks = [];
    }
    renderTable();
    renderPrompt();
  }

  // Only one way to pick? Take it for the player after a short look.
  function maybeAutoPick() {
    clearTimeout(autoTimer);
    if (!myTurn() || state.phase !== 'take') return;
    const combos = allCombos(state.table, state.pending.v, 2);
    if (combos.length !== 1) return;
    const only = combos[0];
    picks = only.slice();
    renderTable();
    $('promptText').textContent = `Only one way to make ${state.pending.v}: ${only.map(label).join(' + ')}. Taking it.`;
    autoTimer = setTimeout(() => sendMsg({ type: 'take', cards: only }), spot ? SPOT_IN + SPOT_HOLD + SPOT_OUT : 900); // let the played card be seen first
  }

  /* ----------------------------- timer ------------------------------ */
  // Size the round table to the biggest square that fits, in px (no container units needed).
  function sizeRing() {
    const st = $('stage');
    if (!st) return;
    const side = Math.max(160, Math.floor(Math.min(st.clientWidth, st.clientHeight)));
    const ring = $('ring');
    ring.style.setProperty('--ring', `${side}px`);
    ring.style.setProperty('--u', `${side / 100}px`);
  }
  new ResizeObserver(() => { sizeRing(); if (state && state.table) fitTable(); }).observe($('stage'));
  window.addEventListener('resize', () => { sizeRing(); if (state && state.table) fitTable(); });

  setInterval(() => {
    const bar = $('timer');
    if (!deadlineAt || !state || state.status !== 'playing') { bar.classList.remove('on'); return; }
    const left = deadlineAt - Date.now();
    const limit = state.limit || 45000;
    bar.classList.add('on');
    bar.firstElementChild.style.width = `${Math.max(0, Math.min(100, (left / limit) * 100))}%`;
    bar.classList.toggle('low', left < Math.min(10000, limit / 3));
    // Seconds left, shown beside the bar.
    bar.dataset.s = `${Math.max(0, Math.ceil(left / 1000))}s`;
  }, 250);

  /* --------------------------- networking --------------------------- */
  function applyState(s) {
    state = s;
    deadlineAt = s.deadline ? Date.now() + (s.deadline - s.now) : null;
    if (!(myTurn() && s.phase === 'take')) picks = picks.filter(() => false);
    else picks = picks.filter((c) => s.table.includes(c));
    if (!(myTurn() && s.phase === 'throw')) lifted = -1;
  }

  function onMessage(m) {
    switch (m.type) {
      case 'joined': {
        if (build && m.build && m.build !== build) { location.reload(); return; }
        code = m.code; seat = m.seat; token = m.token;
        voice.setSeat(m.seat); voice.rejoin();
        localStorage.setItem(`int-token-${code}`, token);
        localStorage.setItem('int-last', code);
        history.replaceState(null, '', `/?room=${code}`);
        break;
      }
      case 'lobby': {
        lobby = m;
        players = m.players;
        if (m.status === 'lobby') { state = null; showScreen('lobby'); renderLobby(); } else if (state) render();
        break;
      }
      case 'start': {
        resetLayout();
        players = m.players;
        applyState(m.state);
        hand = [];
        clearTimeout(overTimer);
        resultsClosed = false;
        $('over').classList.add('hidden');
        $('readyBar').classList.add('hidden');
        showScreen('game');
        render();
        renderOver();
        if (m.reshuffled) toast(`🔀 Everyone agreed. Cards shuffled and dealt again. ${nameOf(state.turn)} still starts.`, 3200);
        else if (!m.resume) toast(`New round. ${nameOf(state.turn)} starts.`);
        break;
      }
      case 'hand': {
        const before = snapshot();
        hand = m.cards;
        if (lifted >= 0 && !hand.includes(lifted)) lifted = -1;
        renderHand();
        animate(before, []);
        break;
      }
      case 'update': {
        const before = snapshot();
        const mine = m.events.filter((e) => e.k === 'throw' && e.p === seat).map((e) => e.card);
        hand = hand.filter((c) => !mine.includes(c));
        applyState(m.state);
        render();
        animate(before, m.events);
        m.events.forEach((e) => {
          if (e.k === 'throw') SFX.flick();
          if (e.k === 'pile') SFX.take();
          if (e.k === 'sweep') { SFX.sweep(); toast(`${nameOf(e.p)} picked last and gets the ${e.cards.length} cards left.`, 2600); }
          if (e.k === 'over') {
            clearTimeout(overTimer);
            resultsClosed = false;
            overTimer = setTimeout(() => { e.losers.includes(seat) ? SFX.lose() : SFX.safe(); renderOver(); }, 1400);
          }
        });
        const key = `${state.turn}:${state.phase}:${(state.handCount || []).join()}`;
        if (myTurn() && state.phase === 'throw' && key !== lastTurnKey) SFX.turn();
        lastTurnKey = key;
        maybeAutoPick();
        break;
      }
      case 'ready': {
        if (state && state.status === 'between') { state.ready = m.ready; state.waiting = m.waiting; renderReady(); }
        break;
      }
      case 'voice': voice.onRoster(m.voice); break;
      case 'rtc': voice.onRtc(m.from, m.data); break;
      case 'error': {
        toast(m.text, 3000);
        if (/Room not found|already started/.test(m.text) && !state) {
          localStorage.removeItem(`int-token-${code || $('code').value}`);
          code = null;
          $('entry').classList.remove('hidden');
          $('room').classList.add('hidden');
          history.replaceState(null, '', '/');
        }
        if (/Pick|add up|table/.test(m.text)) { picks = []; render(); }
        break;
      }
      default:
    }
  }

  let retry = 0;
  function connect(first) {
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => {
      retry = 0;
      if (first) first();
      else if (code) sendMsg({ type: 'join', code, token: localStorage.getItem(`int-token-${code}`), name: myName() });
    };
    ws.onmessage = (e) => { try { onMessage(JSON.parse(e.data)); } catch (err) { console.error(err); } };
    ws.onclose = () => {
      if (!code) return;
      setTimeout(() => connect(), Math.min(4000, 500 * ++retry));
    };
  }
  const wake = () => { if (code && (!ws || ws.readyState > 1)) connect(); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', wake);

  /* ----------------------------- buttons ---------------------------- */
  function saveName() { localStorage.setItem('int-name', myName()); }
  $('btnCreate').onclick = () => {
    SFX.unlock(); saveName();
    connect(() => sendMsg({ type: 'create', name: myName() }));
    if (ws.readyState === 1) sendMsg({ type: 'create', name: myName() });
  };
  $('btnJoin').onclick = () => {
    SFX.unlock(); saveName();
    const c = $('code').value.trim().toUpperCase();
    if (c.length !== 5) { toast('Room codes have 5 letters.'); return; }
    code = c;
    const j = () => sendMsg({ type: 'join', code: c, token: localStorage.getItem(`int-token-${c}`), name: myName() });
    if (ws && ws.readyState === 1) j(); else connect(j);
  };
  $('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnJoin').click(); });
  $('btnAddBot').onclick = () => sendMsg({ type: 'addBot' });
  $('btnRemoveBot').onclick = () => sendMsg({ type: 'removeBot' });
  $('optLive').onchange = (e) => sendMsg({ type: 'options', livePoints: e.target.checked });
  $('optLevel').onchange = (e) => sendMsg({ type: 'options', botLevel: e.target.value });
  $('optTimer').onchange = (e) => sendMsg({ type: 'options', turnSecs: +e.target.value });
  $('btnStart').onclick = () => { SFX.unlock(); sendMsg({ type: 'start' }); };
  $('btnShuffle').onclick = () => sendMsg({ type: 'shuffle', on: !(state && (state.shuffle || []).includes(seat)) });
  $('btnNext').onclick = toggleReady;
  $('btnReadyBar').onclick = toggleReady;
  $('btnResults').onclick = () => { resultsClosed = false; renderOver(); };
  $('btnCopy').onclick = () => {
    const url = `${location.origin}/?room=${code}`;
    (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(() => toast('Link copied.'), () => toast(url, 5000));
  };
  $('btnSort').onclick = sortHand;
  $('btnVoice').onclick = toggleVoice;
  $('btnVoiceLobby').onclick = toggleVoice;
  $('btnMute').onclick = () => voice.setMuted(!voice.isMuted());
  window.addEventListener('resize', renderVoice);
  renderVoice();
  $('btnBoard').onclick = () => $('board').classList.toggle('open');
  $('btnBoardClose').onclick = () => $('board').classList.remove('open');
  // Closing the results box keeps the Ready button on screen in a bar.
  $('over').addEventListener('click', (e) => {
    if (e.target.id !== 'over') return;
    resultsClosed = true;
    $('over').classList.add('hidden');
    renderReady();
  });

  /* ------------------------------ start ----------------------------- */
  $('name').value = localStorage.getItem('int-name') || '';
  fetch('/config.json').then((r) => r.json()).then((c) => { build = c.build; }).catch(() => {});
  const q = new URLSearchParams(location.search).get('room');
  if (q) {
    $('code').value = q.toUpperCase().slice(0, 5);
    if (localStorage.getItem(`int-token-${$('code').value}`) || localStorage.getItem('int-name')) $('btnJoin').click();
  }
})();
