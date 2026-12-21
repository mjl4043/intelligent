'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const G = require('./game');
const B = require('./bot');
const X = require('./genius');
const GENIUS_MS = parseInt(process.env.GENIUS_MS || '250', 10); // think time per Genius move

const rnd = () => crypto.randomInt(1e9) / 1e9;

// Private by default: loopback only. Render sets HOST=0.0.0.0 behind its https proxy.
const HOST = process.env.HOST || '127.0.0.1';
const PORT = parseInt(process.env.PORT || '3000', 10);
const PUBLIC = path.join(__dirname, 'public');
const MAX_ROOMS = 25;
const MAX_CONNS = 200;
const TURN_CHOICES = [0, 15, 30, 45, 60, 90]; // seconds per turn; 0 = no timer (setup option)
const SPEED = parseFloat(process.env.SPEED || '1'); // tests only: shrink bot delays
const BOT_NAMES = ['Ada', 'Turing', 'Nash', 'Gauss', 'Euler', 'Noether', 'Riemann', 'Hilbert'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
  "connect-src 'self' ws: wss:", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
].join('; ');

// Build id: open tabs on older code reload themselves.
const BUILD = crypto.createHash('sha1')
  .update(['public/app.js', 'public/voice.js', 'game.js'].map((f) => fs.readFileSync(path.join(__dirname, f))).join('\n'))
  .digest('hex').slice(0, 12);

function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  let urlPath;
  try { urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (urlPath === '/config.json') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(JSON.stringify({ build: BUILD }));
  }
  if (urlPath === '/') urlPath = '/index.html';
  const file = path.normalize(path.join(PUBLIC, urlPath));
  if (!file.startsWith(PUBLIC + path.sep) || !MIME[path.extname(file)]) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)], 'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache',
      'Permissions-Policy': 'microphone=(self), camera=()',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

