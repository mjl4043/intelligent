'use strict';
// Genius bot. Uses only what a sharp player could know (game.viewFor):
//  1. Card memory: every card on the table, in piles and in its hand is known.
//     The rest must be in the other hands, and the hand sizes are public.
//  2. Reading players: each past throw says something about the thrower's hand.
//     A guessed hand is believable if a sensible player holding it would have thrown
//     what they threw. Guesses are weighted by that.
//  3. Look-ahead: for each move, play the rest of the round out in many guessed worlds,
//     and count how often this seat ends with the most points.
// The 100 points never change, so making others pick points is as good as avoiding them.
const G = require('./game');
const B = require('./bot');

const { rank, points, sumPoints } = G;

/* ------------------------- fast policy for rollouts ------------------------- */
const cache = new Map();
function plan(table, v) {
  const key = `${v}:${table.slice().sort((a, b) => a - b).join(',')}`;
  let p = cache.get(key);
  if (!p) {
    const bt = B.bestTakes(table, v);
    p = { cost: bt.cost, taken: bt.seq.flat(), first: bt.seq[0] || null };
    if (cache.size > 60000) cache.clear();
    cache.set(key, p);
  }
  return p;
}

// Lower is better for the player throwing `card`. Same idea as the Smart bot, without the slow part.
// `foes`: point cards in rival hands (in a guessed world). A table that forces them to
// pick is good for the thrower: they can't dump those cards on it.
function fastScore(table, card, mineLast, left, foes) {
  const p = plan(table, rank(card));
  const fade = Math.pow(0.55, left);
  if (p.first) {
    const after = table.filter((x) => !p.taken.includes(x));
    return points(card) + p.cost + sumPoints(after) * fade - (foes && ROLL_DENY ? ROLL_DENY * B.denyValue(after, foes) : 0);
  }
  const after = table.concat(card);
  return (mineLast ? sumPoints(after) * fade : 0) - 0.45 * points(card) - (foes && ROLL_DENY ? ROLL_DENY * B.denyValue(after, foes) : 0);
}
const ROLL_DENY = +(process.env.ROLL_DENY ?? 0);
const foesOf = (hands, me) => {
  const out = [];
  hands.forEach((h, p) => { if (p !== me) for (const c of h) if (points(c)) out.push(c); });
  return out;
};

// Play a world to the end of the round. Returns final points per seat.
function simulate(w, rnd) {
  const { n, hands } = w;
  let { table, lastTaker, turn, left } = w;
  const pts = w.pts.slice();
  let guard = 0;
  while (left > 0 && guard++ < 200) {
    const h = hands[turn];
    if (h.length) {
      let best = -1, bs = Infinity;
      const foes = foesOf(hands, turn);
      for (let i = 0; i < h.length; i++) {
        const s = fastScore(table, h[i], lastTaker === turn, left - 1, foes) + rnd() * 0.6;
        if (s < bs) { bs = s; best = i; }
      }
      const card = h[best];
      h.splice(best, 1);
      left--;
      const p = plan(table, rank(card));
      if (p.first) {
        pts[turn] += points(card) + sumPoints(p.taken);
        table = table.filter((x) => !p.taken.includes(x));
        lastTaker = turn;
      } else {
        table = table.concat(card);
      }
    }
    turn = (turn + 1) % n;
  }
  if (lastTaker >= 0) pts[lastTaker] += sumPoints(table);
  return pts;
}

// 1 if this seat loses (ties lose too). Fewer own points breaks ties between moves.
function utility(pts, me) {
  const max = Math.max(...pts);
  return (pts[me] === max ? 1 : 0) + 0.004 * pts[me] - 0.002 * (max - pts[me]);
}

/* ------------------------------ reading hands ------------------------------ */
function unseen(view) {
  const known = new Set([...view.hand, ...view.table, ...view.piles.flat()]);
  if (view.pending) { known.add(view.pending.card); view.pending.taken.forEach((c) => known.add(c)); }
  const out = [];
  for (let c = 0; c < 52; c++) if (!known.has(c)) out.push(c);
  return out;
}

const READ_DEPTH = +(process.env.READ_DEPTH ?? 8); // recent throws per player to read
const READ_TEMP = +(process.env.READ_TEMP || 1); // lower = trust that players play sensibly

