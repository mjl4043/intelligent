'use strict';
// Genius bot: knows only what a player knows, and beats the Smart bot over many rounds.
const assert = require('assert');
const G = require('../game');
const B = require('../bot');
const X = require('../genius');

const ROUNDS = +(process.env.ROUNDS || 120);
const BUDGET = +(process.env.BUDGET || 25);
const N = +(process.env.PLAYERS || 4);

// Memory: the unseen cards are exactly the other hands.
{
  const r = G.createRound(4, 0, Math.random);
  for (let k = 0; k < 9; k++) {
    if (r.phase === 'throw') G.doThrow(r, r.turn, B.chooseThrow(r, r.turn));
    while (r.phase === 'take') G.doTake(r, r.turn, B.chooseTake(r));
  }
  const v = G.viewFor(r, 2);
  const others = r.hands.filter((h, i) => i !== 2).flat().sort((a, b) => a - b);
  assert.deepStrictEqual(X.unseen(v), others, 'card memory finds exactly the hidden cards');
  const ws = X.worlds(v, 20, Math.random);
  ws.forEach((w) => w.forEach((h, p) => { if (p !== 2) assert.strictEqual(h.length, r.hands[p].length); }));
  assert(!JSON.stringify(v).includes('"hands"'), 'the view holds no other hands');
}

// Reading players: a player who kept dumping big spades probably holds no low safe cards.
// Just check the weight prefers the real hand over a random one, on average.
{
  let better = 0, trials = 0;
  for (let t = 0; t < +(process.env.READS || 120); t++) {
    const r = G.createRound(4, 0, Math.random);
    for (let k = 0; k < 20 && r.phase !== 'over'; k++) {
      if (r.phase === 'throw') G.doThrow(r, r.turn, B.chooseThrow(r, r.turn));
      while (r.phase === 'take') G.doTake(r, r.turn, B.chooseTake(r));
    }
    if (r.phase === 'over') continue;
    const v = G.viewFor(r, 0);
    const pool = X.unseen(v);
    const real = X.likelihood(v, 1, r.hands[1]);
    const fake = X.likelihood(v, 1, G.shuffle(pool.slice(), Math.random).slice(0, r.hands[1].length));
    trials++;
    if (real > fake) better++;
  }
  console.log(`reading: real hand more believable than a random one in ${better}/${trials}`);
  if (trials >= 40) assert(better > trials * 0.5, 'reading beats a coin flip');
}

// Strength: one Genius seat (rotating) against Smart bots.
let lost = 0;
const t0 = Date.now();
for (let k = 0; k < ROUNDS; k++) {
  const g = k % N;
  const r = G.createRound(N, (k * 7) % N, Math.random);
  while (r.phase !== 'over') {
    const p = r.turn;
    if (r.phase === 'throw') G.doThrow(r, p, p === g ? X.chooseThrow(G.viewFor(r, p), Math.random, BUDGET) : B.chooseThrow(r, p, Math.random, 0));
    else G.doTake(r, p, p === g ? X.chooseTake(G.viewFor(r, p), Math.random, BUDGET) : B.chooseTake(r, 0));
  }
  if (r.result.losers.includes(g)) lost++;
}
const fair = ROUNDS / N;
console.log(`genius lost ${lost}/${ROUNDS} rounds (an equal bot would lose about ${Math.round(fair)}), ${Math.round((Date.now() - t0) / 1000)}s`);
if (ROUNDS) assert(lost < fair, 'genius loses less than its fair share');
console.log('genius ok');
