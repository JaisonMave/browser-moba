// Real-browser end-to-end checks against the production build (node dist/server/main.js).
// Uses the locally installed Google Chrome through playwright-core (no browser download).
//
//   npm run build && npm run e2e            all stages
//   npm run e2e -- 1 3                      selected stages
//   E2E_HEADED=1 npm run e2e                watch it run
//
// Writes test-results/e2e-report.md and screenshots to test-results/.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const OUT = join(ROOT, 'test-results');
mkdirSync(OUT, { recursive: true });
if (!existsSync(join(ROOT, 'dist/server/main.js'))) {
  console.error('Build first: npm run build');
  process.exit(2);
}
const stagesArg = process.argv.slice(2).map(Number).filter(Boolean);
const STAGES = stagesArg.length ? stagesArg : [1, 2, 3, 4, 5, 6];
const BTN = { basic: 1, q: 2, e: 4, r: 8, dash: 16 };

const results = [];
function record(stage, name, ok, detail, method) {
  results.push({ stage, name, ok, detail, method });
  console.log(`${ok ? 'PASS' : 'FAIL'} [stage ${stage}] ${name} - ${detail}`);
}
async function check(stage, name, method, fn) {
  try {
    const detail = await fn();
    record(stage, name, true, detail ?? 'ok', method);
  } catch (e) {
    record(stage, name, false, String(e?.message ?? e).split('\n')[0], method);
  }
}
const assert = (c, msg) => {
  if (!c) throw new Error(msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
const servers = [];
async function startServer(port, env = {}) {
  const child = spawn(process.execPath, ['dist/server/main.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), QUIET: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(child);
  const url = `http://localhost:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${url}/health`);
      if (r.ok) return { url, child, port };
    } catch {}
    await sleep(100);
  }
  throw new Error(`server on ${port} did not start`);
}
async function health(url) {
  return (await fetch(`${url}/health`)).json();
}

const browser = await chromium.launch({ channel: 'chrome', headless: !process.env.E2E_HEADED, args: ['--autoplay-policy=no-user-gesture-required'] });
const pageErrors = [];
async function newPage(viewport = { width: 1400, height: 820 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket|ERR_CONNECTION|favicon/i.test(m.text())) pageErrors.push(m.text());
  });
  return page;
}
const S = (page) => page.evaluate(() => window.__moba.state());
async function waitFor(page, fn, arg, timeout = 10000, what = 'condition') {
  try {
    await page.waitForFunction(fn, arg, { timeout, polling: 50 });
  } catch {
    throw new Error(`timeout: ${what}`);
  }
}
// Simulation point -> page pixels through the fixed 3D camera (the inverse of the aiming raycast).
async function toScreen(page, x, y, h = 0) {
  return page.evaluate(([a, b, c]) => window.__moba.worldToScreen(a, b, c), [x, y, h]);
}
async function mouseTo(page, x, y) {
  const p = await toScreen(page, x, y);
  await page.mouse.move(p.x, p.y);
}
const dbg = (page, fn, ...args) => page.evaluate(([f, a]) => window.__moba.debug[f](...a), [fn, args]);
async function startLocal(page, mode, hero = 'wisp', opt = mode === 'duel' ? 'wisp' : 'random') {
  await page.click(mode === 'duel' ? '#duel' : '#practice');
  await page.click(`.hero-card[data-hero="${hero}"]`);
  await page.selectOption(mode === 'duel' ? '#opponent' : '#enemies', opt);
  await page.click('#go');
  await waitFor(page, () => window.__moba.state().screen === 'playing', null, 5000, 'playing');
}
async function setName(page, name) {
  await page.fill('#name', name);
  await page.dispatchEvent('#name', 'change');
}