// How believable is it that seat p held `hand` now, given its recent throws?
function likelihood(view, p, hand) {
  const log = view.log;
  let idx = [];
  for (let i = log.length - 1; i >= 0 && idx.length < READ_DEPTH; i--) if (log[i].p === p) idx.push(i);
  let L = 1;
  for (const i of idx) {
    const e = log[i];
    const then = hand.slice();
    for (let j = i; j < log.length; j++) if (log[j].p === p) then.push(log[j].card);
    let z = 0, mine = 0;
    for (const c of then) {
      const s = Math.exp(-fastScore(e.table, c, e.lastTaker === p, e.left - 1) / READ_TEMP);
      z += s;
      if (c === e.card) mine = s;
    }
    L *= Math.max(1e-4, mine / z);
  }
  return L;
}

// Guess the other hands: deal the unseen cards many ways, keep the believable deals.
function worlds(view, k, rnd) {
  const pool = unseen(view);
  const others = [];
  for (let p = 0; p < view.n; p++) if (p !== view.me) others.push(p);
  const cand = [];
  for (let t = 0; t < k * 3; t++) {
    const deck = G.shuffle(pool.slice(), rnd);
    const hands = new Array(view.n);
    let at = 0, wgt = 1;
    for (const p of others) {
      hands[p] = deck.slice(at, at + view.handCount[p]);
      at += view.handCount[p];
      wgt *= likelihood(view, p, hands[p]);
    }
    cand.push({ hands, wgt });
  }
  // Resample by weight, so believable deals count more.
  const total = cand.reduce((s, c) => s + c.wgt, 0);
  const out = [];
  let u = rnd() * (total / k), acc = 0, j = 0;
  for (let i = 0; i < k; i++) {
    const target = u + i * (total / k);
    while (j < cand.length - 1 && acc + cand[j].wgt < target) { acc += cand[j].wgt; j++; }
    out.push(cand[j].hands);
  }
  return out;
}

const cloneHands = (hs) => hs.map((h) => (h ? h.slice() : []));
const totalLeft = (view) => view.handCount.reduce((s, x) => s + x, 0);

/* -------------------------------- decisions -------------------------------- */
// Run candidates over the same guessed worlds, until the time budget runs out.
function evaluate(cands, ws, run, budget) {
  const sum = new Array(cands.length).fill(0);
  const t0 = Date.now();
  let i = 0;
  for (; i < ws.length * 4; i++) {
    const w = ws[i % ws.length];
    for (let c = 0; c < cands.length; c++) sum[c] += run(cands[c], w);
    if (i >= 8 && Date.now() - t0 > budget) break;
  }
  let best = 0;
  for (let c = 1; c < cands.length; c++) if (sum[c] < sum[best]) best = c;
  return { best: cands[best], avg: sum.map((s) => s / (i + 1)), runs: i + 1 };
}

function chooseThrow(view, rnd = Math.random, budget = 250) {
  const cands = view.hand.slice();
  if (cands.length === 1) return cands[0];
  const ws = worlds(view, 40, rnd);
  const me = view.me;
  const run = (card, wh) => {
    const hands = cloneHands(wh);
    hands[me] = view.hand.filter((c) => c !== card);
    const pts = view.piles.map(sumPoints);
    let table = view.table, lastTaker = view.lastTaker;
    // My own picks after this throw: try the cheapest plan (refined for real when it happens).
    const p = plan(table, rank(card));
    if (p.first) {
      pts[me] += points(card) + sumPoints(p.taken);
      table = table.filter((x) => !p.taken.includes(x));
      lastTaker = me;
    } else table = table.concat(card);
    const w = { n: view.n, hands, table, pts, lastTaker, turn: (me + 1) % view.n, left: totalLeft(view) - 1 };
    return utility(simulate(w, rnd), me);
  };
  return evaluate(cands, ws, run, budget).best;
}

const allPlans = B.allPlans;

// While picking: sometimes taking a point card now is right, because leaving it would
// let others dump onto it, or leave a rich table for the end.
function chooseTake(view, rnd = Math.random, budget = 200) {
  const pend = view.pending;
  const plans = allPlans(view.table, pend.v);
  if (plans.length === 1) return plans[0].first;
  const ws = worlds(view, 40, rnd);
  const me = view.me;
  const run = (pl, wh) => {
    const hands = cloneHands(wh);
    hands[me] = view.hand.slice();
    const pts = view.piles.map(sumPoints);
    pts[me] += points(pend.card) + sumPoints(pend.taken) + sumPoints(pl.taken);
    const table = view.table.filter((x) => !pl.taken.includes(x));
    const w = { n: view.n, hands, table, pts, lastTaker: me, turn: (me + 1) % view.n, left: totalLeft(view) };
    return utility(simulate(w, rnd), me);
  };
  return evaluate(plans, ws, run, budget).best.first;
}

module.exports = { chooseThrow, chooseTake, worlds, likelihood, allPlans, unseen, simulate };
