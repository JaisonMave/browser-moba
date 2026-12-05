# Balance measurements

All numbers come from `scripts/balance.ts`: bot-only 3v3 matches in direct, accelerated simulation. Seed *i* is `1000 + i*7919`, so a batch with the same `--matches` and `--comp` plays exactly the same seeds and differs only in rules and tuning. Every batch is reproducible:

```powershell
npm run balance -- --matches 60 --comp classic --label after-classic --out docs/balance/after-classic.json
npm run balance -- --matches 60 --comp classic --reverse-seats --label after-classic-reversed --out docs/balance/after-classic-reversed.json
npm run balance -- --matches 60 --comp roles  --label after-roles  --out docs/balance/after-roles.json
npm run balance -- --matches 60 --comp random --label after-random --out docs/balance/after-random.json
```

- `classic`: Cairn / Wisp / Loom against Cairn / Wisp / Loom (the only possible lineup before this upgrade).
- `roles`: each team gets a random frontliner (Cairn or Harrow) plus two random ranged/support heroes, mirrors allowed. This is the shape practice teams are built with.
- `random`: any three different heroes per team. It can produce two frontliners and one damage dealer, which bots play poorly.
- `--set key=value` overrides a `MATCH`, `TOWER`, `CORE` or `MINION` value for A/B runs (the `ab-*` files).

Each `.log` lists every match (duration, winner, first and second tower time and team, relay captures, kills) followed by a summary. The `.json` holds the same data per match.

## Baseline (before this upgrade): `before-classic`

| Metric | Result |
|---|---|
| Wins | West 28 / East 32, 1 timeout |
| Duration | median 10:37, 39/60 inside 8–12 min (5 under, 16 over) |
| First tower | mean 8:21 |
| Team that took the first tower won | **59/60** |
| Both towers fell | 1/60. A match ended a mean of 137 s after the first tower |
| Team that won the first decisive fight won the match | 31/52 |

A single lost fight did **not** decide matches (31/52 is close to a coin flip). **The first tower did.** Once it fell, the core was exposed, every later wave had +35% health and damage, and the losing team had no way back. A/B runs isolated the cause:

| Variant (same 60 seeds) | Taker won | Timeouts | 8–12 min |
|---|---|---|---|
| baseline (+35% forever) | 59/60 | 1 | 39 |
| `breach0`: no bonus | 51/60 | 21 | 16 |
| `breach0.15`: +15% forever | 54/60 | 10 | 26 |

Removing the bonus alone barely helped the loser and pushed a third of the matches into the 15:00 cap. The 35% bonus amplified the snowball, but the snowball came from having nothing to play for after losing the tower. So the changes add comeback options instead of only shrinking the bonus.

## Changes

| Change | Before | After | Why |
|---|---|---|---|
| Breach bonus | +35% on every wave after the tower | +35% for 3 waves (one minute), then +25% | The push still pays off, but it does not compound forever |
| Tower rebuild | none | A fallen tower rebuilds at 50% health 60 s later, once no enemy minion is near it. Only towers lost before 8:30 rebuild, and only once. It re-locks the core | Gives the losing side a concrete goal: clear the wave at your tower |
| Defender respawn | 8 s | 6 s while your own tower is down | Home-defence advantage |
| Relay shield | 30% | 60% for a team whose tower is down | Makes the relay a real comeback play |
| Late surge | — | From 9:00, minions grow an extra 60% per minute | Keeps the 15:00 cap rare once rebuilds exist |
| Tower / core health | 1500 / 1600 | 1300 / 1000 | Matches still end inside the target with the new defences |
| Hero damage to an unescorted tower | ×0.5 | ×0.5 (also shows "blocked" when it does nothing) | Tested ×0 and ×0.3; both caused stalls (26–30/60 timeouts at ×0) |
| Wisp | 600 HP, Lance 115 | 580 HP, Lance 105 | Wisp had the best K/D in every batch |
| Harrow / Tessel (new) | — | Final pass: Gore 66 → 72, Ram cooldown 9 → 8 s, Shard 44 → 48, Ignite cooldown 8 → 7 s | Both were at 38% win rate in `roles` |

## After (final tuning)

| Metric | before-classic | after-classic | after-classic-reversed | after-roles | after-random |
|---|---|---|---|---|---|
| Wins W/E/draw | 28/32/0 | 33/27/0 | 32/28/0 | 30/30/0 | 30/28/2 |
| Timeouts | 1 | 1 | 0 | 0 | 5 |
| Median duration | 10:37 | 10:47 | 11:15 | 10:33 | 11:26 |
| Inside 8–12 min | 39/60 | 36/60 | 33/60 | 31/60 | 27/60 |
| Under 8 / over 12 | 5 / 16 | 7 / 17 | 5 / 22 | 12 / 17 | 10 / 23 |
| First tower mean | 8:21 | 6:53 | 7:13 | 6:08 | 6:17 |
| **Taker won** | **59/60** | **37/60** | **46/60** | **52/60** | **51/58** |
| Both towers fell | 1/60 | 27/60 | 24/60 | 18/60 | 10/60 |
| Matches with a rebuild | — | 41 | 37 | 41 | 36 |

`--reverse-seats` swaps the lineup between sides: West wins 33 and 32 of 60 in the two orders, so the map has no measurable side bias.

Hero win rates in `after-roles120` (120 seeds, the role-shaped teams practice uses):

| Hero | Before the Harrow/Tessel pass | After |
|---|---|---|
| Loom | 57% | 55% |
| Cairn | 62% | 52% |
| Wisp | 50% | 51% |
| Harrow | 38% | 49% |
| Tessel | 40% | 44% |

The same 120 seeds without the final pass (`t6b-roles120`): taker won 90/117, 7 timeouts, 53 matches in the 8–12 min window. With it (`after-roles120`): 99/120, 2 timeouts, 61 in the window.

## Tradeoffs

- **The first tower falls earlier**: about 6:10–7:10 instead of 8:21, because towers and cores have less health. Before, it fell late and ended the match about two minutes later. Now it starts a fight over the rebuild.
- **The first tower still matters.** Its taker wins 62% of classic matches, down from 98%, and 82–88% of mixed-hero matches. Bots do not deliberately play for the rebuild or the relay comeback, so human teams may come back more often than this. That remains unverified.
- **Fewer matches land inside 8–12 minutes**: 36/60 classic vs 39/60 before. More end before 8:00 with mixed heroes, because a team that wins the first tower can now take the second one too.
- **Random teams are noisier.** With two frontliners (for example Harrow + Cairn), a bot team has too little ranged damage and loses: Harrow 36% and Cairn 39% in `after-random`. Practice and bot fill therefore use role-shaped teams. Human lobbies can still pick a double frontline.
- **Bot win rates measure the bots as much as the heroes.** Tessel's marks reward enemies who stand still, and bots dodge them reasonably well. Humans may find Tessel stronger or weaker than 44%.

The remaining `ab-*` and `t*-*` files are the intermediate experiments behind these choices. Their labels say what was changed.
