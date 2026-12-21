'use strict';
// Turn timer is a setup option. Off: an idle human is never played for. On: after the
// limit, a bot plays for them. Bad values are refused, and guests see the setting.
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const WebSocket = require('ws');

const port = 3241;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const origin = `http://127.0.0.1:${port}`;
const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), SPEED: '0.02', GENIUS_MS: '20', SHUFFLE_MS: '50' }, stdio: 'ignore' });

async function until(fn, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(20); }
  return false;
}
function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin });
  const c = { ws, msgs: [], state: null, send: (o) => ws.send(JSON.stringify(o)) };
  c.last = (t) => [...c.msgs].reverse().find((m) => m.type === t);
  ws.on('message', (d) => { const m = JSON.parse(d); c.msgs.push(m); if (m.state) c.state = m.state; });
  return new Promise((r) => ws.on('open', () => r(c)));
}
async function room(opts) {
  const host = await client();
  host.send({ type: 'create', name: 'Host' });
  await sleep(120);
  const code = host.last('joined').code;
  const guest = await client();
  guest.send({ type: 'join', code, name: 'Riya' });
  await sleep(120);
  host.send({ type: 'addBot' });
  host.send({ type: 'options', ...opts });
  await until(() => (guest.last('lobby') || { players: [] }).players.length === 3);
  await sleep(150);
  return { host, guest };
}
// Wait until it is a human's turn, then see whether play moves on by itself.
async function idleTurn(c) {
  for (let i = 0; i < 200; i++) {
    const s = c.state;
    if (s && s.status === 'playing' && s.turn !== 2 && s.phase === 'throw') return s;
    await sleep(20);
  }
  throw new Error('never a human turn');
}

(async () => {
  try {
    await sleep(700);
    // Timer off (the default).
    let { host, guest } = await room({});
    assert.strictEqual(guest.last('lobby').opts.turnSecs, 0, 'off by default');
    host.send({ type: 'start' });
    let s = await idleTurn(host);
    assert.strictEqual(s.deadline, null, 'no deadline when off');
    const held = s.turn;
    await sleep(1500); // 75 s of game time at SPEED 0.02
    assert.strictEqual(host.state.turn, held, 'nobody plays for an idle player when off');
    host.ws.close(); guest.ws.close();

    // Timer on: 15 s.
    ({ host, guest } = await room({ turnSecs: 7 }));
    assert.strictEqual(guest.last('lobby').opts.turnSecs, 0, 'odd values refused');
    host.send({ type: 'options', turnSecs: 15 });
    await until(() => guest.last('lobby').opts.turnSecs === 15);
    assert.strictEqual(guest.last('lobby').opts.turnSecs, 15, 'guests see the timer setting');
    host.send({ type: 'start' });
    s = await idleTurn(host);
    assert(s.deadline > s.now, 'deadline set');
    assert.strictEqual(s.limit, 15000, 'limit sent to the browser');
    const t0 = s.turn, h0 = s.handCount[t0];
    await until(() => host.state.turn !== t0 || host.state.handCount[t0] < h0 || host.state.phase !== 'throw', 3000);
    assert(host.state.turn !== t0 || host.state.handCount[t0] < h0 || host.state.phase !== 'throw', 'a bot played after the limit');
    console.log('timer ok');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    srv.kill();
    setTimeout(() => process.exit(), 100);
  }
})();