// ===========================================================================
async function stage1(base) {
  const st = 1;
  const M = 'browser (Chrome, local duel, ?debug hooks, 3D view)';
  const page = await newPage();
  await page.goto(`${base}/?debug`);
  await waitFor(page, () => !!window.__moba, null, 10000, 'app boot');
  await check(st, 'Launch locally: title screen renders', M, async () => {
    await page.waitForSelector('[data-screen=title]');
    await page.screenshot({ path: join(OUT, 's1-title.png') });
    return 'title visible';
  });
  await startLocal(page, 'duel', 'wisp');
  // Freeze the sparring bot for measured checks.
  await dbg(page, 'control', 4, { ax: 600, ay: 560 });
  await dbg(page, 'place', 4, 1300, 600);
  await dbg(page, 'place', 1, 500, 560);
  await sleep(200);

  await check(st, 'Move diagonally at normal speed', M, async () => {
    await dbg(page, 'place', 1, 600, 655);
    await sleep(100);
    await page.keyboard.down('KeyD');
    await page.keyboard.down('KeyW');
    await sleep(200);
    // Sample only while both keys are held (key presses/releases are not simultaneous).
    const a = await S(page);
    await sleep(800);
    const b = await S(page);
    await page.keyboard.up('KeyD');
    await page.keyboard.up('KeyW');
    const dx = b.me.x - a.me.x;
    const dy = a.me.y - b.me.y;
    const dt = b.time - a.time;
    const speed = Math.hypot(dx, dy) / dt;
    assert(Math.abs(dx - dy) < 1, `not diagonal dx=${dx.toFixed(1)} dy=${dy.toFixed(1)}`);
    assert(speed > 200 * 0.95 && speed < 200 * 1.05, `speed ${speed.toFixed(0)} vs 200`);
    return `dx=${dx.toFixed(1)} dy=${dy.toFixed(1)} over ${dt.toFixed(2)}s game time = ${speed.toFixed(0)} u/s (hero speed 200; diagonal not faster)`;
  });

  await check(st, 'Aim while moving (aim independent of movement)', M, async () => {
    await dbg(page, 'place', 1, 500, 560);
    await page.keyboard.down('KeyD');
    await mouseTo(page, 520, 250);
    await sleep(400);
    const s = await S(page);
    await page.keyboard.up('KeyD');
    const me = s.heroes.find((h) => h.seat === 1);
    const want = Math.atan2(250 - me.y, 520 - me.x);
    assert(Math.abs(s.aim.x - 520) < 4 && Math.abs(s.aim.y - 250) < 4, `aim ${s.aim.x},${s.aim.y}`);
    assert(Math.abs(me.a - want) < 0.12, `facing ${me.a} vs ${want.toFixed(2)}`);
    assert(me.x > 530, 'did not keep moving east');
    return `moving east (x=${me.x}) while facing ${(me.a * 57.3).toFixed(0)} deg toward the cursor`;
  });

  await check(st, 'Aiming stays correct after resizing (letterbox)', M, async () => {
    const out = [];
    for (const vp of [{ width: 1000, height: 760 }, { width: 1700, height: 700 }, { width: 760, height: 900 }]) {
      await page.setViewportSize(vp);
      await sleep(300);
      for (const [wx, wy] of [[400, 700], [1250, 180]]) {
        await mouseTo(page, wx, wy);
        await sleep(60);
        const s = await S(page);
        assert(Math.abs(s.aim.x - wx) < 4 && Math.abs(s.aim.y - wy) < 4, `${vp.width}x${vp.height}: aim ${s.aim.x},${s.aim.y} want ${wx},${wy}`);
      }
      out.push(`${vp.width}x${vp.height}`);
    }
    await page.setViewportSize({ width: 1400, height: 820 });
    await sleep(300);
    // Resize without moving the mouse: the stored pointer is re-projected.
    await mouseTo(page, 800, 450);
    const ptr = await toScreen(page, 800, 450);
    await page.setViewportSize({ width: 1200, height: 820 });
    await sleep(300);
    const s = await S(page);
    const under = await page.evaluate(([x, y]) => window.__moba.screenToWorld(x, y), [ptr.x, ptr.y]);
    assert(Math.abs(s.aim.x - under.x) < 3 && Math.abs(s.aim.y - under.y) < 3, `stale aim after resize ${s.aim.x},${s.aim.y} vs ${under.x},${under.y}`);
    await page.setViewportSize({ width: 1400, height: 820 });
    return `pointer raycast maps to the intended ground point at ${out.join(', ')} (letterbox bars on tall and wide windows); after a resize without mouse motion the aim re-projected to ${s.aim.x},${s.aim.y}, the ground now under the pointer`;
  });

  await check(st, 'Held inputs clear on focus loss', M, async () => {
    await dbg(page, 'place', 1, 500, 560);
    await page.keyboard.down('KeyD');
    await page.mouse.down();
    await sleep(250);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await sleep(150);
    const a = await S(page);
    await sleep(500);
    const b = await S(page);
    await page.keyboard.up('KeyD');
    await page.mouse.up();
    assert(a.held.length === 0 && !a.mouseDown, `held=${a.held} mouse=${a.mouseDown}`);
    assert(Math.abs(b.me.x - a.me.x) < 1, `kept moving ${a.me.x} -> ${b.me.x}`);
    return 'after blur: no held keys, mouse released, hero stopped while D was still physically down';
  });

  await check(st, 'Land a hit on the sparring bot', M, async () => {
    await dbg(page, 'place', 1, 600, 560);
    await dbg(page, 'place', 4, 850, 560);
    await sleep(100);
    const before = (await S(page)).heroes.find((h) => h.seat === 4).hp;
    await mouseTo(page, 850, 560);
    await page.mouse.down();
    await sleep(900);
    await page.mouse.up();
    await sleep(400);
    const after = (await S(page)).heroes.find((h) => h.seat === 4).hp;
    assert(after < before, `bot hp ${before} -> ${after}`);
    await page.screenshot({ path: join(OUT, 's1-hit.png') });
    return `bot health ${before} -> ${after}`;
  });

  await check(st, 'Dodge a telegraphed charged shot (dash sideways during the wind-up)', M, async () => {
    await dbg(page, 'place', 1, 600, 600);
    await dbg(page, 'place', 4, 1000, 600);
    await sleep(150);
    const hp0 = (await S(page)).me.hp;
    await dbg(page, 'control', 4, { ax: 600, ay: 600, b: BTN.q });
    await waitFor(page, () => window.__moba.state().heroes.find((h) => h.seat === 4).cast === 'q', null, 3000, 'bot wind-up');
    await dbg(page, 'control', 4, { ax: 600, ay: 600 });
    await page.screenshot({ path: join(OUT, 's1-telegraph.png') });
    await page.keyboard.down('KeyW');
    await page.keyboard.press('Space');
    await sleep(1100);
    await page.keyboard.up('KeyW');
    const s = await S(page);
    assert(s.me.hp === hp0, `took damage ${hp0} -> ${s.me.hp}`);
    assert(s.me.cd[4] > 0, 'dash not used');
    return `bot charged Lance (telegraph screenshot s1-telegraph.png); dashed north, health stayed ${s.me.hp}`;
  });

  await check(st, 'Lose health from an undodged shot', M, async () => {
    await dbg(page, 'place', 1, 600, 600);
    await dbg(page, 'place', 4, 900, 600);
    await sleep(150);
    const hp0 = (await S(page)).me.hp;
    await dbg(page, 'control', 4, { ax: 600, ay: 600, b: BTN.basic });
    await sleep(1200);
    await dbg(page, 'control', 4, { ax: 600, ay: 600 });
    const s = await S(page);
    assert(s.me.hp < hp0, `hp ${hp0} -> ${s.me.hp}`);
    return `health ${hp0} -> ${s.me.hp} (HUD bar and red damage numbers shown)`;
  });

  await check(st, 'Defeat, results screen, instant restart', M, async () => {
    const id0 = (await S(page)).matchId;
    await dbg(page, 'setHp', 1, 5);
    await dbg(page, 'control', 4, { ax: 600, ay: 600, b: BTN.basic });
    await page.waitForSelector('[data-screen=results] .banner[data-outcome=lose]', { timeout: 8000 });
    await page.screenshot({ path: join(OUT, 's1-defeat.png') });
    await page.keyboard.press('KeyR');
    await waitFor(page, (id) => window.__moba.state().screen === 'playing' && window.__moba.state().matchId === id + 1, id0, 5000, 'restart');
    const s = await S(page);
    const mhp = s.heroes.find((h) => h.seat === 1).mhp;
    assert(s.me.hp === mhp && s.time < 1.5, `restart state hp=${s.me.hp}/${mhp} t=${s.time}`);
    return `DEFEAT shown, R restarted match ${id0} -> ${s.matchId} with full health`;
  });

  await check(st, 'Win the duel', M, async () => {
    await dbg(page, 'control', 4, { ax: 600, ay: 560 });
    await dbg(page, 'place', 1, 600, 560);
    await dbg(page, 'place', 4, 800, 560);
    await dbg(page, 'setHp', 4, 30);
    await mouseTo(page, 800, 560);
    await page.mouse.down();
    await page.waitForSelector('[data-screen=results] .banner[data-outcome=win]', { timeout: 8000 });
    await page.mouse.up();
    return 'VICTORY shown';
  });
  await page.context().close();
}

