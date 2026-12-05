# BrowserMOBA

An original 3v3 lane battler for desktop browsers, drawn in real-time 3D (WebGL via Three.js) from a fixed elevated camera. Escort your minions past the enemy tower and destroy their core. Play against bots, or create a private room for up to six friends; empty seats are filled by bots.

- **Five heroes:** Cairn (frontline), Harrow (vanguard), Wisp (ranged), Tessel (controller) and Loom (support). Any seat can play any hero. Opposing teams may pick the same hero; teammates may not.
- One lane with a tower and a core at each end. A **relay** above midfield shields your next wave.
- At 4:00 every player picks one permanent upgrade: an improved Q or an improved E.
- A destroyed tower can **rebuild** once. Losing a tower is a setback, not the end.
- Every model, map piece and sound is generated in code. The project uses no external assets.

## Requirements

- Windows 10/11 with Node.js 22.12 or newer (verified with Node 26.13.1 and npm 11.20).
- A current desktop browser with WebGL (Chrome, Edge or Firefox). Verified in Chrome 158.

## Launch on Windows

In PowerShell:

```powershell
cd path\to\BrowserMOBA; npm ci; npm run build; npm start
```

Then open **http://localhost:8080/**. After the first time, `npm start` alone is enough. `npm run play` builds and starts in one step. The server prints its addresses:

```
BrowserMOBA server listening on port 8080
  Play here:          http://localhost:8080/
  Friends on your LAN: http://192.168.x.y:8080/
```

Other port: `$env:PORT=9000; npm start` (PowerShell) or `set PORT=9000&& npm start` (cmd). Stop with `Ctrl+C`.

### Development

| Command | What it does |
|---|---|
| `npm run dev` | Room server with auto-reload (8080) and the Vite client with hot reload at http://localhost:5173/ |
| `npm run typecheck` | TypeScript check of client, server, shared code, tests and scripts |
| `npm test` | Vitest: rules, hero kits, 3D aiming math and server protocol (77 tests, about 45 s) |
| `npm run build` | Client to `dist/client`, server to `dist/server` |
| `npm start` | Production server: game and WebSockets on one port |
| `npm run e2e` | Real-browser checks in your installed Chrome against the production build (run `npm run build` first). `node scripts/e2e.mjs 6` runs one stage |
| `npm run balance -- --matches 60 --comp roles` | Seeded bot-only batches with balance statistics (see `docs/balance/README.md`) |
| `npm run measure -- 30` | Quick match-length check over 30 bot matches |

## Controls

| Input | Action |
|---|---|
| `W` `A` `S` `D` (or arrows) | Move up / left / down / right **on screen** |
| Mouse | Aim. The pointer is projected onto the ground, so you aim at the spot under the cursor |
| Left mouse | Basic attack (hold to repeat) |
| `Q` `E` `R` | Abilities, aimed at the cursor. Ground-targeted abilities land at the cursor, clamped to their range |
| `Space` | Dash in your movement direction, or toward the cursor while standing still (5 s cooldown) |
| `1` / `2` | At 4:00: the Q upgrade or the E upgrade (the game does not pause) |
| `M` | Mute / unmute (remembered) |
| `F1` | Controls, shape legend and hero counters |
| `R` / `Enter` | Rematch on the results screen (practice) |

## Reading the battlefield

The camera never moves; up on screen is north. Shapes on the ground are the exact hit areas: if your body overlaps the shape when it lands, you are hit.

| What you see | Meaning |
|---|---|
| **Red hatching with a moving dashed edge** | Enemy attack about to land. The hatching fills as the wind-up completes. Step out. |
| Solid thin outline with a soft fill, in your team colour | An ally's cast. Harmless to you. |
| Green field of **+ signs** | Healing area. |
| Rune circle (double ring with spokes) | Tessel mark. Hatched and red when it belongs to the enemy. It **flashes white** for 0.4 s before it erupts. |
| Ring under each hero | White = you, solid = ally, dashed red = enemy. A pulsing red ring means that enemy is winding up on you. |
| Red pill over a hero, plus a HUD line at the bottom | Who is threatening you, with what, and how to counter it, e.g. `Harrow - Ram: sidestep the lane`. |
| Wedge at a hero's feet | Facing direction. Heroes lean into wind-ups and lunge when they fire. |
| Tags over heroes | Name, health bar and status (STAGGER, ROOTED, BRACED, SLOW). Above an enemy that is casting, the ability name. Tags stack instead of overlapping. A Branded hero carries a rune circle at its feet. |

