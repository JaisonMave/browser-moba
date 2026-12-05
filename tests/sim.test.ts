import { describe, expect, it } from 'vitest';
import { Simulation, defaultSeats, sec, walkStep, type HeroState } from '../src/shared/sim';
import { DASH, HEROES, MATCH, MINION, TICK_RATE, TOWER, UPGRADE } from '../src/shared/tuning';
import { BTN, emptyInput, type InputCmd, type MatchConfig, type SimEvent } from '../src/shared/types';
import { RELAY_POS } from '../src/shared/map';

function matchSim(humans: number[] = [0, 1, 2, 3, 4, 5], seed = 42, mode: 'match' | 'duel' = 'match'): Simulation {
  const map = new Map<number, string>(humans.map((s) => [s, `P${s}`]));
  const config: MatchConfig = { matchId: 1, seed, mode, seats: defaultSeats(map, mode) };
  return new Simulation(config);
}

/** A sim with all six seats human and idle, so nothing moves unless a test says so. */
function quietSim(seed = 42): Simulation {
  return matchSim([0, 1, 2, 3, 4, 5], seed);
}

class Driver {
  seq = new Map<number, number>();
  constructor(public sim: Simulation) {}
  input(seat: number, p: Partial<InputCmd>): void {
    const s = (this.seq.get(seat) ?? 0) + 1;
    this.seq.set(seat, s);
    this.sim.setInput(seat, { ...emptyInput(s), ...p, seq: s });
  }
  /** Step, collecting events. */
  step(n = 1, each?: () => void): SimEvent[] {
    const ev: SimEvent[] = [];
    for (let i = 0; i < n; i++) {
      each?.();
      this.sim.step();
      ev.push(...this.sim.snapshot().events);
    }
    return ev;
  }
}

function place(h: HeroState, x: number, y: number): void {
  h.x = x;
  h.y = y;
}

function toFirstWave(d: Driver): void {
  d.step(sec(MATCH.waveInterval) + 1);
  expect(d.sim.minions.length).toBe(MATCH.minionsPerWave * 2);
}

/** Remove minions and keep waves from interfering. */
function clearMinions(sim: Simulation): void {
  for (const m of sim.minions) m.hp = 0;
}

describe('movement', () => {
  it('moves diagonally at the same speed as straight', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 0, y: 0 };
    walkStep(a, 1, 0, 200);
    walkStep(b, 1, 1, 200);
    expect(Math.hypot(a.x, a.y)).toBeCloseTo(200 / TICK_RATE, 6);
    expect(Math.hypot(b.x, b.y)).toBeCloseTo(200 / TICK_RATE, 6);
  });

  it('hero walks one second diagonally at normal speed in the simulation', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    const h = sim.heroBySeat(1)!;
    place(h, 600, 520);
    d.step(TICK_RATE, () => d.input(1, { mx: 1, my: 1, ax: 900, ay: 300 }));
    const moved = Math.hypot(h.x - 600, h.y - 520);
    expect(moved).toBeCloseTo(HEROES.wisp.speed, 0);
    expect(h.x - 600).toBeCloseTo(h.y - 520, 3);
    // Aim is independent of movement direction.
    expect(h.angle).toBeCloseTo(Math.atan2(300 - h.y, 900 - h.x), 2);
  });

  it('terrain blocks movement (central low wall)', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    const h = sim.heroBySeat(1)!;
    place(h, 800, 450);
    d.step(TICK_RATE * 2, () => d.input(1, { my: -1 }));
    expect(h.y).toBeGreaterThanOrEqual(415 + h.r - 0.01);
  });

  it('dash lasts 0.15 s and has a 5 s cooldown; falls back to aim when stationary', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    const h = sim.heroBySeat(1)!;
    place(h, 600, 560);
    d.step(1, () => d.input(1, { ax: 600, ay: 460, b: BTN.dash }));
    expect(h.dashTicks).toBe(sec(DASH.duration) - 1);
    d.step(10, () => d.input(1, { ax: 600, ay: 460 }));
    expect(560 - h.y).toBeCloseTo((DASH.speed / TICK_RATE) * sec(DASH.duration), 0);
    expect(h.x).toBeCloseTo(600, 3);
    expect(h.cd.dash).toBe(sec(DASH.cooldown) - 10);
  });
});