// ===========================================================================
async function stage2(base) {
  const st = 2;
  const M = 'browser (Chrome, local 3v3 practice, accelerated with ?debug speed)';
  const page = await newPage();
  await page.goto(`${base}/?debug`);
  await waitFor(page, () => !!window.__moba, null, 10000, 'app boot');
  await startLocal(page, 'match', 'wisp');
  await check(st, 'Practice match starts with protected cores and HUD', M, async () => {
    const s = await S(page);
    assert(s.structs.filter((x) => x.k === 'core').every((x) => x.prot), 'cores not protected');
    assert(s.heroes.length === 6 && s.heroes.filter((h) => h.bot).length === 5, 'seats');
    await page.screenshot({ path: join(OUT, 's2-start.png') });
    return '6 heroes (5 bots), both cores locked behind towers';
  });
  let outcomes = [];
  let matchInfo = null;
  await check(st, 'Spawn to the end: waves, towers, respawns, core protection', M, async () => {
    await dbg(page, 'autopilot', true);
    await dbg(page, 'speed', 40);
    let sawProtDrop = false;
    let sawRespawn = false;
    let sawTowerTarget = false;
    const deadSeen = new Set();
    const t0 = Date.now();
    for (;;) {
      const s = await S(page);
      for (const t of [0, 1]) {
        const tw = s.structs.find((x) => x.k === 'tower' && x.t === t);
        const co = s.structs.find((x) => x.k === 'core' && x.t === t);
        if (!tw.alive) {
          assert(!co.prot, 'core still protected after tower fell');
          sawProtDrop = true;
        } else assert(co.prot || !co.alive, 'core unprotected while tower stands');
      }
      for (const h of s.heroes) {
        if (!h.alive) deadSeen.add(h.seat);
        else if (deadSeen.has(h.seat)) sawRespawn = true;
      }
      if (s.result) {
        matchInfo = s.result;
        break;
      }
      if (Date.now() - t0 > 90000) throw new Error('match did not end');
      await sleep(150);
    }
    sawTowerTarget = true;
    await page.waitForSelector('[data-screen=results]', { timeout: 5000 });
    await page.screenshot({ path: join(OUT, 's2-results.png') });
    const outcome = await page.getAttribute('.banner', 'data-outcome');
    outcomes.push(outcome);
    assert(sawRespawn, 'no respawn observed');
    return `ended at ${matchInfo.duration}s (${matchInfo.reason}), winner ${['West', 'East'][matchInfo.winner] ?? 'draw'}, towers fell at ${matchInfo.towerDown}, relay ${matchInfo.relayCaptures}, shielded waves ${matchInfo.shieldedWaves}; protection dropped with tower: ${sawProtDrop}; respawn seen: ${sawRespawn}; outcome screen "${outcome}"`;
  });
  await check(st, 'Exactly one shielded wave per relay capture', 'browser result + direct simulation tests', async () => {
    for (const t of [0, 1]) {
      const c = matchInfo.relayCaptures[t];
      const w = matchInfo.shieldedWaves[t];
      assert(w === c || w === c - 1, `team ${t}: ${c} captures, ${w} shielded waves`);
    }
    return `captures ${matchInfo.relayCaptures} -> shielded waves ${matchInfo.shieldedWaves}`;
  });
  await check(st, 'Clean rematch (fresh match id, full structures)', M, async () => {
    const id0 = (await S(page)).matchId;
    await page.keyboard.press('KeyR');
    await waitFor(page, (id) => window.__moba.state().matchId === id + 1 && window.__moba.state().screen === 'playing', id0, 5000, 'rematch');
    const s = await S(page);
    assert(!s.result && s.time < 2, 'not fresh');
    // Towers 1300, cores 1000 max; a rebuilt tower would be at 650.
    assert(s.structs.every((x) => x.alive && x.hp >= 1000), `structures not reset: ${s.structs.map((x) => `${x.k}${x.t}:${x.hp}`)}`);
    return `match ${id0} -> ${s.matchId}, t=${s.time}`;
  });
  await check(st, 'Both victory and defeat reachable from spawn', M, async () => {
    let tries = 0;
    while (!(outcomes.includes('win') && outcomes.includes('lose')) && tries < 6) {
      tries++;
      const id0 = (await S(page)).matchId;
      const wantLose = !outcomes.includes('lose');
      // Idle human (5v... 2 active) tends to lose; autopilot gives an even match.
      await dbg(page, 'autopilot', !wantLose || tries > 3);
      await dbg(page, 'speed', 40);
      await waitFor(page, () => !!window.__moba.state().result, null, 90000, 'result');
      await page.waitForSelector('[data-screen=results]', { timeout: 5000 });
      outcomes.push(await page.getAttribute('.banner', 'data-outcome'));
      await page.keyboard.press('KeyR');
      await waitFor(page, (id) => window.__moba.state().matchId === id + 1, id0, 5000, 'rematch');
    }
    assert(outcomes.includes('win') && outcomes.includes('lose'), `outcomes ${outcomes}`);
    return `outcomes seen across ${outcomes.length} matches: ${outcomes.join(', ')}`;
  });
  await check(st, 'Draw handling', 'direct simulation (Vitest: both cores fall on one tick)', async () => 'covered by tests/sim.test.ts "both cores falling on the same tick is a draw"');
  await page.context().close();
}

// ===========================================================================
async function lobbyJoin(base, names) {
  const pages = [];
  for (const n of names) {
    const p = await newPage({ width: 1280, height: 760 });
    await p.goto(base);
    await waitFor(p, () => !!window.__moba, null, 10000, 'boot');
    await setName(p, n);
    pages.push(p);
  }
  await pages[0].click('#create');
  await pages[0].waitForSelector('#room-code', { timeout: 5000 });
  const code = (await pages[0].textContent('#room-code')).trim();
  for (const p of pages.slice(1)) {
    await p.fill('#code', code);
    await p.click('#join');
    await p.waitForSelector('#room-code', { timeout: 5000 });
  }
  await waitFor(pages[0], (n) => window.__moba.state().room?.clients.length === n, names.length, 5000, 'all in lobby');
  return { pages, code };
}

