'use strict';
// Three real browsers with fake mics join voice, connect phone to phone, and hear each other.
// The call survives the game start. Then one leaves, and the others' calls to them close.
// OUT=dir for screenshots.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const assert = require('assert');

const out = process.env.OUT || path.join(__dirname, '..', 'shots');
fs.mkdirSync(out, { recursive: true });
const port = 3222;
const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), GENIUS_MS: '40' }, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const url = `http://127.0.0.1:${port}/`;

(async () => {
  const puppeteer = (await import('puppeteer-core')).default;
  await sleep(700);
  const browser = await puppeteer.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', protocolTimeout: 240000,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--no-sandbox'],
  });
  const errors = [];
  const open = async (name) => {
    const ctx = await browser.createBrowserContext();
    const p = await ctx.newPage();
    await p.setViewport({ width: 1200, height: 800 });
    p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    await p.goto(url, { waitUntil: 'load' });
    await p.type('#name', name);
    return p;
  };
  const stats = (p) => p.evaluate(async () => {
    const res = [];
    for (const pc of window.__pcs || []) {
      const s = await pc.getStats();
      let bytes = 0;
      s.forEach((r) => { if (r.type === 'inbound-rtp' && r.kind === 'audio') bytes += r.bytesReceived; });
      res.push({ state: pc.connectionState, bytes });
    }
    return res;
  });
  const live = (s) => s.filter((x) => x.state === 'connected' && x.bytes > 0).length;

  try {
    const a = await open('Riya');
    await a.click('#btnCreate');
    await a.waitForSelector('#room:not(.hidden)');
    const code = await a.$eval('#roomCode', (e) => e.textContent);
    const join = async (name) => {
      const p = await open(name);
      await p.$eval('#code', (e, c) => { e.value = c; }, code);
      await p.click('#btnJoin');
      await p.waitForSelector('#room:not(.hidden)');
      return p;
    };
    const b = await join('Kabir');
    const c = await join('Meera');
    for (const p of [a, b, c]) { await p.click('#btnVoiceLobby'); await sleep(400); }
    await sleep(4500);
    const [sa, sb, sc] = [await stats(a), await stats(b), await stats(c)];
    console.log({ sa, sb, sc });
    assert.strictEqual(live(sa), 2, 'Riya hears both');
    assert.strictEqual(live(sb), 2, 'Kabir hears both');
    assert.strictEqual(live(sc), 2, 'Meera hears both');
    const names = await a.$$eval('#players li', (l) => l.map((x) => x.textContent));
    assert(names.every((t) => t.includes('🎧')), `all shown on voice: ${names}`);
    await a.screenshot({ path: path.join(out, 'voice-lobby.png') });

    // Mute shows to others.
    await b.click('#btnVoiceLobby'); // leave from the lobby button...
    await sleep(300);
    await b.click('#btnVoiceLobby'); // ...and join again
    await sleep(3500);
    assert.strictEqual(live(await stats(a)) >= 2, true, 'rejoin reconnects');

    // Start the game: voice keeps going; seat tiles show who is on voice.
    await a.click('#btnStart');
    await a.waitForSelector('#game:not(.hidden)');
    await sleep(2500);
    await b.click('#btnMute');
    await sleep(600);
    const badges = await a.$$eval('#seats .seat .vbadge', (l) => l.map((x) => x.textContent));
    assert.strictEqual(badges.length, 3, 'three voice badges on the table');
    assert(badges.includes('🔇'), 'Kabir shows as muted');
    await a.screenshot({ path: path.join(out, 'voice-game.png') });
    const before = (await stats(a)).filter((x) => x.state === 'connected').length;
    assert(before >= 2, 'calls survive the game start');

    // Kabir leaves voice: Riya's call to Kabir closes, Riya-Meera stays.
    await b.click('#btnVoice');
    await sleep(1500);
    const after = (await stats(a)).filter((x) => x.state === 'connected').length;
    assert.strictEqual(after, before - 1, 'one call closes when one player leaves');
    assert(!errors.length, errors.join('\n'));
    console.log('voice ok');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    await browser.close();
    srv.kill();
  }
})();
