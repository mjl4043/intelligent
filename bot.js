'use strict';
// Bot play. A bot sees only what a player sees: the table and its own hand.
const G = require('./game');

const { rank, points, sumPoints, hasCombo } = G;

// Every subset of `table` whose ranks sum to v (capped, so a huge table stays fast).
function allCombos(table, v, cap = 400) {
  const cards = table.slice().sort((a, b) => rank(a) - rank(b));
  const out = [];
  const pick = [];
  (function dfs(i, s) {
    if (out.length >= cap) return;
    if (s === v) { out.push(pick.slice()); return; }
    for (let j = i; j < cards.length; j++) {
      const r = rank(cards[j]);
      if (s + r > v) break;
      pick.push(cards[j]);
      dfs(j + 1, s + r);
      pick.pop();
    }
  })(0, 0);
  return out;
}

// The order of picks that takes the fewest points. You must keep picking until no
// combination is left, so the choice is which cards you leave behind.
function bestTakes(table, v) {
  const memo = new Map();
  let work = 0;
  function go(t) {
    const key = t.slice().sort((a, b) => a - b).join(',');
    if (memo.has(key)) return memo.get(key);
    const combos = allCombos(t, v);
    let best = { cost: 0, seq: [] };
    if (combos.length) {
      best = null;
      for (const c of combos) {
        if (++work > 6000 && best) break;
        const rest = t.filter((x) => !c.includes(x));
        const sub = go(rest);
        const cost = sumPoints(c) + sub.cost;
        if (!best || cost < best.cost) best = { cost, seq: [c, ...sub.seq] };
      }
    }
    memo.set(key, best);
    return best;
  }
  return go(table.slice());
}

// Off by default: test/deny-bench.js shows blocking dump spots makes a bot lose MORE.
const DENY = +(process.env.DENY || 0);

// Point cards this seat has not seen: they must be in other hands.
function unseenPointCards(r, seat) {
  const seen = new Set([...r.hands[seat], ...r.table, ...r.piles.flat()]);
  if (r.pending) { seen.add(r.pending.card); r.pending.taken.forEach((c) => seen.add(c)); }
  const out = [];
  for (let c = 0; c < 52; c++) if (points(c) && !seen.has(c)) out.push(c);
  return out;
}

// Points of rival cards that `table` would force to pick (they can't be dumped on it).
function denyValue(table, foes) {
  let s = 0;
  for (const x of foes) if (hasCombo(table, rank(x))) s += points(x);
  return s;
}

// Pick the card to throw. Lower score is better.
function chooseThrow(r, seat, rnd = Math.random, deny = DENY) {
  const hand = r.hands[seat];
  const left = r.hands.reduce((s, h) => s + h.length, 0) - 1; // throws after this one
  const foes = deny ? unseenPointCards(r, seat) : [];
  let best = null;
  for (const c of hand) {
    const v = rank(c);
    let take = 0;
    let after;
    let mineLast = r.lastTaker === seat;
    if (hasCombo(r.table, v)) {
      const bt = bestTakes(r.table, v);
      const taken = bt.seq.flat();
      take = points(c) + bt.cost;
      after = r.table.filter((x) => !taken.includes(x));
      mineLast = true;
    } else {
      after = r.table.concat(c);
    }
    // If I am the last to pick, the cards still on the table come to me at the end.
    const sweep = mineLast ? sumPoints(after) * Math.pow(0.55, left) : 0;
    // My other cards may be forced to pick points from the table I leave.
    let exposure = 0;
    for (const h of hand) {
      if (h === c || !hasCombo(after, rank(h))) continue;
      exposure = Math.max(exposure, points(h) + bestTakes(after, rank(h)).cost);
    }
    // Getting rid of a point card without picking anything is good.
    const dump = take === 0 && !hasCombo(r.table, v) ? points(c) : 0;
    // Make life hard for others: point cards still out there (not seen by me) that the
    // table I leave would force to pick, so they can't be dumped safely.
    const denied = deny ? denyValue(after, foes) : 0;
    const score = take + sweep + 0.35 * exposure - 0.45 * dump - deny * denied + rnd() * 0.05;
    if (!best || score < best.score) best = { score, card: c };
  }
  return best.card;
}

// Every different set of cards you could end up taking, and a first pick for each.
function allPlans(table, v, cap = 14) {
  const out = new Map();
  const seen = new Set();
  const add = (seq) => {
    const taken = seq.flat();
    const key = taken.slice().sort((a, b) => a - b).join(',');
    if (!out.has(key)) out.set(key, { taken, first: seq[0], cost: sumPoints(taken) });
  };
  const cheap = bestTakes(table, v);
  if (cheap.seq.length) add(cheap.seq);
  (function go(t, seq) {
    if (out.size >= cap) return;
    const key = t.slice().sort((a, b) => a - b).join(',');
    if (seen.has(key)) return;
    seen.add(key);
    const combos = allCombos(t, v, 30);
    if (!combos.length) { if (seq.length) add(seq); return; }
    for (const c of combos) go(t.filter((x) => !c.includes(x)), seq.concat([c]));
  })(table, []);
  return [...out.values()];
}

// While picking: fewest points, but also weigh the table left behind for the others.
function chooseTake(r, deny = DENY) {
  const p = r.pending;
  const plans = allPlans(r.table, p.v);
  if (plans.length === 1) return plans[0].first;
  const foes = deny ? unseenPointCards(r, r.turn) : [];
  let best = null;
  for (const pl of plans) {
    const after = r.table.filter((x) => !pl.taken.includes(x));
    const score = pl.cost - deny * denyValue(after, foes);
    if (!best || score < best.score) best = { score, first: pl.first };
  }
  return best.first;
}

module.exports = { allCombos, bestTakes, allPlans, chooseThrow, chooseTake, denyValue, unseenPointCards, DENY };