describe('cooldowns', () => {
  it('basic attack fires exactly every cooldown when held', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    const h = sim.heroBySeat(1)!;
    place(h, 600, 560);
    const fires: number[] = [];
    for (let i = 0; i < 60; i++) {
      d.input(1, { ax: 700, ay: 560, b: BTN.basic });
      sim.step();
      for (const ev of sim.snapshot().events) if (ev.e === 'fire' && ev.id === h.id) fires.push(sim.tick);
    }
    const gaps = fires.slice(1).map((t, i) => t - fires[i]);
    expect(gaps.length).toBeGreaterThan(2);
    for (const g of gaps) expect(g).toBe(sec(HEROES.wisp.basic.cooldown));
  });

  it('a cast is refused one tick before the cooldown ends and accepted on the boundary', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    const h = sim.heroBySeat(3)!; // east cairn
    place(h, 1000, 560);
    d.step(1, () => d.input(3, { ax: 1100, ay: 560, b: BTN.e }));
    const cd = sec(HEROES.cairn.e.cooldown);
    expect(h.cd.e).toBe(cd);
    d.step(cd - 2);
    expect(h.shields.length).toBe(0); // the first shield has expired
    d.step(1, () => d.input(3, { ax: 1100, ay: 560, b: BTN.e })); // one tick early
    expect(h.shields.length).toBe(0);
    expect(h.cd.e).toBe(1);
    d.step(1, () => d.input(3, { ax: 1100, ay: 560, b: BTN.e })); // exactly on the boundary
    expect(h.shields.length).toBe(1);
    expect(h.cd.e).toBe(cd);
  });
});

describe('combat', () => {
  it('a bolt hits, deals damage and reports it', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    const w = sim.heroBySeat(1)!;
    const c = sim.heroBySeat(3)!;
    place(w, 600, 560);
    place(c, 800, 560);
    const ev = d.step(20, () => d.input(1, { ax: 800, ay: 560, b: BTN.basic }));
    expect(c.hp).toBeLessThan(c.maxHp);
    expect(ev.some((e) => e.e === 'dmg' && e.id === c.id && e.src === w.id)).toBe(true);
  });

  it('projectiles stop at the low wall', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    const w = sim.heroBySeat(1)!;
    const c = sim.heroBySeat(3)!;
    place(w, 800, 470);
    place(c, 800, 330);
    d.step(30, () => d.input(1, { ax: 800, ay: 330, b: BTN.basic }));
    expect(c.hp).toBe(c.maxHp);
  });

  it('Loom barrier absorbs enemy projectiles', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    const loom = sim.heroBySeat(5)!; // east loom
    const w = sim.heroBySeat(1)!;
    place(loom, 900, 560);
    place(w, 600, 560);
    d.step(1, () => d.input(5, { ax: 800, ay: 560, b: BTN.e }));
    expect(sim.barriers.length).toBe(1);
    const ev = d.step(25, () => d.input(1, { ax: 900, ay: 560, b: BTN.basic }));
    expect(loom.hp).toBe(loom.maxHp);
    expect(ev.some((e) => e.e === 'blocked')).toBe(true);
  });

  it('Cairn Faultline telegraphs for 0.4 s, then staggers enemies in the cone', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    const c = sim.heroBySeat(0)!;
    const w = sim.heroBySeat(4)!;
    place(c, 700, 560);
    place(w, 820, 560);
    d.step(1, () => d.input(0, { ax: 900, ay: 560, b: BTN.q }));
    expect(c.cast?.slot).toBe('q');
    expect(c.cast?.total).toBe(sec(HEROES.cairn.q.windup));
    d.step(sec(HEROES.cairn.q.windup) - 1);
    expect(w.hp).toBe(w.maxHp);
    d.step(1);
    expect(w.hp).toBe(w.maxHp - HEROES.cairn.q.damage);
    expect(w.staggerUntil).toBeGreaterThan(sim.tick);
  });

  it('dodging sideways out of a telegraphed cone avoids the hit', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    const c = sim.heroBySeat(0)!;
    const w = sim.heroBySeat(4)!;
    place(c, 700, 560);
    place(w, 820, 560);
    d.step(1, () => d.input(0, { ax: 900, ay: 560, b: BTN.q }));
    d.step(1, () => d.input(4, { my: -1, b: BTN.dash, ax: 700, ay: 560 }));
    d.step(sec(HEROES.cairn.q.windup), () => d.input(4, { my: -1, ax: 700, ay: 560 }));
    expect(w.hp).toBe(w.maxHp);
  });

  it('simultaneous lethal hits kill both heroes on the same tick (duel draw)', () => {
    // Wisp mirror duel; seat 4 is the sparring bot, taken over for the test.
    const sim = matchSim([1], 7, 'duel');
    sim.setBot(4, false);
    const d = new Driver(sim);
    const a = sim.heroBySeat(1)!;
    const b = sim.heroBySeat(4)!;
    place(a, 760, 560);
    place(b, 840, 560);
    a.hp = 10;
    b.hp = 10;
    const ev = d.step(20, () => {
      d.input(1, { ax: 840, ay: 560, b: BTN.basic });
      d.input(4, { ax: 760, ay: 560, b: BTN.basic });
    });
    const deaths = ev.filter((e) => e.e === 'death');
    expect(deaths.length).toBe(2);
    expect(sim.result?.winner).toBe(-1);
    expect(sim.result?.reason).toBe('draw');
  });

  it('death starts an 8 second respawn at the spawn point', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    const w = sim.heroBySeat(1)!;
    place(w, 900, 560);
    w.hp = 1;
    sim.damage(w, 50, null);
    d.step(1);
    expect(w.alive).toBe(false);
    const diedAt = sim.tick;
    d.step(sec(MATCH.respawnSeconds) - 1);
    expect(w.alive).toBe(false);
    d.step(1);
    expect(w.alive).toBe(true);
    expect(sim.tick - diedAt).toBe(sec(MATCH.respawnSeconds));
    expect(w.hp).toBe(w.maxHp);
    expect(w.x).toBeLessThan(100);
  });
});