Structures:

- A **tower** shows its range ring when you approach and a beam to its current target. Its label says **FORTIFIED** (hero damage halved) unless enemy minions are near it, and **EXPOSED** when they are.
- A **core** is LOCKED under a dome while its tower stands.
- A fallen tower shows "Rebuilds in Xs" with a filling ring. It rebuilds (once, at 50% health, only if it fell before 8:30) when the timer ends **and no enemy minion is near it**. That re-locks the core.
- The **relay** opens at 1:30. Stand inside for 5 s with no enemy inside to capture it; the next wave of your team spawns with shields. A label above it shows the countdown, capture progress, CONTESTED and who will get the shield.

When your tower falls, the HUD tells you what you can still do: clear the enemy wave at your tower so it rebuilds, or take the relay (60% shields while your tower is down). You also respawn in 6 s instead of 8.

## Heroes

| Hero | Basic attack | Q | E | R | Upgrade at 4:00 (Q / E) |
|---|---|---|---|---|---|
| **Cairn**, Frontline, 900 HP. Broad stone body with boulder shoulders | Sweep: short arc | Faultline: marked cone, staggers after 0.4 s | Bulwark: shield on yourself or the ally nearest the cursor | Landfall: marked circle that slams after 0.85 s | Faultline cooldown −35% / Bulwark +50% |
| **Harrow**, Vanguard, 1200 HP. Low, long four-legged brute with forward horns | Gore: short wide horn swipe | Ram: lowers its horns for 0.45 s (the lane is marked and **locked**), then charges; the first enemy hero hit is shoved and staggered, longer if slammed into a wall | Brace: 2 s of 50% damage reduction, immune to stagger, roots and shoves; 15% slower | Breakline: marks a landing circle for 0.7 s, then leaps; enemies inside are knocked outward | Ram cooldown −35% / Brace +1 s and 65% |
| **Wisp**, Ranged, 580 HP. Tall hovering hooded figure with a glowing bow | Bolt | Lance: 0.6 s charge along a visible lane that tracks the aim, then a piercing shot | Mire: slowing field | Flurry: six-shot volley | Lance cooldown −35% / Mire wider, 55% slow |
| **Tessel**, Controller, 650 HP. Tall crystal with a prism staff and circling shards | Shard | Etch: places a visible mark at the cursor (up to 3, 7 s each) | Ignite: all your marks and Branded enemies flash for 0.4 s, then erupt for damage and a 0.9 s root | Brand: 0.3 s focus with an aim line, then a fast bolt; the hero hit carries a mark for 4 s and takes 50% more from Ignite | Etch cooldown −35% / Ignite roots 0.4 s longer, marks 20% wider |
| **Loom**, Support, 660 HP. Round body with a gold halo and orbiting spindles | Needle | Mend: pulse that heals the first ally hero it touches | Weave: glowing wall that absorbs enemy projectiles | Haven: area that heals allies over 4 s | Mend cooldown −35% / Weave longer and lasts 1.5 s more |

How to answer each signature ability:

