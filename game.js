'use strict';
// Intelligent: pure rules. No I/O, so the server, the bots and the tests share it.
//
// Card ids 0..51. suit = floor(id / 13): 0 spades, 1 hearts, 2 diamonds, 3 clubs.
// rank = id % 13 + 1: A = 1 ... J = 11, Q = 12, K = 13. The rank is the card's number.

const SUITS = ['♠', '♥', '♦', '♣'];
const NAMES = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 8;

const rank = (c) => (c % 13) + 1;
const suit = (c) => Math.floor(c / 13);
const label = (c) => NAMES[rank(c) - 1] + SUITS[suit(c)];

// Spades A..K = 1..13 (91). The other three aces = 1 each (3). 10 of diamonds = 6. Total 100.
function points(c) {
  if (suit(c) === 0) return rank(c);
  if (rank(c) === 1) return 1;
  if (suit(c) === 2 && rank(c) === 10) return 6;
  return 0;
}
const sumPoints = (cards) => cards.reduce((s, c) => s + points(c), 0);

// 52 mod n open cards; if that is under 3, add n.
function openCount(n) {
  let r = 52 % n;
  if (r < 3) r += n;
  return r;
}

function shuffle(a, rnd) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const handSort = (a, b) => suit(a) - suit(b) || rank(a) - rank(b);

// Any subset of `cards` whose ranks sum to v, or null. Subset-sum DP; v is at most 13.
function findCombo(cards, v) {
  const reach = [new Array(v + 1).fill(false)];
  reach[0][0] = true;
  for (let i = 0; i < cards.length; i++) {
    const prev = reach[i];
    const row = prev.slice();
    const r = rank(cards[i]);
    for (let s = r; s <= v; s++) if (prev[s - r]) row[s] = true;
    reach.push(row);
    if (row[v]) break;
  }
  const last = reach.length - 1;
  if (!reach[last][v]) return null;
  const out = [];
  let s = v;
  for (let i = last; i > 0 && s > 0; i--) {
    if (!reach[i - 1][s]) { out.push(cards[i - 1]); s -= rank(cards[i - 1]); }
  }
  return out;
}
const hasCombo = (cards, v) => findCombo(cards, v) !== null;

function createMatch(n) {
  if (n < MIN_PLAYERS || n > MAX_PLAYERS) throw new Error('3 to 8 players');
  return { n, losses: new Array(n).fill(0), rounds: 0, history: [] };
}

function createRound(n, starter, rnd) {
  const deck = shuffle([...Array(52).keys()], rnd);
  const open = openCount(n);
  const per = (52 - open) / n;
  const hands = [];
  for (let i = 0; i < n; i++) hands.push(deck.slice(open + i * per, open + (i + 1) * per).sort(handSort));
  return {
    n,
    starter,
    turn: starter,
    phase: 'throw', // 'throw' | 'take' | 'over'
    table: deck.slice(0, open),
    hands,
    piles: hands.map(() => []),
    pending: null, // { seat, card, v, taken: [] } while a player is picking
    lastTaker: -1,
    result: null,
    log: [],
  };
}

function check(cond, msg) { if (!cond) throw new Error(msg); }

// Throw exactly one card. If table cards can sum to its number, the player must pick.
function doThrow(r, seat, card) {
  check(r.phase === 'throw', 'Not time to throw');
  check(r.turn === seat, 'Not your turn');
  const h = r.hands[seat];
  const i = h.indexOf(card);
  check(i >= 0, 'Not your card');
  h.splice(i, 1);
  // Public record of every throw: what the table looked like when it was made.
  r.log.push({ p: seat, card, table: r.table.slice(), lastTaker: r.lastTaker, left: r.hands.reduce((s, x) => s + x.length, 0) });
  const v = rank(card);
  if (!hasCombo(r.table, v)) {
    r.table.push(card);
    return [{ k: 'throw', p: seat, card, capture: false }, ...advance(r)];
  }
  r.pending = { seat, card, v, taken: [] };
  r.phase = 'take';
  return [{ k: 'throw', p: seat, card, capture: true }];
}

// Pick one combination that sums to the thrown number. Repeat until none is left.
function doTake(r, seat, cards) {
  check(r.phase === 'take' && r.pending, 'Nothing to pick');
  check(r.turn === seat, 'Not your turn');
  check(Array.isArray(cards) && cards.length > 0, 'Pick some cards');
  check(new Set(cards).size === cards.length, 'Same card twice');
  check(cards.every((c) => r.table.includes(c)), 'Card is not on the table');
  const p = r.pending;
  check(cards.reduce((s, c) => s + rank(c), 0) === p.v, `Cards must add up to ${p.v}`);
  r.table = r.table.filter((c) => !cards.includes(c));
  p.taken.push(...cards);
  const ev = [{ k: 'take', p: seat, cards: cards.slice() }];
  if (hasCombo(r.table, p.v)) return ev;
  const won = [p.card, ...p.taken];
  r.piles[seat].push(...won);
  r.lastTaker = seat;
  r.pending = null;
  ev.push({ k: 'pile', p: seat, cards: won });
  return ev.concat(advance(r));
}

function advance(r) {
  r.phase = 'throw';
  if (r.hands.every((h) => h.length === 0)) return endRound(r);
  r.turn = (r.turn + 1) % r.n;
  return [];
}

function endRound(r) {
  const ev = [];
  if (r.table.length && r.lastTaker >= 0) {
    ev.push({ k: 'sweep', p: r.lastTaker, cards: r.table.slice() });
    r.piles[r.lastTaker].push(...r.table);
    r.table = [];
  }
  const pts = r.piles.map(sumPoints);
  const max = Math.max(...pts);
  const losers = pts.map((x, i) => (x === max ? i : -1)).filter((i) => i >= 0);
  r.result = { pts, losers };
  r.phase = 'over';
  ev.push({ k: 'over', pts, losers });
  return ev;
}

// Record a finished round. The next round starts with the player after the loser,
// so the loser gets the final hand. On a tie, the tied loser who played latest this round counts.
function applyResult(m, r) {
  const { losers, pts } = r.result;
  losers.forEach((i) => { m.losses[i]++; });
  m.rounds++;
  m.history.push({ pts: pts.slice(), losers: losers.slice() });
  const order = (i) => (i - r.starter + r.n) % r.n;
  const loser = losers.reduce((a, b) => (order(b) > order(a) ? b : a));
  return (loser + 1) % r.n;
}

module.exports = {
  SUITS, NAMES, MIN_PLAYERS, MAX_PLAYERS,
  rank, suit, label, points, sumPoints, openCount, shuffle, handSort,
  findCombo, hasCombo, createMatch, createRound, doThrow, doTake, applyResult, viewFor,
};

// What one seat is allowed to know: its own hand plus everything that happened in the open.
// Piles are face down on screen, but every pick happened in front of everyone, so a
// player with perfect memory knows them. Other hands are only counts.
function viewFor(r, seat) {
  return {
    n: r.n, me: seat, turn: r.turn, phase: r.phase,
    hand: r.hands[seat].slice(),
    handCount: r.hands.map((h) => h.length),
    table: r.table.slice(),
    piles: r.piles.map((p) => p.slice()),
    lastTaker: r.lastTaker,
    pending: r.pending ? { ...r.pending, taken: r.pending.taken.slice() } : null,
    log: r.log,
  };
}
