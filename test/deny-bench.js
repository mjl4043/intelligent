'use strict';
// Does making life hard for others pay? Seats 0 and 2 use DENY=w, seats 1 and 3 use none.
const G = require('../game');
const B = require('../bot');

const ROUNDS = +(process.env.ROUNDS || 3000);
for (const w of (process.env.W || '0.15,0.3,0.6,1').split(',').map(Number)) {
  let on = 0, off = 0;
  for (let k = 0; k < ROUNDS; k++) {
    const r = G.createRound(4, k % 4, Math.random);
    while (r.phase !== 'over') {
      const d = r.turn % 2 === 0 ? w : 0;
      if (r.phase === 'throw') G.doThrow(r, r.turn, B.chooseThrow(r, r.turn, Math.random, d));
      else G.doTake(r, r.turn, B.chooseTake(r, d));
    }
    r.result.losers.forEach((i) => { if (i % 2 === 0) on++; else off++; });
  }
  console.log(`deny ${w}: with deny lost ${on}, without lost ${off}  (${((on / (on + off)) * 100).toFixed(1)}% of losses)`);
}
