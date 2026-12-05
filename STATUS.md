# BrowserMOBA status

**State (2026-12-05): 3D private playtest build.** Five heroes with seat-independent picks, a Three.js view, and rebalanced comebacks. All automated checks pass (below). What remains is human playtesting.

## How to run

```powershell
cd path\to\BrowserMOBA; npm ci; npm run build; npm start
```

Open http://localhost:8080/ (friends on your LAN use the address the server prints, e.g. http://192.168.x.y:8080/). Development: `npm run dev`, then http://localhost:5173/.

## What changed in this upgrade

| Area | Delivered |
|---|---|
| Balance | 60-seed bot batches before and after (`scripts/balance.ts`, `docs/balance/`). The breach bonus is now temporary; added a one-time tower rebuild, faster defender respawn, stronger relay comeback shield and a late minion surge; retuned structure health and Wisp. Details and tradeoffs below. |
| Heroes | **Harrow** (short-range initiator: Ram is a telegraphed, direction-locked charge that shoves, with wall slams; Brace; Breakline leap) and **Tessel** (ranged controller: visible ground marks detonated by Ignite after a 0.4 s flash; Brand puts a mark on an enemy). Both have a basic attack, Q/E/R, a 4:00 upgrade choice, a distinct model, bot logic that uses the whole kit, and counter text shown in-game. Leaps and shoves can't end inside rocks or off the map. |
| Picks | `SEAT_HEROES` replaced by per-room lineups (`src/shared/lineup.ts`). Any seat plays any hero; mirrors across teams allowed, duplicates within a team refused. Picks survive seat moves, bot takeover, reconnect and rematch. The host can pick for bot seats. Duel and practice let you choose your hero, and the opponent or enemy lineup. |
| 3D view | Phaser removed. Three.js r187 WebGL renderer with a fixed 60° elevated camera; low-poly terrain, rocks, cliff, water, trees, relay dais, towers, cores, minions and five hero models. Facing wedges, wind-up leans, fire lunges and hit flashes/tilts. Ground decals use the exact hit extents and are coded by shape: hostile = hatched with a dashed edge, friendly = solid edge, heal = plus pattern, marks = runes. Pointer raycast onto the ground plane through a 16:9 letterboxed canvas; WASD stays screen-relative. Threat callouts name the hero, ability and counter. |
| HUD | Threat line, comeback panel after losing a tower, rebuild timers, hero cards with portraits and counters, lobby hero menus, controls overlay with the shape legend and counter column. |

## Balance: before → after

Same seeds (`1000 + i*7919`). Full tables and A/B runs in [docs/balance/README.md](docs/balance/README.md).

| Metric (60 matches) | Before (classic) | After (classic) | After (role-shaped teams, 5 heroes) |
|---|---|---|---|
| Wins West / East | 28 / 32 | 33 / 27 | 30 / 30 |
| Timeouts | 1 | 1 | 0 |
| Median duration | 10:37 | 10:47 | 10:33 |
| Inside 8–12 min | 39 | 36 | 31 (12 under 8, 17 over 12) |
| First tower (mean) | 8:21 | 6:53 | 6:08 |
| First-tower team won | **59/60** | **37/60** | 52/60 |
| Both towers fell | 1 | 27 | 18 |

