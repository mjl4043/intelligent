'use strict';
// Phone with the browser's forced dark mode on: the game must keep its own colours.
const { spawn } = require('child_process');
const path = require('path');
const port = 3231;
const OUT = process.env.OUT || __dirname;
const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), SPEED: '0.3', GENIUS_MS: '30', SHUFFLE_MS: '500' }, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const puppeteer = (await import('puppeteer-core')).default;
  await sleep(700);
  const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new',
    args: ['--no-sandbox', '--blink-settings=forceDarkModeEnabled=true', '--enable-features=WebContentsForceDark'] });
  const p = await b.newPage();
  await p.setViewport({ width: 360, height: 740, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await p.goto(`http://127.0.0.1:${port}/`);
  await p.type('#name', 'MJ'); await p.click('#btnCreate'); await p.waitForSelector('#room:not(.hidden)');
  await p.click('#btnAddBot'); await p.click('#btnAddBot'); await sleep(200);
  await p.click('#btnStart'); await sleep(4000);
  const info = await p.evaluate(() => {
    const r = (id) => { const x = document.getElementById(id).getBoundingClientRect(); return [Math.round(x.top), Math.round(x.bottom), Math.round(x.width)]; };
    const card = document.querySelector('#hand .card');
    return { stage: r('stage'), ring: r('ring'), cardBg: getComputedStyle(card).backgroundImage.slice(0, 60) };
  });
  console.log(JSON.stringify(info));
  await p.screenshot({ path: path.join(OUT, 'phone-dark.png') });
  await b.close(); srv.kill();
})().catch((e) => { console.error(e); srv.kill(); process.exit(1); });