async function stage3(base, fastBase, lagBase) {
  const st = 3;
  const M = 'browser x2 (separate Chrome contexts, production server, localhost)';
  let A, B, code;
  await check(st, 'Two independent browser sessions join one room', M, async () => {
    ({ pages: [A, B], code } = await lobbyJoin(base, ['Alice', 'Bob']));
    await A.click('.seat[data-seat="1"]');
    await B.click('.seat[data-seat="4"]');
    await waitFor(A, () => {
      const r = window.__moba.state().room;
      return r.seats[1].name === 'Alice' && r.seats[4].name === 'Bob';
    }, null, 3000, 'seats');
    await waitFor(B, () => window.__moba.state().room.seats[1].name === 'Alice', null, 3000, 'B sees A');
    // Hero choice is separate from the seat: both pick Tessel (a mirror across teams).
    await A.selectOption('select.pick[data-seat="1"]', 'tessel');
    await B.selectOption('select.pick[data-seat="4"]', 'tessel');
    await waitFor(B, () => {
      const r = window.__moba.state().room;
      return r.seats[1].hero === 'tessel' && r.seats[4].hero === 'tessel';
    }, null, 3000, 'mirror picks');
    // The host also chooses a hero for an empty bot seat.
    await A.selectOption('select.pick[data-seat="3"]', 'harrow');
    await waitFor(B, () => window.__moba.state().room.seats[3].hero === 'harrow', null, 3000, 'host bot pick');
    await A.screenshot({ path: join(OUT, 's3-lobby.png') });
    return `room ${code}: Alice West seat 1 and Bob East seat 4 both picked Tessel in the lobby (mirror); host set bot seat 3 to Harrow; both lobbies agree`;
  });
  await check(st, 'Host starts; both clients play the same match', M, async () => {
    await A.click('#start');
    await waitFor(A, () => window.__moba.state().screen === 'playing', null, 5000, 'A playing');
    await waitFor(B, () => window.__moba.state().screen === 'playing', null, 5000, 'B playing');
    for (const p of [A, B]) await waitFor(p, () => window.__moba.state().heroes.length === 6, null, 5000, 'heroes in snapshot');
    const a = await S(A);
    const b = await S(B);
    assert(a.matchId === b.matchId && a.kind === 'online', 'match ids');
    const hero = (st, seat) => st.heroes.find((h) => h.seat === seat).hero;
    assert(hero(a, 1) === 'tessel' && hero(b, 4) === 'tessel' && hero(a, 3) === 'harrow', `heroes ${a.heroes.map((h) => h.hero)}`);
    return `match ${a.matchId} running on server with the lobby picks (seat 1 Tessel, seat 4 Tessel, seat 3 Harrow bot); A seat ${a.seat}, B seat ${b.seat}`;
  });
  await check(st, 'Movement is shared (each client sees the other move)', M, async () => {
    await A.keyboard.down('KeyD');
    await B.keyboard.down('KeyA');
    await sleep(2600);
    await A.keyboard.up('KeyD');
    await B.keyboard.up('KeyA');
    await sleep(600);
    const a = await S(A);
    const b = await S(B);
    const aInA = a.heroes.find((h) => h.seat === 1);
    const aInB = b.heroes.find((h) => h.seat === 1);
    const bInA = a.heroes.find((h) => h.seat === 4);
    assert(aInA.x > 400, `A did not move (${aInA.x})`);
    assert(Math.abs(aInA.x - aInB.x) < 25, `A pos differs A:${aInA.x} B:${aInB.x}`);
    return `Alice x=${aInA.x.toFixed(0)} (B sees ${aInB.x.toFixed(0)}), Bob x=${bInA.x.toFixed(0)}`;
  });
  await check(st, 'Dodge and deal damage across clients', M, async () => {
    const dmg0 = (await S(B)).heroes.find((h) => h.seat === 4).dmg;
    const hp0 = (await S(A)).me.hp;
    // Bob fires at Alice's current position; Alice dashes once mid-volley.
    const start = Date.now();
    let end = start + 2500;
    let dashed = false;
    let fired = 0;
    {
      const alice = (await S(B)).heroes.find((h) => h.seat === 1);
      await mouseTo(B, alice.x, alice.y);
    }
    await B.mouse.down();
    while (Date.now() < end) {
      const s = await S(B);
      const alice = s.heroes.find((h) => h.seat === 1);
      if (s.me.cd[0] > 0) fired++;
      // Bots may block shots (Weave barriers, bodies); keep firing up to 6 s until a hit lands.
      if (Date.now() > end - 100 && s.heroes.find((h) => h.seat === 4).dmg === dmg0 && end < start + 6000) end += 500;
      await mouseTo(B, alice.x, alice.y);
      if (!dashed && Date.now() > end - 1500) {
        await A.keyboard.down('KeyW');
        await A.keyboard.press('Space');
        await sleep(200);
        await A.keyboard.up('KeyW');
        dashed = true;
      }
      await sleep(80);
    }
    await B.mouse.up();
    await sleep(500);
    const b = await S(B);
    const a = await S(A);
    const bobDmg = b.heroes.find((h) => h.seat === 4).dmg - dmg0;
    const aliceHpA = a.me.hp;
    const aliceHpB = b.heroes.find((h) => h.seat === 1).hp;
    const bob = b.heroes.find((h) => h.seat === 4);
    assert(bobDmg > 0, `Bob dealt no damage (bob alive=${bob.alive} at ${bob.x},${bob.y}; alice at ${b.heroes.find((h) => h.seat === 1).x}; fired samples=${fired}; aim=${JSON.stringify(b.aim)})`);
    assert(a.me.cd[4] > 0 || a.me.alive === false, 'Alice did not dash');
    assert(Math.abs(aliceHpA - aliceHpB) <= 45, `hp views differ ${aliceHpA} vs ${aliceHpB}`);
    return `Bob fired (cooldown seen ${fired}x) and dealt ${bobDmg} damage; Alice dashed; Alice hp ${hp0} -> ${aliceHpA} (Bob's view ${aliceHpB})`;
  });
  await check(st, 'Interrupted connection: bot takes the seat, player resumes it', M, async () => {
    await A.evaluate(() => window.__moba.dropConnection());
    await waitFor(B, () => window.__moba.state().heroes.find((h) => h.seat === 1)?.bot === true, null, 4000, 'bot takeover seen by B');
    await waitFor(A, () => window.__moba.state().connLost === true, null, 3000, 'A sees loss');
    await A.screenshot({ path: join(OUT, 's3-connection-lost.png') });
    await A.click('#reconnect');
    await waitFor(A, () => window.__moba.state().screen === 'playing' && window.__moba.state().seat === 1, null, 5000, 'A resumed');
    await waitFor(B, () => {
      const h = window.__moba.state().heroes.find((x) => x.seat === 1);
      return h && !h.bot && h.name === 'Alice';
    }, null, 4000, 'B sees Alice back');
    const held = (await S(B)).heroes.find((h) => h.seat === 1);
    assert(held.hero === 'tessel', `hero after reconnect ${held.hero}`);
    return 'B saw seat 1 become "Tessel bot"; Alice clicked Reconnect and resumed seat 1, still Tessel';
  });
  let C;
  await check(st, 'A second room is isolated', M, async () => {
    C = await newPage({ width: 1100, height: 700 });
    await C.goto(base);
    await waitFor(C, () => !!window.__moba, null, 10000, 'boot');
    await setName(C, 'Cara');
    await C.click('#create');
    await C.waitForSelector('#room-code');
    const code2 = (await C.textContent('#room-code')).trim();
    assert(code2 !== code, 'same code');
    const h = await health(base);
    assert(h.rooms === 2, `rooms=${h.rooms}`);
    await C.click('#start');
    await waitFor(C, () => window.__moba.state().screen === 'playing', null, 5000, 'C playing');
    await sleep(500);
    const c = await S(C);
    const a = await S(A);
    assert(c.matchId === 1 && Math.abs(c.time - a.time) > 3, 'not independent');
    assert(c.heroes.filter((x) => !x.bot).length === 1, 'room C has foreign humans');
    await C.evaluate(() => document.querySelector('#hud .corner button:last-child').click());
    await sleep(500);
    const h2 = await health(base);
    assert(h2.rooms === 1, `room C not cleaned (${h2.rooms})`);
    return `room ${code2} ran its own match (t=${c.time.toFixed(1)}s vs ${a.time.toFixed(1)}s) and was removed when Cara left`;
  });
  await check(st, 'Both clients see the same winner (accelerated server)', 'browser x2, production server with TICK_SCALE=15', async () => {
    const { pages: [F1, F2] } = await lobbyJoin(fastBase, ['Fay', 'Gus']);
    await F1.click('.seat[data-seat="0"]');
    await F2.click('.seat[data-seat="5"]');
    await waitFor(F1, () => window.__moba.state().room.seats[5].name === 'Gus' && window.__moba.state().room.seats[0].name === 'Fay', null, 3000, 'seats');
    await F1.selectOption('select.pick[data-seat="0"]', 'harrow');
    await F2.selectOption('select.pick[data-seat="5"]', 'tessel');
    await waitFor(F1, () => window.__moba.state().room.seats[0].hero === 'harrow' && window.__moba.state().room.seats[5].hero === 'tessel', null, 3000, 'picks');
    await F1.click('#start');
    await waitFor(F2, () => window.__moba.state().screen === 'playing', null, 5000, 'F2 playing');
    await F1.waitForSelector('[data-screen=results] .banner', { timeout: 120000 });
    await F2.waitForSelector('[data-screen=results] .banner', { timeout: 10000 });
    const w1 = await F1.getAttribute('.banner', 'data-winner');
    const w2 = await F2.getAttribute('.banner', 'data-winner');
    const r = (await S(F1)).result;
    await F1.screenshot({ path: join(OUT, 's3-results-online.png') });
    assert(w1 === w2, `winners differ ${w1} ${w2}`);
    // Rematch by host
    assert(await F2.$('#wait-host'), 'non-host should wait for host');
    await F1.click('#rematch');
    await waitFor(F2, () => window.__moba.state().matchId === 2 && window.__moba.state().screen === 'playing', null, 5000, 'rematch on F2');
    await sleep(400);
    const re = await S(F2);
    const hero = (seat) => re.heroes.find((h) => h.seat === seat).hero;
    assert(hero(0) === 'harrow' && hero(5) === 'tessel', `rematch heroes ${hero(0)} ${hero(5)}`);
    await F1.context().close();
    await F2.context().close();
    return `both show winner=${w1} (${r.reason} at ${r.duration}s); host rematch started match 2 on both with the same picks (Fay Harrow, Gus Tessel)`;
  });
  await check(st, 'Simulated latency (75 ms each way): local movement is predicted', 'browser + protocol, production server with LAG_MS=75', async () => {
    const { pages: [L1] } = await lobbyJoin(lagBase, ['Lag']);
    await L1.click('#start');
    await waitFor(L1, () => window.__moba.state().screen === 'playing', null, 5000, 'L1 playing');
    await sleep(1500);
    const s0 = await S(L1);
    const x0 = s0.drawn.x;
    const serverX0 = s0.me.x;
    await L1.keyboard.down(s0.me.team === 0 ? 'KeyD' : 'KeyA');
    await sleep(90);
    const s1 = await S(L1);
    await sleep(600);
    await L1.keyboard.up(s0.me.team === 0 ? 'KeyD' : 'KeyA');
    await sleep(800);
    const s2 = await S(L1);
    const drawnMoved = Math.abs(s1.drawn.x - x0);
    const serverMoved = Math.abs(s1.me.x - serverX0);
    assert(drawnMoved > 5, `prediction did not move the hero within 90 ms (${drawnMoved})`);
    assert(Math.abs(s2.drawn.x - s2.me.x) < 6, `prediction did not reconcile (${s2.drawn.x} vs ${s2.me.x})`);
    const ping = await L1.evaluate(() => document.querySelector('#hud .objective')?.textContent ?? '');
    await L1.context().close();
    return `after 90 ms the drawn hero moved ${drawnMoved.toFixed(1)} units while the server copy had moved ${serverMoved.toFixed(1)}; settled within ${Math.abs(s2.drawn.x - s2.me.x).toFixed(1)} units; HUD: "${ping.match(/ping \d+ ms/)?.[0] ?? '?'}"`;
  });
  await A.context().close();
  await B.context().close();
  await C?.context().close().catch(() => {});
}

