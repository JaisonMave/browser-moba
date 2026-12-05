# BrowserMOBA single-run implementation plan

## Execution contract

Deliver the complete private-playtest build in one Claude Code invocation. The five stages below are checkpoints within that invocation. At each checkpoint run the relevant checks, fix recoverable failures, update STATUS.md and continue immediately. On context compaction, resume from the working tree and STATUS.md. Player feedback can follow delivery. Only an essential missing permission or a genuine external dependency should interrupt implementation. Keep the work local.

## Illustrated map

The diagram shows walkable connections. West and east are mirrored. The middle lane is the shortest route to the enemy core. Cover between midfield and the relay forces a player to approach through one of the two entrances.

```mermaid
flowchart TD
  Relay["Relay capture circle"]
  West["West entrance"] --- Relay
  East["East entrance"] --- Relay
  West --- W["West lane junction"]
  East --- E["East lane junction"]
  W --- Mid["Midfield wave clash"] --- E
  W --- WT["West tower"] --- WC["West core and spawn"]
  E --- ET["East tower"] --- EC["East core and spawn"]
```

Use these initial world coordinates, measured from the top left. Give movement, projectiles and bots the same collision geometry. Keep the relay visible to both teams so newcomers can understand a capture from the lane.

| Feature | Placement | What the player should see |
|---|---|---|
| Cores and spawn | Cores at (115,560) and (1485,560), spawns just behind | Large team emblems, protection indicator and core health |
| Towers | (385,560) and (1215,560) | Range outline on approach, target marker before impact |
| Minion route | Horizontal lane through (800,560), roughly 210 units wide | Distinct wave silhouettes and enough room to dodge sideways |
| Relay and entrances | Circle at (800,230), approaches near (595,390) and (1005,390) | Countdown, capture progress, contested indicator and next-wave reward |
| Central cover | Low wall between (720,365) and (880,415) | Clear solid edge that blocks movement and shots |

## What one match looks like

1. From the title screen choose **Practice**, pick Wisp and enter a full match with five bots. **Create room** and **Join room** lead to the same rules through a lobby. Show the room code, both teams, hero choices and which seats bots will fill.
2. At midfield, Cairn shows a cone before swinging. Wisp can dash sideways, turn to aim independently, and release a charged shot during Cairn's recovery. Loom can put a barrier between the wounded ally and the next volley. Enemy telegraphs use an outline pattern that remains recognizable without color.
3. Suppose the relay opens at 1:30 while the wave is under the enemy tower. Staying in lane offers tower damage now. Rotating gives the defenders time to clear the wave, but capturing by 1:35 shields the wave due at 1:40. An enemy entering the circle before capture freezes the progress bar. Show enough information for a player to explain either choice.
4. At 4:00 a surviving or respawning player can choose a Q or E upgrade without pausing the match. Destroying the tower visibly removes the core's protection. Destroying the core opens the results screen with winner, duration, tower timing, relay captures and rematch.

| Screen region | During play |
|---|---|
| Top center | Core health on both sides of the clock, tower status underneath |
| Above units | Team marker, health, shield and cast telegraph |
| Near relay | World-space objective timer and contest progress |
| Bottom center | Hero health, basic attack, Q/E/R and Space with key labels and cooldowns |
| On death | Respawn countdown while the match remains visible |

## Playable target

Build an original desktop browser game for six players in two teams of three. Players move with WASD and aim independently with the mouse. A team wins by escorting minions past a tower and destroying the opposing core. Aim for 8–12 minute matches. The first release is for private rooms with friends and practice against bots. Treat the numbers below as first-playtest settings.

## Match design

- Use a fixed top-down camera showing a symmetric 1600 × 900 world. Scale the canvas to fit the browser and translate pointer positions into world coordinates after resize or letterboxing. Keep the lane wide enough for two players to dodge past a wave.
- Place one core and one tower at each end of the central lane. Put the relay above midfield with a side entrance from each half. Use solid cover around the entrances so approaching the relay costs lane vision and travel time. Projectiles stop at solid terrain.
- Spawn three melee minions per side every 20 seconds. They follow the lane, engage nearby opposing minions first, then heroes, then structures. Towers favor minions and visibly mark their current target. Cores become vulnerable when their tower falls. Death starts an eight-second respawn timer. End the match once, including a draw if both cores fall on the same tick.
- Open the relay at 90 seconds. A team captures it by occupying the circle uncontested for five seconds. Contesting pauses progress. An empty circle resets it. A change of capturing team starts progress from zero. The reward shields each unit in the next friendly wave for 30% of its maximum health. Consume the reward on spawn and reopen the relay 90 seconds after capture. Show the next wave timer so players can judge the trade.
- Start with three original heroes. Both sides may field the same roster. Use one of each hero per team for the first playtest.

