'use strict';
// Real server, real sockets: a host and a guest play 3 rounds with 2 bots.
// Checks: hands stay private, picking is enforced, loser throws last next round, rejoin works.
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const WebSocket = require('ws');
const G = require('../game');
const B = require('../bot');

const port = 3217;
const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), SPEED: '0.02', GENIUS_MS: '30', SHUFFLE_MS: '40000' }, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const origin = `http://127.0.0.1:${port}`;

function client(name) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin });
  const c = { ws, name, msgs: [], hand: [], state: null, seat: -1, send: (o) => ws.send(JSON.stringify(o)) };
  c.last = (t) => [...c.msgs].reverse().find((m) => m.type === t);
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    c.msgs.push(m);
    if (m.type === 'joined') c.seat = m.seat;
    if (m.type === 'hand') c.hand = m.cards;
    if (m.type === 'start' || m.type === 'update') c.state = m.state;
  });
  return new Promise((r) => ws.on('open', () => r(c)));
}

// A human client plays like a bot, from what it can see.
function act(c) {
  const s = c.state;
  if (!s || s.status !== 'playing' || s.turn !== c.seat) return;
  const view = { table: s.table, hands: s.handCount.map((n, i) => (i === c.seat ? c.hand : new Array(n).fill(-1))), lastTaker: s.lastTaker, pending: s.pending };
  if (s.phase === 'throw' && c.hand.length) c.send({ type: 'throw', card: B.chooseThrow(view, c.seat) });
  if (s.phase === 'take') c.send({ type: 'take', cards: B.chooseTake(view) });
}

(async () => {
  try {
    await sleep(700);
    const host = await client('Host');
    host.send({ type: 'create', name: 'Host' });
    await sleep(150);
    const code = host.last('joined').code;
    const guest = await client('Riya');
    guest.send({ type: 'join', code, name: 'Riya' });
    await sleep(150);
    host.send({ type: 'start' });
    await sleep(100);
    assert(!host.last('start'), 'needs 3 players');
    host.send({ type: 'addBot' }); host.send({ type: 'addBot' });
    await sleep(150);
    assert.strictEqual(guest.last('lobby').players.length, 4);
    host.send({ type: 'options', livePoints: true });
    await sleep(100);
    assert.strictEqual(guest.last('lobby').opts.livePoints, true, 'guests see the setup live');
    assert.strictEqual(guest.last('lobby').opts.botLevel, 'genius', 'bots are Genius by default');
    assert(!JSON.stringify(guest.msgs).includes('"log"'), 'the throw log is not sent to browsers');
    host.send({ type: 'start' });
    await sleep(200);
    const st = host.last('start').state;
    assert.strictEqual(st.table.length, 4);
    assert.deepStrictEqual(st.handCount, [12, 12, 12, 12]);
    assert.strictEqual(host.hand.length, 12);
    assert(host.hand.every((x) => !guest.hand.includes(x)), 'hands differ');
    assert(!JSON.stringify(guest.msgs).includes('"hands"'), 'no one gets all hands');

    // Shuffle again: one vote is not enough; when everyone agrees, all cards are dealt again
    // with the same first hand.
    assert.strictEqual(st.fresh, true, 'shuffle is open before the first card');
    const handBefore = host.hand.slice();
    const starts = host.msgs.filter((x) => x.type === 'start').length;
    host.send({ type: 'shuffle' });
    await sleep(80);
    assert.strictEqual(host.msgs.filter((x) => x.type === 'start').length, starts, 'one vote does not shuffle');
    assert.deepStrictEqual(host.state.shuffle, [0], 'everyone sees the vote');
    guest.send({ type: 'shuffle' });
    await sleep(120);
    const re = host.last('start');
    assert(re.reshuffled, 'all agreed: dealt again');
    assert.strictEqual(re.state.starter, st.starter, 'same first hand');
    assert.strictEqual(re.state.table.length, 4);
    assert.notDeepStrictEqual(host.hand, handBefore, 'new hand');
    assert.deepStrictEqual(re.state.shuffle, [], 'votes reset');

    // A wrong pick is refused.
    let triedBad = false;
    let rounds = 0;
    let prevStarter = null;
    const t0 = Date.now();
    while (rounds < 3 && Date.now() - t0 < 60000) {
      for (const c of [host, guest]) {
        const s = c.state;
        if (!triedBad && s && s.status === 'playing' && s.turn === c.seat && s.phase === 'take') {
          const bad = s.table.filter((x) => !G.findCombo([x], s.pending.v));
          if (bad.length && bad.reduce((a, x) => a + G.rank(x), 0) !== s.pending.v) {
            c.send({ type: 'take', cards: [bad[0]] });
            await sleep(80);
            if (G.rank(bad[0]) !== s.pending.v) assert(/add up/.test(c.last('error').text), 'bad pick refused');
            triedBad = true;
          }
        }
        act(c);
      }
      await sleep(25);
      const s = host.state;
      if (s.status === 'between') {
        rounds++;
        assert.strictEqual(s.rounds, rounds);
        assert.strictEqual(s.pilePoints.reduce((a, b) => a + b, 0), 100, 'points total 100');
        const res = s.result;
        assert(res.losers.every((i) => res.pts[i] === Math.max(...res.pts)));
        assert.strictEqual(s.losses.reduce((a, b) => a + b, 0) >= rounds, true);
        prevStarter = s;
        if (rounds === 1) {
          // Rejoin mid-match with the saved key.
          const token = guest.last('joined').token;
          guest.ws.terminate();
          await sleep(150);
          const g2 = await client('Riya');
          g2.send({ type: 'join', code, token, name: 'Riya' });
          await sleep(200);
          assert.strictEqual(g2.seat, 1, 'guest gets the seat back');
          assert(g2.last('start').resume);
          Object.assign(guest, g2);
        }
        if (rounds < 3) {
          // Everyone here must be ready. The host alone is not enough.
          host.send({ type: 'ready' });
          await sleep(200);
          assert.strictEqual(host.state.status, 'between', 'one ready player does not start the round');
          assert.deepStrictEqual(host.last('ready').waiting, [1], 'waiting for the guest');
          guest.send({ type: 'ready', on: false }); // not ready yet: no change
          guest.send({ type: 'ready' });
          await sleep(200);
          assert.strictEqual(host.state.status, 'playing', 'all ready: the round starts');
          // The loser throws last: the next round starts with the player after them.
          const n = 4;
          const order = (i) => (i - prevStarter.starter + n) % n;
          const loser = res.losers.reduce((a, b) => (order(b) > order(a) ? b : a));
          assert.strictEqual(host.state.starter, (loser + 1) % n, 'starter is after the loser');
        }
      }
    }
    assert.strictEqual(rounds, 3, 'played 3 rounds');
    assert(triedBad, 'tested a bad pick');
    console.log('e2e ok:', host.state.losses.join(' '));
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    srv.kill();
    setTimeout(() => process.exit(), 100);
  }
})();