| Ability | Counter |
|---|---|
| Harrow **Ram** | The lane is locked during the 0.45 s wind-up: sidestep. Don't stand with a wall behind you. A root (Tessel Ignite) cancels the charge. |
| Harrow **Breakline** | Leave the marked circle in its 0.7 s. Brace makes Harrow hard to stop, so wait it out (2 s). |
| Tessel **Etch + Ignite** | Marks are visible to everyone. Walk out when they flash. Rush Tessel before the marks are down; it has 650 HP. |
| Tessel **Brand** | If you are Branded, stay away from your allies and from marks until it expires. |
| Cairn **Faultline / Landfall** | Both show their area before they land: step out sideways or dash. Cairn has no gap closer, so kite it. |
| Wisp **Lance** | Move off the charging line. A Loom Weave blocks it. |
| Loom **Weave / Haven** | Weave stops only projectiles; melee, slams and marks go through. Fight outside Haven. |

Practice and bot fill use role-shaped teams: one frontliner (Cairn or Harrow) and two others. All values are in `src/shared/tuning.ts`.

## Modes

- **Duel**: you against one bot, with any hero against any hero (mirrors included). Pick the opponent on the hero screen.
- **Practice 3v3**: you and two bots against three bots. The enemy team can be random (role-shaped), a mirror of yours, or the classic Cairn / Wisp / Loom.
- **Private room**: up to six players; bots fill the rest.

Your last hero, duel opponent and practice setting are remembered.

## Play with friends

1. Run `npm start` on the host PC. The first time, Windows Firewall asks whether Node.js may accept connections. Allow it on **Private** networks.
2. Open http://localhost:8080/, enter a name, choose your hero, then **Create room**. The lobby shows a 4-letter code and join links such as `http://192.168.x.y:8080/?room=ABCD`.
3. Friends on the same network open that link, choose **Join room** and enter the code.
4. Click a seat to choose a team. Use the hero menu on your seat to change heroes. Two humans on one team can't play the same hero ("A teammate already plays that hero"), so to trade, one of you switches to a free hero first. The host can also set the heroes of bot seats. The host presses **Play**.

Online behaviour:

- If a player disconnects, a bot takes over **their hero** immediately. **Reconnect** returns them to the same seat and hero.
- A late joiner takes over a bot seat.
- If the host leaves, the longest-connected player becomes host. The room is deleted when the last player leaves.
- **Rematch** keeps everyone's picks. **Back to lobby** lets people change them.

Internet play needs TCP port 8080 forwarded on the host's router, or a tunnel. It has **not** been verified; only clients on this machine were tested.

## Rules summary

- A 30 Hz fixed-step simulation is shared by the browser (practice) and the server (online, authoritative). The server sends snapshots at 15 Hz; the client interpolates others and predicts your own movement.
- Waves of three melee minions every 20 s. Minions grow 12% stronger per minute, and much faster after 9:00.
- Towers prefer minions, but switch to an enemy hero who attacks a defender in range. Unescorted towers take half damage from heroes.
- Respawn takes 8 s (6 s while your own tower is down). Your spawn pad heals 12% per second after 4 s without taking damage.
- After you destroy the enemy tower, your next three waves are 35% stronger, and later ones 25%.
- The relay: opens 1:30, capture in 5 s; contesting pauses it, an empty circle resets it. The reward shields your next wave for 30% of health (60% if your tower is down). It reopens 90 s after a capture.
- A core kill ends the match; both cores falling on the same tick is a draw. At the 15:00 cap the team with more structure health wins.

Balance measurements, before/after numbers and tradeoffs: [docs/balance/README.md](docs/balance/README.md).

## Project layout

```
src/shared   simulation (sim.ts), bots, map, tuning, lineups and hero picks, protocol
src/client   Three.js view (view3d.ts, models.ts, decals.ts), camera and pointer raycast
             (projection.ts), threat callouts (threat.ts), DOM HUD and menus, input, audio
src/server   room manager, HTTP static + WebSocket server
tests        Vitest: sim, heroes (new kits, picks), view3d (aiming math), server (protocol)
scripts      e2e.mjs (Chrome via playwright-core), balance.ts and measure.ts (bot batches)
docs/balance seeded batch logs and the balance write-up
```

Server environment variables: `PORT` (8080), `HOST` (0.0.0.0), `TICK_SCALE` (accelerated simulation, for tests), `LAG_MS` (simulated one-way latency, for tests), `QUIET=1`.