Finding: one lost fight did not decide matches (the first fight's winner won 31/52), but the first tower did. Removing the 35% bonus alone still left the first-tower team winning 51/60, and 21/60 matches hit the 15:00 cap. The changes therefore give the losing side something to do (rebuild, relay, faster respawn) rather than only weakening the push.

Hero win rates, 120 role-shaped seeds: Loom 55%, Cairn 52%, Wisp 51%, Harrow 49%, Tessel 44%.

## Verification (final run)

| Check | Result |
|---|---|
| `npm run typecheck` (TypeScript 7.0.2) | pass |
| `npm test` (Vitest) | **77/77 pass**. 31 sim rules; 19 heroes (lineups and mirrors, Ram lane lock/shove/sidestep/wall slam, knockback at all four edges and the low wall, Brace, root stops Ram, Breakline landing never in rock or off-map, Etch limits, Ignite fuse/root/escape, Brand, bots cast all slots, tower rebuild, defender respawn, relay shield); 9 view3d (camera framing, WASD orientation, yaw, letterbox, raycast round trip at four window sizes near all four edges, aimed casts in the sim, threat callouts); 18 server (including mirror picks, teammate conflict, host bot-seat pick, non-host refused, seat move keeps hero, hero kept through bot takeover, reconnect and rematch) |
| `npm run build` | pass. Client bundle 688 KB (was 1.46 MB with Phaser) |
| `npm run e2e` (Chrome 158, production server) | **43/43 pass** over six stages (report: `test-results/e2e-report.md`). Stage 6 was rerun (10/10) after the final tag-layout fix |
| `npm start` | serves http://localhost:8080/, `/health` ok |

Browser checks (all clients are separate Chrome contexts on this machine):

- **Duel:** movement, aim while moving, aim after resizing to 1000×760, 1700×700 and 760×900 (letterboxed), blur clears inputs, hit, dodge a charged Lance, take damage, defeat → instant restart at full health, victory. Tessel-vs-Tessel mirror duel.
- **Full practice match:** spawn to core kill with towers, respawns, relay captures = shielded waves, a clean rematch, victory and defeat both reached. A one-human practice also ran to its result screen.
- **Two clients in one room:** both picked Tessel on opposite teams in the real lobby; the host set a bot seat to Harrow; the match ran with those picks; shared movement; damage across clients; a dropped client became "Tessel bot" and Reconnect resumed it as Tessel; picks preserved through rematch; 75 ms simulated latency with predicted movement.
- **Six occupied seats:** six clients picked Harrow, Tessel, Loom / Cairn, Wisp, Harrow through the lobby menus, including a Harrow mirror and a teammate trade. All six were in one match with no bots. The room was cleaned up after they left.
- **New kits with real input:** Harrow Ram shoved and staggered a target; Tessel Etch placed a mark under the cursor and Ignite rooted the bot standing in it.
- **3D aiming near all four edges** (west, east, south cliff, north relay basin): Cairn Landfall landed 0.0 units from the cursor; Wisp bolt angle error ≤ 0.2°, dash within 8° over ~115 units; W/A/S/D move up/left/down/right on screen.
- **Screenshots** (in `test-results/`): `s6-lane-fight.png` (six heroes and both waves in one fight), `s6-relay-contest.png` (three heroes per side in the relay), `s6-threat-callout.png`, `s6-ram-telegraph.png`, `s6-ignite-fuse.png`, `s6-tower-lost.png`.
- **Frame time, six-hero fight** (six heroes, two waves and their effects in one fight, measured over 273 frames): Chrome 158.0.8127.89, 1600×900 viewport (canvas 1600×900, device pixel ratio 1), ANGLE / Direct3D 11 on an NVIDIA GeForce RTX 5060, three.js r187. Mean frame 16.67 ms, p95 17.0 ms, max 17.2 ms: locked to the 60 Hz display refresh. Rendering cost 1.7 ms of CPU per frame (386 draw calls). Slower GPUs have not been measured.

Readability review of the screenshots:

- Hero rings and dashed red enemy rings stay visible under overlapping effects.
- Towers fade when a hero stands behind them.
- Hatched hostile shapes read as different from solid ally shapes even where they overlap.
- Name tags first slide sideways, then stack, keeping clear of the relay status line. A displaced tag keeps a thin leader line to its hero. An earlier version stacked them in a tall column above the relay, detached from the heroes; this was fixed.
- Weakness: heroes bunched in the relay partly hide each other and minions underneath. The relay's "Reward" line can sit over effects.

## Remaining issues

- **No human playtest yet.** Readability, counterplay and comeback decisions have only been judged from screenshots and bot statistics. Use the five-minute script below.
- **The first tower still usually wins with mixed heroes** (52/60 role-shaped, 51/58 random), though no longer almost always (classic 37/60, down from 59/60). Bots ignore rebuild timing, so humans may come back more often.
- **The first tower falls earlier** (about 6–7 min, was 8:21), and more matches with mixed heroes end before 8:00 (12/60 role-shaped).
- **Double-frontline teams are weak in bot play** (Harrow 36%, Cairn 39% in random lineups). Practice and bot fill avoid them; human lobbies can still pick them.
- **Tessel is slightly below even** (44%), and every bot win rate reflects bot skill as well as hero strength.
- Teammates can't trade heroes directly; one must switch to a free hero first.
- Heroes bunched in the relay partly hide each other; tags rely on leader lines there.
- Internet play unverified: only clients on this machine were tested. LAN should work through the printed address once Windows Firewall allows Node.js.
- Bots read the full simulation state and have a fixed difficulty.

## Five-minute playtest

1. **Threat (2 min).** Duel as Wisp against Harrow, then against Tessel. When a red hatched shape appears under you, can you name the hero and ability before reading the bottom HUD line?
2. **Counter (1.5 min).** In the same duels, sidestep Ram's locked lane, and walk out of Tessel's marks when they flash. Did the shape tell you which way to go?
3. **After a lost tower (1.5 min).** Practice 3v3 as Harrow or Loom; let the enemy take your tower. Read the comeback panel: is clearing the wave so the tower rebuilds, or taking the relay, a real choice you could make?

Record answers separately from the automated results above. Tune `src/shared/tuning.ts`, then rerun `npm test`, `npm run balance -- --matches 60 --comp roles`, and `npm run build; npm run e2e`.