describe('structures', () => {
  it('a core is protected until its tower falls', () => {
    const sim = quietSim();
    const core = sim.core(1)!;
    const tower = sim.tower(1)!;
    expect(sim.damage(core, 500, null)).toBe(0);
    expect(core.hp).toBe(core.maxHp);
    tower.hp = 1;
    sim.damage(tower, 10, null);
    new Driver(sim).step(1);
    expect(tower.alive).toBe(false);
    expect(core.protectedFlag).toBe(false);
    expect(sim.towerDown[1]).not.toBeNull();
    expect(sim.damage(core, 500, null)).toBe(500);
  });

  it('towers prefer minions over heroes and mark their target', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    toFirstWave(d);
    const tower = sim.tower(1)!;
    const w = sim.heroBySeat(1)!;
    place(w, tower.x - 150, tower.y + 60);
    const m = sim.minions.find((x) => x.team === 0)!;
    m.x = tower.x - 200;
    m.y = tower.y;
    d.step(2);
    expect(tower.targetId).toBe(m.id);
  });

  it('a tower switches to a hero who attacks an allied hero under it', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    toFirstWave(d);
    const tower = sim.tower(1)!;
    const attacker = sim.heroBySeat(1)!;
    const victim = sim.heroBySeat(3)!;
    const m = sim.minions.find((x) => x.team === 0)!;
    m.x = tower.x - 200;
    m.y = tower.y;
    place(victim, tower.x - 100, tower.y - 60);
    place(attacker, tower.x - 230, tower.y - 60);
    sim.damage(victim, 10, attacker);
    d.step(1);
    expect(tower.targetId).toBe(attacker.id);
  });

  it('heroes deal reduced damage to a tower unless their minions escort them', () => {
    const sim = quietSim();
    const tower = sim.tower(1)!;
    clearMinions(sim);
    new Driver(sim).step(1);
    expect(tower.fortified).toBe(true);
    const h = sim.heroBySeat(1)!;
    const before = tower.hp;
    sim.damage(tower, 100, h);
    expect(before - tower.hp).toBeCloseTo(100 * MATCH.heroStructureMult, 5);
  });

  it('both cores falling on the same tick is a draw, and the match ends once', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    for (const t of [0, 1] as const) {
      sim.tower(t)!.hp = 1;
      sim.damage(sim.tower(t)!, 5, null);
    }
    d.step(1);
    const wc = sim.heroBySeat(0)!;
    const ec = sim.heroBySeat(3)!;
    const core0 = sim.core(0)!;
    const core1 = sim.core(1)!;
    core0.hp = 20;
    core1.hp = 20;
    place(wc, core1.x - core1.r - 40, core1.y);
    place(ec, core0.x + core0.r + 40, core0.y);
    const ev = d.step(15, () => {
      d.input(0, { ax: core1.x, ay: core1.y, b: BTN.basic });
      d.input(3, { ax: core0.x, ay: core0.y, b: BTN.basic });
    });
    expect(sim.result).not.toBeNull();
    expect(sim.result!.winner).toBe(-1);
    expect(sim.result!.reason).toBe('draw');
    expect(ev.filter((e) => e.e === 'end').length).toBe(1);
    const tick = sim.tick;
    d.step(30);
    expect(sim.tick).toBe(tick); // frozen after the end
  });

  it('destroying one core gives that team the loss', () => {
    const sim = quietSim();
    sim.tower(1)!.hp = 1;
    sim.damage(sim.tower(1)!, 5, null);
    const d = new Driver(sim);
    d.step(1);
    sim.damage(sim.core(1)!, 99999, null);
    d.step(1);
    expect(sim.result?.winner).toBe(0);
    expect(sim.result?.reason).toBe('core');
    expect(sim.result?.towerDown[1]).not.toBeNull();
  });
});

