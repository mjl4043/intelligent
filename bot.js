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

// Pick the card to throw. Lower score is better.
function chooseThrow(r, seat, rnd = Math.random) {
  const hand = r.hands[seat];
  const left = r.hands.reduce((s, h) => s + h.length, 0) - 1; // throws after this one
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
    const score = take + sweep + 0.35 * exposure - 0.45 * dump + rnd() * 0.05;
    if (!best || score < best.score) best = { score, card: c };
  }
  return best.card;
}

// While picking: the next combination from the cheapest plan.
function chooseTake(r) {
  const p = r.pending;
  return bestTakes(r.table, p.v).seq[0];
}

module.exports = { allCombos, bestTakes, chooseThrow, chooseTake };