const server = http.createServer(serveStatic);
const wss = new WebSocketServer({ noServer: true, maxPayload: 12 * 1024 }); // voice setup (SDP) needs up to ~10 KB
server.on('upgrade', (req, socket, head) => {
  // Same-origin only: the page that opens the socket must come from this host.
  let ok = false;
  try { ok = req.url === '/ws' && !!req.headers.origin && new URL(req.headers.origin).host === req.headers.host; } catch { ok = false; }
  if (!ok || wss.clients.size >= MAX_CONNS) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy(); }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

/* ------------------------------ rooms ------------------------------ */
const rooms = new Map();
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 5; i++) c += ALPHABET[crypto.randomInt(ALPHABET.length)];
    if (!rooms.has(c)) return c;
  }
}
const newToken = () => crypto.randomBytes(16).toString('hex');
const cleanName = (s) => String(s || '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 14) || 'Player';
function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcast(room, obj) { room.players.forEach((pl) => send(pl.ws, obj)); }

function publicPlayers(room) {
  return room.players.map((p, i) => ({ i, name: p.name, bot: p.bot, online: p.bot || !!p.ws }));
}
function publicLobby(room) {
  return { type: 'lobby', code: room.code, status: room.status, opts: room.opts, players: publicPlayers(room), host: 0 };
}
// What everyone may see. Hands and piles are face down: only counts, unless live points is on.
function publicState(room) {
  const r = room.round;
  const m = room.match;
  const s = {
    status: room.status,
    losses: m ? m.losses : [],
    rounds: m ? m.rounds : 0,
    history: m ? m.history : [],
    opts: room.opts,
  };
  if (!r) return s;
  Object.assign(s, {
    turn: r.turn, phase: r.phase, starter: r.starter, table: r.table,
    handCount: r.hands.map((h) => h.length), pileCount: r.piles.map((p) => p.length),
    pending: r.pending, lastTaker: r.lastTaker, result: r.result,
    deadline: room.deadline, limit: room.limit || 0, now: Date.now(),
  });
  if (room.opts.livePoints || r.phase === 'over') s.pilePoints = r.piles.map(G.sumPoints);
  if (r.phase === 'over') s.piles = r.piles;
  if (room.status === 'between') { s.ready = [...room.ready]; s.waiting = waitingFor(room); }
  // Before the first card of a round, players may vote to shuffle and deal again.
  s.fresh = room.status === 'playing' && r.log.length === 0 && r.phase === 'throw';
  s.shuffle = [...room.shuffle];
  return s;
}
function sendPrivate(room, i) {
  const r = room.round;
  if (!r || !room.players[i]) return;
  send(room.players[i].ws, { type: 'hand', cards: r.hands[i].slice() });
}
function sendPrivates(room) { room.players.forEach((pl, i) => { if (!pl.bot) sendPrivate(room, i); }); }

function delayFor(events) {
  let t = 0;
  for (const e of events) {
    if (e.k === 'throw') t += 2300; // everyone sees the played card big for ~1.5 s (client spotlight)
    else if (e.k === 'take') t += 650;
    else if (e.k === 'pile') t += 500;
    else if (e.k === 'sweep') t += 1400;
  }
  return t;
}

function pushUpdate(room, events) {
  const r = room.round;
  if (r.phase === 'over' && room.status === 'playing') {
    room.next = G.applyResult(room.match, r);
    room.status = 'between';
    clearTimeout(room.timer);
    room.deadline = null;
    room.ready = new Set(); // each player marks ready; bots are always ready
  }
  if (room.status === 'playing') schedule(room, delayFor(events));
  broadcast(room, { type: 'update', events, state: publicState(room) });
  sendPrivates(room);
}

// The seat to act is a bot, an offline player, or a human who ran out of time.
function schedule(room, afterMs) {
  clearTimeout(room.timer);
  const r = room.round;
  const pl = room.players[r.turn];
  const auto = pl.bot || !pl.ws;
  // Turn timer is a setup option. Off: a player who is here takes as long as they like.
  const secs = room.opts.turnSecs || 0;
  if (!auto && !secs) { room.deadline = null; ++room.stamp; return; }
  const limit = secs * 1000;
  const wait = auto ? afterMs + (r.phase === 'take' ? 450 : 750) : afterMs + limit;
  room.deadline = auto ? null : Date.now() + wait;
  room.limit = auto ? null : limit;
  const stamp = ++room.stamp;
  room.timer = setTimeout(() => {
    if (room.stamp !== stamp || room.status !== 'playing') return;
    autoStep(room);
  }, wait * SPEED);
}

// Bots play at the room's level. An away human gets the plain Smart play, so a bot
// never plays better for them than they would.
function autoStep(room) {
  const r = room.round;
  const genius = room.players[r.turn].bot && room.opts.botLevel === 'genius';
  if (r.phase === 'throw') {
    const card = genius ? X.chooseThrow(G.viewFor(r, r.turn), rnd, GENIUS_MS) : B.chooseThrow(r, r.turn, rnd);
    pushUpdate(room, G.doThrow(r, r.turn, card));
  } else if (r.phase === 'take') {
    const cards = genius ? X.chooseTake(G.viewFor(r, r.turn), rnd, GENIUS_MS) : B.chooseTake(r);
    pushUpdate(room, G.doTake(r, r.turn, cards));
  }
}

// Between rounds: who still has to say ready. Bots and players who are away don't hold
// up the others; an away player joins the new round where they left off.
const waitingFor = (room) => room.players.map((p, i) => i).filter((i) => !room.players[i].bot && room.players[i].ws && !room.ready.has(i));
function maybeNextRound(room) {
  if (room.status !== 'between') return;
  if (!room.players.some((p) => !p.bot && p.ws)) return; // nobody here: wait for someone
  if (waitingFor(room).length === 0) startRound(room, room.next);
  else broadcast(room, { type: 'ready', ready: [...room.ready], waiting: waitingFor(room) });
}

// Shuffle again: every player who is here must agree, before anyone has played a card.
// Bots always agree. The new deal keeps the same first and last hands.
const SHUFFLE_WINDOW_MS = +(process.env.SHUFFLE_MS || 8000); // a bot holding first hand waits this long, so people can vote
function maybeReshuffle(room) {
  const r = room.round;
  if (room.status !== 'playing' || !r || r.log.length || r.phase !== 'throw') return;
  const humans = room.players.map((p, i) => i).filter((i) => !room.players[i].bot && room.players[i].ws);
  if (!humans.length || !humans.every((i) => room.shuffle.has(i))) {
    broadcast(room, { type: 'update', events: [], state: publicState(room) });
    return;
  }
  startRound(room, r.starter, true);
}

function startRound(room, starter, reshuffled) {
  room.ready = new Set();
  room.shuffle = new Set();
  room.round = G.createRound(room.players.length, starter, rnd);
  room.status = 'playing';
  const pl = room.players[starter];
  schedule(room, pl.bot || !pl.ws ? SHUFFLE_WINDOW_MS : 1800);
  broadcast(room, { type: 'start', reshuffled: !!reshuffled, players: publicPlayers(room), state: publicState(room) });
  sendPrivates(room);
}

function lobbyUpdate(room) { broadcast(room, publicLobby(room)); }

/* ---------------------------- connections --------------------------- */
wss.on('connection', (ws) => {
  let room = null;
  const seatOf = () => (room ? room.players.findIndex((p) => p.ws === ws) : -1);
  let bucket = 12;
  let rtcBucket = 60; // WebRTC setup sends bursts of small messages (more peers here: up to 7)
  let badJoins = 0;
  const refill = setInterval(() => { bucket = Math.min(12, bucket + 6); rtcBucket = Math.min(60, rtcBucket + 30); }, 1000);

  const attach = (r, i) => {
    room = r;
    r.players[i].ws = ws;
    send(ws, { type: 'joined', code: r.code, seat: i, token: r.players[i].token, build: BUILD });
    send(ws, { type: 'voice', voice: r.voice }); // who is already on voice
    if (r.round) {
      send(ws, { type: 'start', resume: true, players: publicPlayers(r), state: publicState(r) });
      sendPrivate(r, i);
    }
    lobbyUpdate(r);
    if (r.status === 'between') broadcast(r, { type: 'ready', ready: [...r.ready], waiting: waitingFor(r) }); // now we wait for them too
    // An online player is back: give them their full turn time again.
    if (r.status === 'playing' && r.round.turn === i) schedule(r, 0);
  };

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;
    // Only voice setup may use big messages, and it has its own budget.
    if (m.type === 'rtc' ? --rtcBucket < 0 : (--bucket < 0 || raw.length > 2048)) return;
    const seat = seatOf();
    const isHost = seat === 0;

    switch (m.type) {
      case 'create': {
        if (room) return;
        if (rooms.size >= MAX_ROOMS) return send(ws, { type: 'error', text: 'Server is full. Try later.' });
        const r = { code: newCode(), status: 'lobby', players: [], opts: { livePoints: false, botLevel: 'genius', turnSecs: 0 }, voice: {}, ready: new Set(), shuffle: new Set(), match: null, round: null, timer: null, stamp: 0, next: 0, deadline: null };
        r.players.push({ name: cleanName(m.name), token: newToken(), ws: null, bot: false });
        rooms.set(r.code, r);
        attach(r, 0);
        break;
      }
      case 'join': {
        if (room) return;
        const r = rooms.get(String(m.code || '').toUpperCase().slice(0, 5));
        if (!r) {
          if (++badJoins >= 5) ws.close();
          return send(ws, { type: 'error', text: 'Room not found.' });
        }
        if (typeof m.token === 'string') {
          const i = r.players.findIndex((p) => !p.bot && p.token === m.token);
          if (i >= 0) { if (r.players[i].ws && r.players[i].ws !== ws) r.players[i].ws.close(); return attach(r, i); }
        }
        if (r.status !== 'lobby') {
          // Lost the tab or the network? Take back your offline seat with the same name.
          const nm = cleanName(m.name).toLowerCase();
          const i = r.players.findIndex((p) => !p.bot && !p.ws && p.name.toLowerCase() === nm);
          if (i >= 0) { r.players[i].token = newToken(); return attach(r, i); }
          return send(ws, { type: 'error', text: 'Game already started. To come back, join with the same name you played with.' });
        }
        if (r.players.length >= G.MAX_PLAYERS) return send(ws, { type: 'error', text: 'Room is full.' });
        r.players.push({ name: cleanName(m.name), token: newToken(), ws: null, bot: false });
        attach(r, r.players.length - 1);
        break;
      }
      case 'addBot': {
        if (!room || !isHost || room.status !== 'lobby' || room.players.length >= G.MAX_PLAYERS) return;
        const used = new Set(room.players.map((p) => p.name));
        const name = BOT_NAMES.map((b) => `${b} (bot)`).find((b) => !used.has(b)) || 'Bot';
        room.players.push({ name, token: '', ws: null, bot: true });
        lobbyUpdate(room);
        break;
      }
      case 'removeBot': {
        if (!room || !isHost || room.status !== 'lobby') return;
        const i = room.players.map((p) => p.bot).lastIndexOf(true);
        if (i > 0) room.players.splice(i, 1);
        lobbyUpdate(room);
        break;
      }
      case 'options': {
        if (!room || !isHost || room.status !== 'lobby') return;
        if (typeof m.livePoints === 'boolean') room.opts.livePoints = m.livePoints;
        if (TURN_CHOICES.includes(m.turnSecs)) room.opts.turnSecs = m.turnSecs;
        if (m.botLevel === 'smart' || m.botLevel === 'genius') room.opts.botLevel = m.botLevel;
        lobbyUpdate(room);
        break;
      }
      case 'start': {
        if (!room || !isHost || room.status !== 'lobby' || room.players.length < G.MIN_PLAYERS) return;
        room.match = G.createMatch(room.players.length);
        startRound(room, crypto.randomInt(room.players.length));
        break;
      }
      case 'shuffle': {
        // Vote (or take back the vote) to shuffle and deal again. Only before the first card.
        const r = room && room.round;
        if (!r || seat < 0 || room.status !== 'playing' || r.log.length || r.phase !== 'throw') return;
        if (m.on === false) room.shuffle.delete(seat); else room.shuffle.add(seat);
        maybeReshuffle(room);
        break;
      }
      case 'ready': {
        // Mark yourself ready (or not) for the next round.
        if (!room || seat < 0 || room.status !== 'between') return;
        if (m.on === false) room.ready.delete(seat); else room.ready.add(seat);
        maybeNextRound(room);
        break;
      }
      case 'throw': {
        if (!room || room.status !== 'playing' || seat < 0) return;
        try { pushUpdate(room, G.doThrow(room.round, seat, m.card | 0)); } catch (e) { send(ws, { type: 'error', text: e.message }); }
        break;
      }
      case 'take': {
        if (!room || room.status !== 'playing' || seat < 0 || !Array.isArray(m.cards) || m.cards.length > 13) return;
        const cards = m.cards.map((c) => c | 0);
        try { pushUpdate(room, G.doTake(room.round, seat, cards)); } catch (e) { send(ws, { type: 'error', text: e.message }); }
        break;
      }
      case 'voice': {
        // Join, leave or mute voice. Everyone in the room learns who is on voice.
        if (!room || seat < 0) return;
        if (m.on) room.voice[seat] = { muted: !!m.muted }; else delete room.voice[seat];
        broadcast(room, { type: 'voice', voice: room.voice });
        break;
      }
      case 'rtc': {
        // Pass one WebRTC setup message to another seat that is on voice in the same room.
        // Only known fields of the right type and size go through; audio never touches the server.
        if (!room || seat < 0 || !room.voice[seat]) return;
        const to = m.to;
        if (!Number.isInteger(to) || to === seat || !room.voice[to] || !room.players[to] || !room.players[to].ws) return;
        const d = m.data;
        if (!d || typeof d !== 'object') return;
        const data = {};
        if (d.sdp && typeof d.sdp === 'object' && (d.sdp.type === 'offer' || d.sdp.type === 'answer') && typeof d.sdp.sdp === 'string' && d.sdp.sdp.length < 10000) data.sdp = { type: d.sdp.type, sdp: d.sdp.sdp };
        if (d.ice && typeof d.ice === 'object' && typeof d.ice.candidate === 'string' && d.ice.candidate.length < 1000) data.ice = { candidate: d.ice.candidate, sdpMid: typeof d.ice.sdpMid === 'string' ? d.ice.sdpMid.slice(0, 20) : null, sdpMLineIndex: Number.isInteger(d.ice.sdpMLineIndex) ? d.ice.sdpMLineIndex : null };
        if (!data.sdp && !data.ice) return;
        send(room.players[to].ws, { type: 'rtc', from: seat, data });
        break;
      }
      case 'chat': {
        if (!room || seat < 0) return;
        const text = String(m.text || '').slice(0, 120);
        if (text) broadcast(room, { type: 'chat', seat, text });
        break;
      }
      default:
    }
  });

  ws.on('close', () => {
    clearInterval(refill);
    if (!room) return;
    const seat = seatOf();
    if (seat < 0) return;
    room.players[seat].ws = null;
    if (room.voice[seat]) { delete room.voice[seat]; broadcast(room, { type: 'voice', voice: room.voice }); }
    if (room.status === 'lobby') {
      // Lobby: free the seat. The host leaving closes the room.
      if (seat === 0) {
        rooms.delete(room.code);
        broadcast(room, { type: 'error', text: 'Host left. Room closed.' });
        room.players.forEach((p) => p.ws && p.ws.close());
        return;
      }
      room.players.splice(seat, 1);
      // Seats after the one that left move down by one; voice follows them.
      const v = {};
      Object.keys(room.voice).map(Number).forEach((s) => { v[s > seat ? s - 1 : s] = room.voice[s]; });
      room.voice = v;
      broadcast(room, { type: 'voice', voice: room.voice });
      room.players.forEach((p, i) => { if (p.ws) send(p.ws, { type: 'joined', code: room.code, seat: i, token: p.token }); });
      lobbyUpdate(room);
    } else {
      lobbyUpdate(room);
      if (room.status === 'playing' && room.round.turn === seat) schedule(room, 800); // a bot plays for them
      if (room.status === 'between') { room.ready.delete(seat); maybeNextRound(room); } // don't wait for someone who left
      if (room.status === 'playing' && room.shuffle.size) { room.shuffle.delete(seat); maybeReshuffle(room); }
    }
    if (room.players.every((p) => p.bot || !p.ws)) {
      const r = room;
      setTimeout(() => {
        if (r.players.every((p) => p.bot || !p.ws)) { clearTimeout(r.timer); rooms.delete(r.code); }
      }, 10 * 60 * 1000).unref();
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Intelligent running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});