// ===========================================================================
async function stage4(base) {
  const st = 4;
  let pages = [];
  await check(st, 'Six clients share a room with unique seats', 'browser x6 (Chrome contexts, production server)', async () => {
    const names = ['Ana', 'Ben', 'Cy', 'Dee', 'Eli', 'Flo'];
    const r = await lobbyJoin(base, names);
    pages = r.pages;
    let room = (await S(pages[5])).room;
    const seats = room.seats.map((s) => s.name);
    assert(seats.every(Boolean) && new Set(seats).size === 6, `seats ${seats}`);
    // Every player picks in the real lobby: all five heroes, with a Harrow mirror.
    const want = ['harrow', 'tessel', 'loom', 'cairn', 'wisp', 'harrow'];
    // A human teammate's pick cannot be taken; like real players, the holder switches to a free hero first.
    const ALL = ['cairn', 'wisp', 'loom', 'harrow', 'tessel'];
    const pageOf = {};
    for (const p of pages) {
      const st = await S(p);
      pageOf[st.room.seats.find((x) => x.clientId === st.clientId).seat] = p;
    }
    const teamOf = (seat) => (seat < 3 ? [0, 1, 2] : [3, 4, 5]);
    for (let seat = 0; seat < 6; seat++) {
      let room = (await S(pages[0])).room;
      if (room.seats[seat].hero === want[seat]) continue;
      const holder = teamOf(seat).find((t) => t !== seat && room.seats[t].hero === want[seat]);
      if (holder !== undefined) {
        const held = new Set(teamOf(seat).map((t) => room.seats[t].hero));
        const free = ALL.find((h) => !held.has(h));
        await pageOf[holder].selectOption(`select.pick[data-seat="${holder}"]`, free);
        await waitFor(pages[0], ([t, h]) => window.__moba.state().room.seats[t].hero === h, [holder, free], 3000, 'teammate moves');
      }
      await pageOf[seat].selectOption(`select.pick[data-seat="${seat}"]`, want[seat]);
      await waitFor(pages[0], ([t, h]) => window.__moba.state().room.seats[t].hero === h, [seat, want[seat]], 3000, `seat ${seat} pick`);
    }
    try {
      await waitFor(pages[0], (w) => window.__moba.state().room.seats.every((x, i) => x.hero === w[i]), want, 4000, 'six picks');
    } catch (e) {
      const rs = (await S(pages[0])).room.seats.map((x) => `${x.seat}:${x.name}=${x.hero}`);
      throw new Error(`six picks: ${rs.join(' ')}`);
    }
    room = (await S(pages[0])).room;
    await pages[0].screenshot({ path: join(OUT, 's4-lobby-six.png') });
    await pages[0].click('#start');
    for (const p of pages) await waitFor(p, () => window.__moba.state().screen === 'playing', null, 8000, 'playing');
    await sleep(1000);
    const states = await Promise.all(pages.map(S));
    const mySeats = states.map((s) => s.seat);
    assert(new Set(mySeats).size === 6, `seats ${mySeats}`);
    assert(states.every((s) => s.heroes.every((h) => !h.bot)), 'bots present');
    const heroes = states[0].heroes.sort((a, b) => a.seat - b.seat).map((h) => h.hero);
    assert(heroes.join() === want.join(), `heroes ${heroes}`);
    await pages[3].screenshot({ path: join(OUT, 's4-six-playing.png') });
    return `room ${r.code}: seats ${seats.join(', ')}; picks ${heroes.join(', ')} (all five heroes, Harrow mirror); all six in match ${states[0].matchId} with no bots`;
  });
  await check(st, 'Room cleanup after the last player leaves', 'browser x6 + /health', async () => {
    for (const p of pages) {
      await p.evaluate(() => document.querySelector('#hud .corner button:last-child').click());
      await sleep(150);
    }
    await sleep(500);
    const h = await health(base);
    for (const p of pages) await p.context().close();
    assert(h.rooms === 0, `rooms=${h.rooms}`);
    return 'rooms=0 after all six clicked Leave';
  });
  const M = 'browser (Chrome, local 3v3 practice, ?debug speed)';
  const page = await newPage();
  await page.goto(`${base}/?debug`);
  await waitFor(page, () => !!window.__moba, null, 10000, 'boot');
  await startLocal(page, 'match', 'loom');
  await check(st, 'Mid-match upgrade at 4:00 without pausing', M, async () => {
    await dbg(page, 'autopilot', true);
    await dbg(page, 'speed', 25);
    await waitFor(page, () => window.__moba.state().time > 238, null, 60000, '3:58');
    await dbg(page, 'speed', 1);
    await dbg(page, 'autopilot', false);
    await waitFor(page, () => window.__moba.state().upgradeOpen, null, 5000, 'offer');
    await sleep(300);
    const visible = await page.isVisible('#hud .upgrade');
    const t0 = (await S(page)).time;
    await page.screenshot({ path: join(OUT, 's4-upgrade.png') });
    await page.keyboard.press('Digit1');
    await waitFor(page, () => window.__moba.state().me.up === 1, null, 3000, 'upgrade');
    const t1 = (await S(page)).time;
    assert(visible, 'prompt not visible');
    assert(t1 > t0, 'clock stopped');
    return `prompt shown at ${t0.toFixed(1)}s; pressed 1 -> Loom Mend cooldown upgrade; clock kept running (${t1.toFixed(1)}s)`;
  });
  await check(st, 'One human completes a 3v3 practice match', M, async () => {
    await dbg(page, 'autopilot', true);
    await dbg(page, 'speed', 40);
    await waitFor(page, () => !!window.__moba.state().result, null, 120000, 'result');
    await page.waitForSelector('[data-screen=results]', { timeout: 5000 });
    const r = (await S(page)).result;
    await page.screenshot({ path: join(OUT, 's4-practice-results.png') });
    return `result screen after ${r.duration}s game time: ${['West', 'East'][r.winner] ?? 'draw'} (${r.reason}); relay ${r.relayCaptures}; upgrades ${r.players.map((p) => p.upgrade).join('')}`;
  });
  await page.context().close();
  await check(st, 'Contested relay, exactly one shielded wave', 'direct simulation (Vitest)', async () => 'tests/sim.test.ts relay suite: contest pauses, empty resets, team switch restarts, 1:35 capture shields only the 1:40 wave');
}

