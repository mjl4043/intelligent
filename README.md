# Intelligent

A multiplayer card game for 3 to 8 players. Score less to win.

## Rules

- **Points:** ♠A to ♠K are 1 to 13. The other three aces are 1 each. The 10♦ is 6. Every other card is 0. Total: 100.
- **Deal:** with n players, `52 mod n` cards start open on the table. If that is under 3, add n. The rest are shared out equally.

  | Players | Open cards | Cards each |
  |---|---|---|
  | 3 | 4 | 16 |
  | 4 | 4 | 12 |
  | 5 | 7 | 9 |
  | 6 | 4 | 8 |
  | 7 | 3 | 7 |
  | 8 | 4 | 6 |

- **Turn:** throw exactly one card. Its number is its rank: A = 1, J = 11, Q = 12, K = 13.
- **Pick:** if table cards add up to that number, you must pick a group of them. Keep picking groups until no group is left. You choose the groups. Your card and all picked cards go to your pile. If no group exists, your card stays on the table.
- **End:** after the last card, the last player who picked gets every card left on the table.
- **Loser:** most points loses the round. On a tie, all tied players lose.
- **Next round:** seat order stays the same. The player after the loser starts, so the loser throws last.

## Run

```
npm install
npm start          # http://127.0.0.1:3000
```

The server binds to `127.0.0.1` by default. On Render, `render.yaml` sets `HOST=0.0.0.0` behind Render's https proxy.

## Test

```
npm test           # rules, 1,000+ bot rounds, and a socket game with rejoin
npm run test:ui    # headless Chrome: a full round on desktop and phone, screenshots in ./shots
```

## Files

| File | Job |
|---|---|
| `game.js` | Pure rules: deal, throw, pick, sweep, scoring, next starter |
| `bot.js` | Smart bot: picks the groups with the fewest points, and chooses throws by risk |
| `genius.js` | Genius bot (default): remembers every card, reads other players from their throws, and plays each move out in many guessed worlds |
| `server.js` | Rooms, private hands, turn timer, bots for offline seats, rejoin |
| `public/` | Browser client: lobby, table, hand, scoreboard |
