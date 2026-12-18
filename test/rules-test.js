'use strict';
const assert = require('assert');
const G = require('../game');
const B = require('../bot');

const id = (r, s) => s * 13 + r - 1; // rank, suit -> card id
const S = 0, H = 1, D = 2, C = 3;

// Points add up to 100.
assert.strictEqual(G.sumPoints([...Array(52).keys()]), 100);
assert.strictEqual(G.points(id(13, S)), 13);
assert.strictEqual(G.points(id(1, H)), 1);
assert.strictEqual(G.points(id(10, D)), 6);
assert.strictEqual(G.points(id(10, H)), 0);

// Open cards: 52 mod n, plus n when under 3.
const want = { 3: 4, 4: 4, 5: 7, 6: 4, 7: 3, 8: 4 };
for (const n of Object.keys(want)) {
  assert.strictEqual(G.openCount(+n), want[n], `open cards for ${n}`);
  const r = G.createRound(+n, 0, Math.random);
  const per = (52 - want[n]) / n;
  assert.strictEqual(r.table.length, want[n]);
  r.hands.forEach((h) => assert.strictEqual(h.length, per));
  assert.strictEqual(new Set([...r.table, ...r.hands.flat()]).size, 52);
}

// A hand-made round: 3 players.
function fixed(table, hands) {
  const r = G.createRound(3, 0, Math.random);
  r.table = table.slice();
  r.hands = hands.map((h) => h.slice());
  r.piles = [[], [], []];
  return r;
}

// No combination: the card stays on the table and the turn moves on.
let r = fixed([id(9, H), id(12, C)], [[id(5, H)], [id(2, C)], [id(3, C)]]);
G.doThrow(r, 0, id(5, H));
assert.deepStrictEqual(r.table, [id(9, H), id(12, C), id(5, H)]);
assert.strictEqual(r.turn, 1);
assert.throws(() => G.doThrow(r, 0, id(2, C)), /Not your turn/);

// Must keep picking until no combination is left.
r = fixed([id(3, H), id(4, C), id(7, D), id(2, S), id(9, H)], [[id(7, S), id(1, C)], [id(2, H), id(5, C)], [id(3, C), id(6, D)]]);
let ev = G.doThrow(r, 0, id(7, S));
assert.strictEqual(r.phase, 'take');
assert.throws(() => G.doTake(r, 0, [id(3, H), id(2, S)]), /add up to 7/);
ev = G.doTake(r, 0, [id(7, D)]);
assert.strictEqual(r.phase, 'take', 'still 3 + 4 left');
ev = G.doTake(r, 0, [id(3, H), id(4, C)]);
assert.strictEqual(r.phase, 'throw');
assert.deepStrictEqual(r.table, [id(2, S), id(9, H)]);
assert.deepStrictEqual(r.piles[0].sort(), [id(7, S), id(7, D), id(3, H), id(4, C)].sort());
assert.strictEqual(r.lastTaker, 0);
assert.strictEqual(r.turn, 1);

// End: the last picker takes what is left. Most points loses.
r = fixed([id(13, S)], [[id(2, H)], [id(5, D)], [id(4, C)]]);
r.piles = [[], [id(1, S)], []];
r.lastTaker = 1;
G.doThrow(r, 0, id(2, H));
G.doThrow(r, 1, id(5, D));
ev = G.doThrow(r, 2, id(4, C));
assert.strictEqual(r.phase, 'over');
assert(ev.some((e) => e.k === 'sweep' && e.p === 1));
assert.deepStrictEqual(r.result.losers, [1]);
assert.strictEqual(r.result.pts[1], 14);

// The next round starts after the loser, so the loser throws last.
const m = G.createMatch(3);
assert.strictEqual(G.applyResult(m, r), 2);
assert.deepStrictEqual(m.losses, [0, 1, 0]);

// Ties: everyone tied loses.
r = fixed([], [[], [], []]);
r.result = { pts: [50, 0, 50], losers: [0, 2] };
r.starter = 1;
assert.strictEqual(G.applyResult(m, r), 1, 'seat 0 played latest of the tied pair, so seat 1 starts');
assert.deepStrictEqual(m.losses, [1, 1, 1]);

// The bot picks to avoid points: 7 on [K-free] table 1,6,3,4,2 can take 4 or 5 cards.
const t = [id(1, S), id(6, H), id(3, H), id(4, H), id(2, S)];
const bt = B.bestTakes(t, 7);
assert(bt.seq.flat().every((c) => t.includes(c)));
const remaining = t.filter((c) => !bt.seq.flat().includes(c));
assert(!G.hasCombo(remaining, 7), 'bot keeps picking until no combo left');
assert.strictEqual(bt.cost, 1, 'bot leaves the 2 of spades and takes only the ace of spades');

// Many full bot games: every card ends in a pile, points always total 100.
for (let n = 3; n <= 8; n++) {
  const match = G.createMatch(n);
  let starter = 0;
  for (let k = 0; k < 40; k++) {
    const rr = G.createRound(n, starter, Math.random);
    let guard = 0;
    while (rr.phase !== 'over') {
      if (rr.phase === 'throw') G.doThrow(rr, rr.turn, B.chooseThrow(rr, rr.turn));
      else G.doTake(rr, rr.turn, B.chooseTake(rr));
      assert(++guard < 500);
    }
    const all = rr.piles.flat().concat(rr.table);
    assert.strictEqual(all.length, 52);
    assert.strictEqual(G.sumPoints(rr.piles.flat()) + G.sumPoints(rr.table), 100);
    starter = G.applyResult(match, rr);
  }
  assert.strictEqual(match.rounds, 40);
}

// Smart bots should beat random players over many rounds.
let smart = 0, dumb = 0;
for (let k = 0; k < 300; k++) {
  const rr = G.createRound(4, k % 4, Math.random);
  while (rr.phase !== 'over') {
    const p = rr.turn;
    if (rr.phase === 'throw') {
      const c = p % 2 === 0 ? B.chooseThrow(rr, p) : rr.hands[p][Math.floor(Math.random() * rr.hands[p].length)];
      G.doThrow(rr, p, c);
    } else {
      const cs = p % 2 === 0 ? B.chooseTake(rr) : G.findCombo(rr.table, rr.pending.v);
      G.doTake(rr, p, cs);
    }
  }
  rr.result.losers.forEach((i) => { if (i % 2 === 0) smart++; else dumb++; });
}
console.log(`losses over 300 rounds: smart bots ${smart}, random players ${dumb}`);
assert(smart < dumb, 'smart bots lose less');

console.log('rules ok');