describe('relay', () => {
  function toRelayOpen(sim: Simulation, d: Driver): void {
    d.step(sec(MATCH.relayOpenAt) - sim.tick);
    expect(sim.relay.open).toBe(true);
  }

  it('opens at 1:30 and captures after 5 uncontested seconds', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    d.step(sec(MATCH.relayOpenAt) - 1);
    expect(sim.relay.open).toBe(false);
    d.step(1);
    expect(sim.relay.open).toBe(true);
    place(sim.heroBySeat(1)!, RELAY_POS.x, RELAY_POS.y);
    d.step(sec(MATCH.relayCaptureSeconds) - 1);
    expect(sim.relay.reward[0]).toBe(false);
    const ev = d.step(1);
    expect(ev.some((e) => e.e === 'capture' && e.t === 0)).toBe(true);
    expect(sim.relay.reward[0]).toBe(true);
    expect(sim.relay.captures[0]).toBe(1);
    expect(sim.relay.open).toBe(false);
    expect(sim.relay.opensAt).toBe(sim.tick + sec(MATCH.relayReopenSeconds));
  });

  it('contesting pauses progress, an empty circle resets it, and a new team starts from zero', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    toRelayOpen(sim, d);
    const w = sim.heroBySeat(1)!;
    const e = sim.heroBySeat(4)!;
    place(w, RELAY_POS.x, RELAY_POS.y);
    d.step(60);
    expect(sim.relay.progress).toBe(60);
    place(e, RELAY_POS.x + 20, RELAY_POS.y);
    d.step(45);
    expect(sim.relay.contested).toBe(true);
    expect(sim.relay.progress).toBe(60); // paused, not lost
    place(w, 600, 560); // west leaves: east now captures from zero
    d.step(1);
    expect(sim.relay.capTeam).toBe(1);
    expect(sim.relay.progress).toBe(1);
    place(e, 1000, 560); // empty
    d.step(1);
    expect(sim.relay.progress).toBe(0);
    expect(sim.relay.capTeam).toBe(-1);
  });

  it('a capture by 1:35 shields exactly the 1:40 wave for 30% of max health', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    toRelayOpen(sim, d);
    place(sim.heroBySeat(1)!, RELAY_POS.x, RELAY_POS.y);
    d.step(sec(MATCH.relayCaptureSeconds));
    expect(sim.time).toBeCloseTo(95, 5);
    expect(sim.relay.reward[0]).toBe(true);
    place(sim.heroBySeat(1)!, 300, 600);
    const before = new Set(sim.minions.map((m) => m.id));
    const ev = d.step(sec(100) - sim.tick);
    const wave = ev.filter((e) => e.e === 'wave');
    expect(wave).toEqual([
      { e: 'wave', t: 0, shielded: true },
      { e: 'wave', t: 1, shielded: false },
    ]);
    expect(sim.relay.reward[0]).toBe(false);
    const fresh = sim.minions.filter((m) => m.team === 0 && !before.has(m.id));
    expect(fresh.length).toBe(MATCH.minionsPerWave);
    for (const m of fresh) expect(sim.shieldTotal(m)).toBeCloseTo(m.maxHp * MATCH.relayShieldFraction, 5);
    const ev2 = d.step(sec(20));
    expect(ev2.filter((e) => e.e === 'wave' && e.shielded).length).toBe(0);
    expect(sim.shieldedWaves).toEqual([1, 0]);
  });
});