| Hero | Left mouse | Q | E | R |
|---|---|---|---|---|
| Cairn, frontline | Short aimed sweep | Mark a cone, then stagger enemies inside | Shield self or nearby targeted ally | Slam a marked circle after a delay |
| Wisp, ranged | Aimed bolt | Charged piercing shot | Place a visible slowing field | Fire a short aimed volley |
| Loom, support | Aimed needle | Heal the first ally hit by a pulse | Place a barrier that absorbs enemy projectiles | Heal allies inside a marked area over time |

Space dashes in the current movement direction, falling back to aim while stationary. Begin with a 0.15-second dash and a five-second cooldown. Try a 0.4-second wind-up for heavy attacks. Start everyone with all abilities. At four minutes offer each player one permanent choice for this match between a shorter Q cooldown and a larger E effect. Keep damage, reach, duration, health and cooldowns in shared tuning data. Clearly mark a cast's direction or area before impact. Use team colors plus distinct shapes for allies, enemies, danger and healing.

## Implementation stages

| Stage | Work | Exit check |
|---|---|---|
| 1. Combat prototype | Scaffold TypeScript, Vite and Phaser. Build one arena, Wisp, a basic bolt, Q, E, dash, hit feedback, cooldown display, a sparring bot and instant restart. Give the bot a visible wind-up and a projectile the player can dodge. | Launch locally, move diagonally at normal speed, aim while moving, dodge a telegraphed shot, land a hit, lose health and restart after defeat. Check aiming after resizing and clear held inputs on focus loss. |
| 2. Complete local match | Add symmetric bases, towers, lane path, timed waves, respawns, a core-health HUD and results screen. Let the bot fight and push. | Play from spawn to victory and defeat. Verify tower protection, target selection, respawn, draw handling and a clean rematch. |
| 3. Two-player network trial | Run the simulation on a Node.js server. Add room creation, join codes, team assignment, input sequencing and state snapshots. Keep local practice available. | Two independent browser sessions join one room, dodge, deal damage and see the same winner. Check an interrupted connection, a second room and simulated latency. Record actual behavior. |
| 4. Full 3v3 | Implement remaining kits, relay, upgrade choice, lobby hero selection and bots for empty seats. Teach bots to push, retreat, use abilities and contest the relay. Start the roster when the host selects Play. | One human can complete a 3v3 practice match. Six clients can share a room with unique seats. Test a contested relay, exactly one shielded wave, a mid-match upgrade and cleanup after the last player leaves. |
| 5. Private playtest build | Add controls reference, readable effects, sound mute, match summary, production build scripts and instructions for serving the client and server together. | Verify a clean install, production build and two-browser production match. Record match duration, first tower time, relay captures and whether players could explain why they pushed or rotated. Tune against several matches. |

## Engineering decisions

Use one npm project with client, server and shared source directories. In stage 1 create only the directories needed. The shared simulation owns positions, collision, casts, cooldowns, damage and match time. Step it at a fixed 30 ticks per second and render independently. Phaser handles input, camera, graphics and audio. Both human controllers and bots submit the same movement, aim and ability commands. A local match runs this simulation in the browser. The online server later runs the same rules.

For online play, send inputs with sequence numbers. The server owns seats, timers, hit results and victory. Start with 15 snapshots per second, interpolate remote units, and predict local movement if latency testing shows visible input lag. Include the last processed input sequence so the client can correct its position. Ignore stale inputs, reject invalid values and limit message size and rate. On disconnect, clear held movement and transfer the seat to a bot. Keep the room alive while humans remain. Track rematches with a fresh match identifier.

## Verification and handoff

Use unit tests for rules that are hard to validate by eye, especially simultaneous hits, cooldown boundaries, core protection and relay reward consumption. Check rendering, control feel and HUD readability in a real browser. For online stages record the client count and whether the test used local tabs, separate devices or an internet connection. Record human playtest findings separately from automated results.

Maintain a short STATUS.md after each implemented stage with the completed scope, commands, results, outstanding issues and next entry point. Stage 1 should establish npm run dev, npm run build, npm run typecheck and npm test. Document the actual local URL and controls. Once stage 3 starts, make the development command launch both processes. Use original names, shapes and sounds. Reserve accounts, public matchmaking, ranked progression, shops and additional maps for later design decisions.
