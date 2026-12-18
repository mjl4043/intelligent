'use strict';
// Browser check: the host plays a full round against bots by clicking, on desktop and phone.
// Writes screenshots to $OUT (default ./shots).
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const G = require('../game');

const port = 3218;
const OUT = process.env.OUT || path.join(__dirname, '..', 'shots');
fs.mkdirSync(OUT, { recursive: true });
const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), SPEED: process.env.SPEED || '0.4' }, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function play(page, label, bots, shots) {
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.$eval('#name', (e) => { e.value = ''; }); await page.type('#name', 'Mredul');
  await page.click('#btnCreate');
  await page.waitForSelector('#room:not(.hidden)');
  for (let i = 0; i < bots; i++) { await page.click('#btnAddBot'); await sleep(80); }
  await page.screenshot({ path: path.join(OUT, `${label}-lobby.png`) });
  await page.click('#btnStart');
  await page.waitForSelector('#game:not(.hidden)');
  // Arrange: drag the first card to the end, then check the order stuck.
  await page.waitForSelector('#hand .card');
  await sleep(500);
  const ids = () => page.$$eval('#hand .card', (els) => els.map((e) => +e.dataset.c));
  const before = await ids();
  const box = async (sel) => (await page.$(sel)).boundingBox();
  const a = await box('#hand .card:first-child');
  const z = await box('#hand .card:last-child');
  const gx = a.x + 8; // the visible left edge: on a phone the next card covers the rest
  await page.mouse.move(gx, a.y + a.height / 2);
  await page.mouse.down();
  for (let s = 1; s <= 12; s++) await page.mouse.move(gx + ((z.x + z.width - a.x) * s) / 12, a.y + a.height / 2 + 4);
  await page.mouse.up();
  await sleep(300);
  const after = await ids();
  if (after[after.length - 1] !== before[0]) throw new Error(`drag did not move the card: ${before} -> ${after}`);
  if (label === 'desktop') await page.screenshot({ path: path.join(OUT, `${label}-arranged.png`) });
  let took = false;
  let threw = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    await sleep(120);
    const s = await page.evaluate(() => ({
      me: document.querySelector('#prompt').classList.contains('me'),
      text: document.querySelector('#promptText').textContent,
      hand: [...document.querySelectorAll('#hand .card')].map((e) => +e.dataset.c),
      table: [...document.querySelectorAll('#table .card')].map((e) => +e.dataset.c),
      over: !document.querySelector('#over').classList.contains('hidden'),
    }));
    if (s.over) break;
    // No two table cards may overlap, and none may sit under the thrown card.
    const probe = () => page.evaluate(() => {
      const box = (el) => {
        const cs = getComputedStyle(el);
        const m = new DOMMatrix(cs.transform);
        const p = el.offsetParent.getBoundingClientRect();
        const w = el.offsetWidth, h = el.offsetHeight, l = el.offsetLeft, t = el.offsetTop;
        return [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => {
          const q = m.transformPoint(new DOMPoint(x - w / 2, y - h / 2));
          return [p.left + l + w / 2 + q.x, p.top + t + h / 2 + q.y];
        });
      };
      const hits = (A, B) => {
        for (const P of [A, B]) for (let i = 0; i < 2; i++) {
          const nx = P[i + 1][1] - P[i][1], ny = P[i][0] - P[i + 1][0];
          const pa = A.map(([x, y]) => x * nx + y * ny), pb = B.map(([x, y]) => x * nx + y * ny);
          if (Math.max(...pa) < Math.min(...pb) + 0.5 || Math.max(...pb) < Math.min(...pa) + 0.5) return false;
        }
        return true;
      };
      const cards = [...document.querySelectorAll('#table .card:not(.pick)')].map(box);
      for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) if (hits(cards[i], cards[j])) return `${i}-${j} of ${cards.length}`;
      return null;
    });
    let bad = await probe();
    if (bad) { await sleep(900); bad = await probe(); }
    if (bad) {
      await page.screenshot({ path: path.join(OUT, `${label}-overlap.png`) });
      throw new Error(`table cards overlap: ${bad}`);
    }
    // A played card shows big in the middle, with who played it, for over a second.
    if (!shots.spot) {
      const tag = await page.$eval('.spotTag', (e) => e.textContent).catch(() => null);
      if (tag && !/^You /.test(tag)) {
        shots.spot = true;
        await page.screenshot({ path: path.join(OUT, `${label}-spot.png`) });
        await sleep(900);
        if (!(await page.$('.card.spot'))) throw new Error(`played card vanished too fast: ${tag}`);
      }
    }
    if (!s.me) continue;
    const m = s.text.match(/add up to (\d+)/);
    if (m && !/Taking it/.test(s.text)) {
      const combo = G.findCombo(s.table, +m[1]);
      if (!combo) continue;
      for (const c of combo) { await page.$eval(`#table .card[data-c="${c}"]`, (e) => e.click()); await sleep(60); }
      if (!took) { took = true; }
      await sleep(400);
    } else if (/Tap a card/.test(s.text) && s.hand.length) {
      const c = s.hand[Math.floor(s.hand.length / 2)];
      await page.$eval(`#hand .card[data-c="${c}"]`, (e) => e.click());
      await sleep(150);
      if (threw === 1 && shots.mid) await page.screenshot({ path: path.join(OUT, `${label}-lift.png`) });
      await page.$eval(`#hand .card[data-c="${c}"]`, (e) => e.click());
      threw++;
      await sleep(600);
      if (threw === 2) await page.screenshot({ path: path.join(OUT, `${label}-game.png`) });
    }
    // Catch someone picking.
    if (!shots.pick) {
      const pend = await page.$('#pending .prow');
      if (pend) { shots.pick = true; await page.screenshot({ path: path.join(OUT, `${label}-pick.png`) }); }
    }
  }
  await page.waitForSelector('#over:not(.hidden)', { timeout: 20000 });
  await sleep(400);
  await page.screenshot({ path: path.join(OUT, `${label}-over.png`) });
  if (label === 'desktop') {
    // Close the results by clicking outside: the Ready bar must stay, and work.
    await page.mouse.click(8, 400);
    await page.waitForSelector('#over.hidden');
    await page.waitForSelector('#readyBar:not(.hidden)');
    await page.screenshot({ path: path.join(OUT, `${label}-readybar.png`) });
    await page.click('#btnReadyBar');
  } else {
    await page.click('#btnNext');
  }
  await page.waitForSelector('#readyBar.hidden', { timeout: 10000 });
  await sleep(1200);
  if (label === 'phone') {
    await page.click('#btnBoard');
    await sleep(500);
    await page.screenshot({ path: path.join(OUT, `${label}-board.png`) });
  } else {
    await page.screenshot({ path: path.join(OUT, `${label}-round2.png`) });
  }
  return threw;
}

(async () => {
  let browser;
  try {
    await sleep(600);
    const puppeteer = (await import('puppeteer-core')).default;
    browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', protocolTimeout: 240000, args: ['--no-sandbox', '--no-first-run'] });
    const errors = [];
    const desk = await browser.newPage();
    desk.on('pageerror', (e) => errors.push(e.message));
    await desk.setViewport({ width: 1280, height: 800 });
    const a = await play(desk, 'desktop', 4, { mid: true });
    const phone = await browser.newPage();
    phone.on('pageerror', (e) => errors.push(e.message));
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const b = await play(phone, 'phone', 2, {});
    if (errors.length) throw new Error('page errors: ' + errors.join(' | '));
    console.log(`ui ok: desktop threw ${a}, phone threw ${b}. Shots in ${OUT}`);
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    srv.kill();
  }
})();