describe('upgrades', () => {
  it('offers one permanent choice at 4:00 without pausing, including to dead players', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    d.step(sec(MATCH.upgradeAt) - 1);
    expect(sim.upgradeOpen).toBe(false);
    const dead = sim.heroBySeat(0)!;
    dead.hp = 0;
    const ev = d.step(1);
    expect(ev.some((e) => e.e === 'upgradeOffer')).toBe(true);
    expect(sim.upgradeOpen).toBe(true);
    expect(dead.alive).toBe(false);
    const t = sim.tick;
    d.step(1, () => {
      d.input(0, { up: 2 });
      d.input(1, { up: 1 });
    });
    expect(sim.tick).toBe(t + 1);
    expect(dead.upgrade).toBe(2);
    const w = sim.heroBySeat(1)!;
    expect(w.upgrade).toBe(1);
    d.step(1, () => d.input(1, { up: 2 }));
    expect(w.upgrade).toBe(1); // permanent
    // Q cooldown upgrade applies
    place(w, 600, 560);
    d.step(1, () => d.input(1, { ax: 700, ay: 560, b: BTN.q }));
    expect(w.cd.q).toBe(Math.round(sec(HEROES.wisp.q.cooldown) * UPGRADE.qCooldownMult));
  });

  it('the E upgrade enlarges the effect (Cairn shield)', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    d.step(sec(MATCH.upgradeAt));
    const c = sim.heroBySeat(0)!;
    place(c, 600, 560);
    d.step(1, () => d.input(0, { up: 2 }));
    d.step(1, () => d.input(0, { b: BTN.e, ax: c.x, ay: c.y }));
    expect(sim.shieldTotal(c)).toBeCloseTo(HEROES.cairn.e.amount * UPGRADE.cairnShieldMult, 5);
  });

  it('upgrades are not available before 4:00', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    d.step(30, () => d.input(1, { up: 1 }));
    expect(sim.heroBySeat(1)!.upgrade).toBe(0);
  });
});

describe('minions and waves', () => {
  it('spawns three minions per side every 20 seconds', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    const ev = d.step(sec(41));
    // Waves at 0:20 and 0:40 (the 1:40 wave is the fifth), one per side each time.
    expect(ev.filter((e) => e.e === 'wave').length).toBe(4);
    expect(MATCH.minionsPerWave).toBe(3);
  });

  it('minions engage enemy minions before heroes', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    toFirstWave(d);
    const m = sim.minions.find((x) => x.team === 0)!;
    const em = sim.minions.find((x) => x.team === 1)!;
    const hero = sim.heroBySeat(4)!;
    m.x = 800;
    m.y = 560;
    em.x = 900;
    em.y = 560;
    place(hero, 840, 600);
    d.step(7);
    expect(m.targetId).toBe(em.id);
    expect(MINION.aggroRange).toBeGreaterThan(100);
  });

  it('tower orbs kill a lone minion', () => {
    const sim = quietSim();
    const d = new Driver(sim);
    toFirstWave(d);
    const tower = sim.tower(1)!;
    const m = sim.minions.find((x) => x.team === 0)!;
    for (const o of sim.minions) if (o !== m) o.hp = 0;
    m.x = tower.x - 120;
    m.y = tower.y;
    d.step(sec(TOWER.interval * 4));
    expect(m.alive).toBe(false);
  });
});

describe('full matches (accelerated)', () => {
  it('bots finish a practice match with one human seat', () => {
    const sim = matchSim([1], 2024);
    let guard = 0;
    while (!sim.result && guard++ < sec(MATCH.timeLimit + 10)) {
      sim.step();
      if (sim.tick % 30 === 0) sim.snapshot();
    }
    expect(sim.result).not.toBeNull();
    expect(sim.result!.duration).toBeLessThanOrEqual(MATCH.timeLimit + 0.1);
  });

  it('is deterministic: same seed and inputs give the same match', () => {
    const run = () => {
      const sim = matchSim([], 99);
      for (let i = 0; i < sec(150); i++) sim.step();
      return JSON.stringify({ h: sim.heroes.map((h) => [h.x, h.y, h.hp]), s: sim.structs.map((s) => s.hp), r: sim.relay });
    };
    expect(run()).toBe(run());
  });

  it('a rematch is a fresh simulation with a new match id', () => {
    const a = matchSim([1], 5);
    for (let i = 0; i < sec(60); i++) a.step();
    const b = new Simulation({ ...a.config, matchId: a.config.matchId + 1 });
    expect(b.tick).toBe(0);
    expect(b.config.matchId).toBe(2);
    expect(b.structs.every((s) => s.hp === s.maxHp)).toBe(true);
    expect(b.heroes.every((h) => h.hp === h.maxHp && h.stats.deaths === 0)).toBe(true);
  });
});