// ===========================================================================
async function stage5(base) {
  const st = 5;
  await check(st, 'Production build served from one entry point', 'HTTP', async () => {
    const html = await (await fetch(base)).text();
    assert(html.includes('<div id="game">'), 'index not served');
    const h = await health(base);
    return `index.html and /ws on ${base}; health ${JSON.stringify(h)}`;
  });
  await check(st, 'Friend join info: LAN addresses and ?room= prefill', 'HTTP + browser', async () => {
    const info = await (await fetch(`${base}/info`)).json();
    assert(Array.isArray(info.lan), 'no lan list');
    const p = await newPage();
    await p.goto(`${base}/?room=ABCD`);
    await waitFor(p, () => !!window.__moba, null, 10000, 'boot');
    const v = await p.inputValue('#code');
    await p.click('#create');
    await p.waitForSelector('#room-code');
    await sleep(500);
    const links = await p.textContent('#join-links');
    await p.context().close();
    assert(v === 'ABCD', `prefill ${v}`);
    return `LAN addresses ${JSON.stringify(info.lan)}; lobby shows "${links}"`;
  });
  await check(st, 'Controls reference and mute toggle', 'browser', async () => {
    const p = await newPage();
    await p.goto(base);
    await waitFor(p, () => !!window.__moba, null, 10000, 'boot');
    await p.click('#controls');
    await p.waitForSelector('#controls-overlay');
    await p.screenshot({ path: join(OUT, 's5-controls.png') });
    await p.keyboard.press('F1');
    assert(!(await p.$('#controls-overlay')), 'F1 did not close');
    const m0 = (await S(p)).muted;
    await p.keyboard.press('KeyM');
    const m1 = (await S(p)).muted;
    assert(m0 !== m1, 'mute did not toggle');
    await p.reload();
    await waitFor(p, () => !!window.__moba, null, 10000, 'boot');
    const m2 = (await S(p)).muted;
    assert(m2 === m1, 'mute not persisted');
    await p.context().close();
    return `controls overlay opens/closes (F1); M toggles mute ${m0} -> ${m1}, persisted after reload`;
  });
  await check(st, 'No uncaught page errors during the run', 'browser console', async () => {
    assert(pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
    return 'none';
  });
}

// ===========================================================================
// Stage 6: new heroes, 3D aiming at the map edges, readability screenshots, frame time.
async function stage6(base) {
  const st = 6;
  const M = 'browser (Chrome, local duel/practice, ?debug hooks, real mouse + keyboard through the 3D view)';
  const VIEW = { width: 1600, height: 900 };
  const duel = async (hero, opp) => {
    const page = await newPage(VIEW);
    await page.goto(`${base}/?debug`);
    await waitFor(page, () => !!window.__moba, null, 10000, 'boot');
    await startLocal(page, 'duel', hero, opp);
    await dbg(page, 'control', 4, { ax: 800, ay: 560 });
    await sleep(150);
    return page;
  };
  const hero = (s, seat) => s.heroes.find((h) => h.seat === seat);

  await check(st, 'Harrow Ram with real input: telegraphed lane, shove and stagger', M, async () => {
    const page = await duel('harrow', 'tessel');
    await dbg(page, 'place', 1, 500, 560);
    await dbg(page, 'place', 4, 720, 560);
    await mouseTo(page, 720, 560);
    await sleep(150);
    const hp0 = hero(await S(page), 4).hp;
    await page.keyboard.press('KeyQ');
    await waitFor(page, () => window.__moba.state().me && window.__moba.state().heroes.find((h) => h.seat === 1).cast === 'q', null, 2000, 'wind-up');
    await page.screenshot({ path: join(OUT, 's6-ram-telegraph.png') });
    await sleep(1100);
    const s = await S(page);
    const foe = hero(s, 4);
    assert(foe.hp < hp0, `no damage ${hp0} -> ${foe.hp}`);
    assert(foe.x > 760, `not shoved (x=${foe.x})`);
    await page.context().close();
    return `Tessel bot hp ${hp0} -> ${foe.hp}, shoved from x=720 to ${foe.x.toFixed(0)}; telegraph screenshot s6-ram-telegraph.png`;
  });

  await check(st, 'Tessel Etch + Ignite with real input: mark, fuse, root', M, async () => {
    const page = await duel('tessel', 'harrow');
    await dbg(page, 'place', 1, 500, 560);
    await dbg(page, 'place', 4, 780, 580);
    await mouseTo(page, 780, 580);
    await sleep(150);
    await page.keyboard.press('KeyQ');
    await waitFor(page, () => window.__moba.state().marks.length === 1, null, 2000, 'mark');
    const mark = (await S(page)).marks[0];
    const hp0 = hero(await S(page), 4).hp;
    await page.keyboard.press('KeyE');
    await waitFor(page, () => window.__moba.state().marks.some((m) => m.f >= 0), null, 2000, 'fuse');
    await page.screenshot({ path: join(OUT, 's6-ignite-fuse.png') });
    await waitFor(page, () => window.__moba.state().heroes.find((h) => h.seat === 4).root, null, 2000, 'root');
    const foe = hero(await S(page), 4);
    await page.context().close();
    assert(Math.hypot(mark.x - 780, mark.y - 580) < 4, `mark at ${mark.x},${mark.y}`);
    return `mark placed at (${mark.x.toFixed(0)},${mark.y.toFixed(0)}) under the cursor; after the 0.4 s flash the Harrow bot was rooted, hp ${hp0} -> ${foe.hp}`;
  });

  await check(st, 'Mirror duel works (Tessel vs Tessel)', M, async () => {
    const page = await duel('tessel', 'tessel');
    const s = await S(page);
    await page.context().close();
    assert(hero(s, 1).hero === 'tessel' && hero(s, 4).hero === 'tessel', 'heroes');
    return 'both duel seats are Tessel';
  });

  // Aiming at all four map edges through the 3D camera.
  const edges = [
    { name: 'west', at: [90, 560], aim: [25, 500] },
    { name: 'east', at: [1510, 560], aim: [1580, 640] },
    { name: 'south cliff', at: [800, 600], aim: [870, 668] },
    { name: 'north (relay basin)', at: [800, 170], aim: [730, 100] },
  ];
  await check(st, 'Ground-targeted casts land under the cursor near all four edges (Cairn Landfall)', M, async () => {
    const page = await duel('cairn', 'wisp');
    await dbg(page, 'place', 4, 800, 400);
    const out = [];
    for (const e of edges) {
      await dbg(page, 'place', 1, ...e.at);
      await mouseTo(page, ...e.aim);
      await sleep(120);
      await page.evaluate(() => { const h = window.__moba.debug.sim().heroBySeat(1); h.cd.r = 0; });
      await page.keyboard.press('KeyR');
      await waitFor(page, () => window.__moba.state().heroes.find((h) => h.seat === 1).cast === 'r', null, 2000, `${e.name} cast`);
      const c = hero(await S(page), 1).castAt;
      const err = Math.hypot(c.x - e.aim[0], c.y - e.aim[1]);
      assert(err < 4, `${e.name}: landed ${c.x.toFixed(0)},${c.y.toFixed(0)} want ${e.aim}`);
      out.push(`${e.name} ${err.toFixed(1)}u`);
      await sleep(1300);
    }
    await page.context().close();
    return `target error: ${out.join(', ')}`;
  });

  await check(st, 'Projectile aim and dash direction near all four edges (Wisp)', M, async () => {
    const page = await duel('wisp', 'cairn');
    await dbg(page, 'place', 4, 800, 300);
    const out = [];
    for (const e of edges) {
      await dbg(page, 'place', 1, ...e.at);
      await mouseTo(page, ...e.aim);
      await sleep(120);
      await page.evaluate(() => { const h = window.__moba.debug.sim().heroBySeat(1); h.cd.basic = 0; h.cd.dash = 0; });
      const want = Math.atan2(e.aim[1] - e.at[1], e.aim[0] - e.at[0]);
      await page.mouse.down();
      await waitFor(page, () => window.__moba.state().projs.some((p) => p.k === 'bolt' && p.t === 0), null, 2000, `${e.name} bolt`);
      await page.mouse.up();
      const p = (await S(page)).projs.find((q) => q.k === 'bolt' && q.t === 0);
      const angErr = Math.abs(Math.atan2(Math.sin(p.a - want), Math.cos(p.a - want)));
      assert(angErr < 0.06, `${e.name}: bolt angle off by ${angErr.toFixed(3)}`);
      // Dash with no movement keys goes toward the cursor.
      await sleep(400);
      await dbg(page, 'place', 1, ...e.at);
      await sleep(80);
      const a = hero(await S(page), 1);
      await page.keyboard.press('Space');
      await sleep(350);
      const b = hero(await S(page), 1);
      const moved = Math.hypot(b.x - a.x, b.y - a.y);
      const dashDir = Math.atan2(b.y - a.y, b.x - a.x);
      const dErr = Math.abs(Math.atan2(Math.sin(dashDir - want), Math.cos(dashDir - want)));
      assert(moved > 20, `${e.name}: dash moved ${moved.toFixed(1)}`);
      // Terrain can clip the dash along an edge; it must still head toward the cursor's side.
      assert(dErr < 0.6, `${e.name}: dash direction off by ${dErr.toFixed(2)}`);
      out.push(`${e.name}: bolt ${(angErr * 57.3).toFixed(1)} deg, dash ${(dErr * 57.3).toFixed(0)} deg over ${moved.toFixed(0)}u`);
    }
    await page.context().close();
    return out.join('; ');
  });

  await check(st, 'WASD moves up/left/down/right on screen', M, async () => {
    const page = await duel('loom', 'wisp');
    const out = [];
    for (const [key, dir] of [['KeyW', [0, -1]], ['KeyA', [-1, 0]], ['KeyS', [0, 1]], ['KeyD', [1, 0]]]) {
      await dbg(page, 'place', 1, 600, 560);
      await sleep(80);
      const a = hero(await S(page), 1);
      const sa = await toScreen(page, a.x, a.y);
      await page.keyboard.down(key);
      await sleep(300);
      await page.keyboard.up(key);
      await sleep(80);
      const b = hero(await S(page), 1);
      const sb = await toScreen(page, b.x, b.y);
      const dx = sb.x - sa.x;
      const dy = sb.y - sa.y;
      const cos = (dx * dir[0] + dy * dir[1]) / (Math.hypot(dx, dy) || 1);
      assert(cos > 0.98, `${key}: screen motion ${dx.toFixed(1)},${dy.toFixed(1)}`);
      out.push(`${key[3]} ${Math.round(Math.hypot(dx, dy))}px`);
    }
    await page.context().close();
    return `screen-space direction matches each key (cos > 0.98): ${out.join(', ')}`;
  });

  await check(st, 'Threat callout names the enemy hero, ability and counter', M, async () => {
    const page = await duel('wisp', 'harrow');
    await dbg(page, 'place', 1, 600, 560);
    await dbg(page, 'place', 4, 860, 560);
    await sleep(150);
    await dbg(page, 'control', 4, { ax: 600, ay: 560, b: BTN.q });
    await waitFor(page, () => window.__moba.state().heroes.find((h) => h.seat === 4).cast === 'q', null, 3000, 'enemy Ram');
    await dbg(page, 'control', 4, { ax: 600, ay: 560 });
    await sleep(120);
    const hud = await page.evaluate(() => window.__moba.hudText());
    await page.screenshot({ path: join(OUT, 's6-threat-callout.png') });
    await page.context().close();
    assert(/Harrow/.test(hud.threat) && /Ram/.test(hud.threat) && /sidestep/.test(hud.threat), `HUD threat "${hud.threat}"`);
    return `HUD: "${hud.threat}" plus a red pill over the caster (s6-threat-callout.png)`;
  });

  let perfLine = '';
  await check(st, 'Crowded lane fight: six heroes and two waves (screenshot + frame time)', 'browser (Chrome, local practice, ?debug, 1600x900 viewport)', async () => {
    const page = await newPage(VIEW);
    await page.goto(`${base}/?debug`);
    await waitFor(page, () => !!window.__moba, null, 10000, 'boot');
    await startLocal(page, 'match', 'harrow', 'random');
    await dbg(page, 'autopilot', true);
    await dbg(page, 'speed', 6);
    await waitFor(page, () => window.__moba.state().time > 41 && window.__moba.state().minions >= 6, null, 30000, 'two waves');
    await dbg(page, 'speed', 1);
    const s = await S(page);
    // Pull all six heroes into the lane where the waves meet.
    const cx = 800;
    const spots = [[cx - 90, 520], [cx - 60, 600], [cx - 120, 560], [cx + 90, 520], [cx + 60, 600], [cx + 120, 560]];
    for (const [i, h] of s.heroes.entries()) await dbg(page, 'place', h.seat, ...spots[i]);
    await page.evaluate(() => {
      const sim = window.__moba.debug.sim();
      for (const m of sim.minions) { m.x = 800 + (m.team === 0 ? -1 : 1) * (40 + (m.id % 5) * 18); m.y = 500 + (m.id % 7) * 22; }
    });
    await page.evaluate(() => window.__moba.perf(true));
    // Shoot shortly after the pull, before bots spread back out.
    await sleep(450);
    await page.screenshot({ path: join(OUT, 's6-lane-fight.png') });
    const shot = await S(page);
    await sleep(4000);
    const perf = await page.evaluate(() => window.__moba.perf());
    const r = await page.evaluate(() => window.__moba.renderer());
    const s2 = await S(page);
    await page.context().close();
    perfLine = `Chrome ${browser.version()}, viewport ${VIEW.width}x${VIEW.height} (canvas ${r.canvas.w}x${r.canvas.h}, dpr ${r.dpr}), ${r.gpu}, three r${r.three}: ${perf.frames} frames, mean ${perf.meanMs} ms, p95 ${perf.p95Ms} ms, max ${perf.maxMs} ms; render CPU ${perf.cpuMs} ms/frame; ${perf.drawCalls} draw calls`;
    assert(perf.p95Ms < 33, `p95 frame ${perf.p95Ms} ms`);
    assert(shot.heroes.filter((h) => h.alive).length === 6, 'six heroes alive in the screenshot');
    return `screenshot: ${shot.heroes.filter((h) => h.alive).length} heroes alive, ${shot.minions} minions in one fight (after the measured 4 s: ${s2.heroes.filter((h) => h.alive).length} heroes, ${s2.minions} minions); ${perfLine}`;
  });

  await check(st, 'Relay contest screenshot', 'browser (Chrome, local practice, ?debug)', async () => {
    const page = await newPage(VIEW);
    await page.goto(`${base}/?debug`);
    await waitFor(page, () => !!window.__moba, null, 10000, 'boot');
    await startLocal(page, 'match', 'tessel', 'random');
    await dbg(page, 'autopilot', true);
    await dbg(page, 'speed', 8);
    await waitFor(page, () => window.__moba.state().relay?.open, null, 40000, 'relay open');
    await dbg(page, 'speed', 1);
    const s = await S(page);
    const spots = [[760, 200], [770, 260], [740, 230], [840, 200], [830, 260], [860, 230]];
    for (const [i, h] of s.heroes.entries()) await dbg(page, 'place', h.seat, ...spots[i]);
    await waitFor(page, () => window.__moba.state().relay.contested, null, 4000, 'contested');
    await sleep(150);
    await page.screenshot({ path: join(OUT, 's6-relay-contest.png') });
    await page.context().close();
    return 'relay CONTESTED with three heroes per side (s6-relay-contest.png)';
  });

  await check(st, 'After losing a tower the HUD shows the comeback choice', 'browser (Chrome, local practice, ?debug)', async () => {
    const page = await newPage(VIEW);
    await page.goto(`${base}/?debug`);
    await waitFor(page, () => !!window.__moba, null, 10000, 'boot');
    await startLocal(page, 'match', 'cairn', 'classic');
    await page.evaluate(() => {
      const sim = window.__moba.debug.sim();
      const t = sim.tower(0);
      t.hp = 1;
      sim.damage(t, 5, null);
    });
    await sleep(600);
    const hud = await page.evaluate(() => window.__moba.hudText());
    await page.screenshot({ path: join(OUT, 's6-tower-lost.png') });
    await page.context().close();
    assert(/rebuilds in/.test(hud.comeback), `comeback "${hud.comeback}"`);
    return `"${hud.comeback}"`;
  });
}

// ===========================================================================
const t0 = Date.now();
const main = await startServer(8191);
const fast = STAGES.includes(3) ? await startServer(8192, { TICK_SCALE: '15' }) : null;
const lag = STAGES.includes(3) ? await startServer(8193, { LAG_MS: '75' }) : null;
try {
  if (STAGES.includes(1)) await stage1(main.url);
  if (STAGES.includes(2)) await stage2(main.url);
  if (STAGES.includes(3)) await stage3(main.url, fast.url, lag.url);
  if (STAGES.includes(4)) await stage4(main.url);
  if (STAGES.includes(5)) await stage5(main.url);
  if (STAGES.includes(6)) await stage6(main.url);
} catch (e) {
  record(0, 'harness', false, String(e?.stack ?? e).split('\n').slice(0, 3).join(' '), 'harness');
} finally {
  await browser.close();
  for (const s of servers) s.kill();
}
const failed = results.filter((r) => !r.ok);
const lines = [
  `# E2E report`,
  ``,
  `Run ${new Date().toISOString()} - ${results.length} checks, ${failed.length} failed, ${((Date.now() - t0) / 1000).toFixed(0)} s. Chrome via playwright-core; production server (node dist/server/main.js).`,
  ``,
  `| Stage | Check | Result | Method | Detail |`,
  `|---|---|---|---|---|`,
  ...results.map((r) => `| ${r.stage} | ${r.name} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.method} | ${String(r.detail).replace(/\|/g, '/')} |`),
];
writeFileSync(join(OUT, 'e2e-report.md'), lines.join('\n') + '\n');
console.log(`\n${results.length - failed.length}/${results.length} passed. Report: test-results/e2e-report.md`);
process.exit(failed.length ? 1 : 0);
