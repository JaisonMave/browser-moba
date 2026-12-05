// Harrow and Tessel kits, displacement against terrain and the map edge, seat-independent
// lineups, and the tower-rebuild comeback rule.
import { describe, expect, it } from 'vitest';
import { Simulation, sec, landingPoint, type HeroState } from '../src/shared/sim';
import { CONTROL, HEROES, HERO_IDS, MATCH, TOWER, UPGRADE, WORLD_H, WORLD_W, type HeroId } from '../src/shared/tuning';
import { BTN, emptyInput, type InputCmd, type SimEvent } from '../src/shared/types';
import { RECTS, LANE_BOTTOM } from '../src/shared/map';
import {
  DEFAULT_LINEUP, DUEL_SEATS, FRONTLINE, LOCAL_SEAT, buildSeats, pickHero, practiceLineup, randomTeam, seatTeam, validLineup,
} from '../src/shared/lineup';

/** All six seats human and idle unless a test drives them. */
function lineupSim(lineup: HeroId[], seed = 7, humans = [0, 1, 2, 3, 4, 5]): Simulation {
  const map = new Map<number, string>(humans.map((s) => [s, `P${s}`]));
  return new Simulation({ matchId: 1, seed, mode: 'match', seats: buildSeats(lineup, map) });
}

class Driver {
  seq = new Map<number, number>();
  constructor(public sim: Simulation) {}
  input(seat: number, p: Partial<InputCmd>): void {
    const s = (this.seq.get(seat) ?? 0) + 1;
    this.seq.set(seat, s);
    this.sim.setInput(seat, { ...emptyInput(s), ...p, seq: s });
  }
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

const H = (sim: Simulation, seat: number) => sim.heroBySeat(seat)!;
function place(h: HeroState, x: number, y: number): void {
  h.x = x;
  h.y = y;
}
function inRock(x: number, y: number, r: number): boolean {
  return RECTS.some((rc) => {
    const cx = Math.max(rc.x1, Math.min(x, rc.x2));
    const cy = Math.max(rc.y1, Math.min(y, rc.y2));
    return Math.hypot(x - cx, y - cy) < r - 0.5;
  });
}
const LANE: HeroId[] = ['harrow', 'tessel', 'loom', 'cairn', 'wisp', 'loom'];

// ---------------------------------------------------------------------------
describe('lineups: seats are independent of heroes', () => {
  it('any hero can sit in any seat, and opposing teams may mirror', () => {
    for (const hero of HERO_IDS) {
      for (let seat = 0; seat < 6; seat++) {
        const lineup = [...DEFAULT_LINEUP];
        const next = pickHero(lineup, seat, hero, new Set())!;
        expect(next[seat]).toBe(hero);
        expect(validLineup(next)).toBe(true);
        const sim = lineupSim(next);
        expect(H(sim, seat).heroId).toBe(hero);
        expect(H(sim, seat).team).toBe(seatTeam(seat));
        expect(H(sim, seat).maxHp).toBe(HEROES[hero].maxHp);
      }
    }
    const mirror: HeroId[] = ['harrow', 'tessel', 'wisp', 'harrow', 'tessel', 'wisp'];
    expect(validLineup(mirror)).toBe(true);
    expect(validLineup(['harrow', 'harrow', 'wisp', 'cairn', 'tessel', 'loom'])).toBe(false);
  });

  it('picking a hero a bot teammate has swaps them; a human teammate blocks it', () => {
    const lineup: HeroId[] = ['cairn', 'wisp', 'loom', 'cairn', 'wisp', 'loom'];
    expect(pickHero(lineup, 0, 'wisp', new Set())).toEqual(['wisp', 'cairn', 'loom', 'cairn', 'wisp', 'loom']);
    expect(pickHero(lineup, 0, 'wisp', new Set([1]))).toBeNull();
    // The other team's Wisp does not matter.
    expect(pickHero(lineup, 0, 'wisp', new Set([4]))).toEqual(['wisp', 'cairn', 'loom', 'cairn', 'wisp', 'loom']);
  });

  it('practice and duel put the chosen hero in the local seat for every hero, mirrors allowed', () => {
    for (const hero of HERO_IDS) {
      const p = practiceLineup(hero, 'match', 99, 'random');
      expect(p[LOCAL_SEAT]).toBe(hero);
      expect(validLineup(p)).toBe(true);
      expect(practiceLineup(hero, 'match', 1, 'mirror').slice(3)).toEqual(p.slice(0, 3));
      for (const opp of HERO_IDS) {
        const d = practiceLineup(hero, 'duel', 5, 'random', opp);
        expect(d[DUEL_SEATS[0]]).toBe(hero);
        expect(d[DUEL_SEATS[1]]).toBe(opp);
        expect(validLineup(d)).toBe(true);
        const seats = buildSeats(d, new Map([[LOCAL_SEAT, 'me']]), 'duel');
        expect(seats.map((s) => [s.seat, s.hero])).toEqual([[1, hero], [4, opp]]);
      }
    }
  });

  it('random practice teams are role-shaped: one frontliner, two ranged, deterministic', () => {
    for (let seed = 0; seed < 200; seed++) {
      const t = randomTeam(seed);
      expect(new Set(t).size).toBe(3);
      expect(t.filter((h) => FRONTLINE.includes(h)).length).toBe(1);
      expect(randomTeam(seed)).toEqual(t);
    }
  });
});

// ---------------------------------------------------------------------------
describe('Harrow', () => {
  function ramSetup() {
    const sim = lineupSim(LANE);
    const d = new Driver(sim);
    const harrow = H(sim, 0);
    const target = H(sim, 4); // Wisp
    place(harrow, 500, 560);
    place(target, 700, 560);
    for (const m of sim.minions) m.hp = 0;
    return { sim, d, harrow, target };
  }

  it('Ram locks its lane for 0.45 s, then shoves and staggers the first hero it reaches', () => {
    const { sim, d, harrow, target } = ramSetup();
    const ab = HEROES.harrow.q;
    d.input(0, { ax: 700, ay: 560, b: BTN.q });
    d.step(1);
    expect(harrow.cast?.slot).toBe('q');
    // Turning the aim during the wind-up does not move the lane.
    d.input(0, { ax: 500, ay: 300 });
    const ev = d.step(sec(ab.windup) + 12);
    const hit = ev.find((e) => e.e === 'impact' && e.k === 'ram');
    expect(hit).toBeTruthy();
    expect(HEROES.wisp.maxHp - target.hp).toBeGreaterThanOrEqual(ab.damage);
    expect(target.x).toBeGreaterThan(700 + ab.amount * 0.6);
    expect(Math.abs(target.y - 560)).toBeLessThan(2);
    expect(target.staggerUntil).toBeGreaterThan(sim.tick);
  });

  it('a target that sidesteps out of the marked lane during the wind-up is not hit', () => {
    const { sim, d, target } = ramSetup();
    d.input(0, { ax: 700, ay: 560, b: BTN.q });
    d.step(1);
    // Wisp walks north out of the lane during the 0.45 s wind-up.
    const ev = d.step(sec(HEROES.harrow.q.windup) + 14, () => d.input(4, { my: -1 }));
    expect(ev.some((e) => e.e === 'impact' && e.k === 'ram')).toBe(false);
    expect(target.hp).toBe(target.maxHp);
    void sim;
  });

  it('a shove into the low wall ends in a wall slam: extra damage, longer stagger, never inside rock', () => {
    const { sim, d, harrow, target } = ramSetup();
    // Wall spans x 720-880, y 365-415. Target stands just south of it; Harrow charges north.
    place(target, 800, 470);
    place(harrow, 800, 690 - 22);
    d.input(0, { ax: 800, ay: 300, b: BTN.q });
    const before = target.hp;
    const ev = d.step(sec(HEROES.harrow.q.windup) + 25);
    expect(ev.some((e) => e.e === 'impact' && e.k === 'ram')).toBe(true);
    expect(ev.some((e) => e.e === 'impact' && e.k === 'wall')).toBe(true);
    expect(before - target.hp).toBeGreaterThanOrEqual(HEROES.harrow.q.damage + CONTROL.wallSlamDamage);
    expect(inRock(target.x, target.y, target.r)).toBe(false);
    expect(target.y).toBeGreaterThanOrEqual(415 + target.r - 0.5);
    void sim;
  });

  it('shoves stop at all four map edges and the south cliff without leaving the world', () => {
    const cases: [number, number, number, number][] = [
      // hero x, y, push dx, dy
      [40, 560, -1, 0], // west edge (lane end)
      [1560, 560, 1, 0], // east edge
      [800, LANE_BOTTOM - 10, 0, 1], // south cliff
      [800, 120, 0, -1], // north: relay basin ceiling
    ];
    for (const [x, y, dx, dy] of cases) {
      const sim = lineupSim(LANE);
      const d = new Driver(sim);
      const v = H(sim, 4);
      place(v, x, y);
      sim.knock(v, dx, dy, 200, 0, H(sim, 0));
      const ev = d.step(sec(CONTROL.knockSeconds) + 4);
      expect(v.x).toBeGreaterThanOrEqual(v.r - 0.01);
      expect(v.x).toBeLessThanOrEqual(WORLD_W - v.r + 0.01);
      expect(v.y).toBeGreaterThanOrEqual(v.r - 0.01);
      expect(v.y).toBeLessThanOrEqual(WORLD_H - v.r + 0.01);
      expect(inRock(v.x, v.y, v.r)).toBe(false);
      expect(ev.some((e) => e.e === 'impact' && e.k === 'wall')).toBe(true);
    }
  });

  it('Brace blocks 50% damage and ignores stagger, root and shoves; the upgrade blocks more for longer', () => {
    const sim = lineupSim(LANE);
    const d = new Driver(sim);
    const h = H(sim, 0);
    place(h, 500, 560);
    d.input(0, { b: BTN.e });
    d.step(2);
    expect(h.braceUntil).toBeGreaterThan(sim.tick);
    const hp = h.hp;
    sim.damage(h, 100, null);
    expect(hp - h.hp).toBeCloseTo(100 * (1 - HEROES.harrow.e.power), 5);
    sim.stagger(h, 30);
    sim.root(h, 30);
    expect(sim.knock(h, 1, 0, 100, 10, null)).toBe(false);
    expect(h.staggerUntil).toBeLessThanOrEqual(sim.tick);
    expect(h.rootUntil).toBeLessThanOrEqual(sim.tick);
    // Expires after 2 s.
    d.step(sec(HEROES.harrow.e.duration));
    expect(h.braceUntil).toBeLessThanOrEqual(sim.tick);
    // Upgrade 2: 3 s at 65%.
    const sim2 = lineupSim(LANE);
    const d2 = new Driver(sim2);
    const h2 = H(sim2, 0);
    h2.upgrade = 2;
    d2.input(0, { b: BTN.e });
    d2.step(2);
    expect(h2.braceUntil - sim2.tick).toBeGreaterThan(sec(HEROES.harrow.e.duration + UPGRADE.harrowBraceExtraSeconds) - 3);
    const hp2 = h2.hp;
    sim2.damage(h2, 100, null);
    expect(hp2 - h2.hp).toBeCloseTo(100 * (1 - UPGRADE.harrowBraceReduction), 5);
  });

  it('a rooted Harrow cannot Ram or leap; a root mid-charge stops it', () => {
    const { sim, d, harrow } = ramSetup();
    sim.root(harrow, 30);
    expect(sim.canCast(harrow, 'q')).toBe(false);
    expect(sim.canCast(harrow, 'r')).toBe(false);
    expect(sim.canCast(harrow, 'e')).toBe(true);
    harrow.rootUntil = 0;
    d.input(0, { ax: 1000, ay: 560, b: BTN.q });
    d.step(sec(HEROES.harrow.q.windup) + 3);
    expect(harrow.motion?.kind).toBe('charge');
    const x = harrow.x;
    sim.root(harrow, 30);
    d.step(3);
    expect(harrow.motion).toBeNull();
    expect(harrow.x).toBeCloseTo(x, 0);
  });

  it('Breakline lands exactly on its telegraphed circle, knocking enemies inside outward', () => {
    const sim = lineupSim(LANE);
    const d = new Driver(sim);
    const h = H(sim, 0);
    const a = H(sim, 4);
    const b = H(sim, 5);
    place(h, 500, 560);
    place(a, 800, 560);
    place(b, 1000, 560); // outside the circle
    for (const m of sim.minions) m.hp = 0;
    d.input(0, { ax: 760, ay: 560, b: BTN.r });
    d.step(1);
    const tx = h.cast!.tx;
    const ty = h.cast!.ty;
    expect(Math.hypot(tx - 760, ty - 560)).toBeLessThan(1);
    const ev = d.step(sec(HEROES.harrow.r.windup) + sec(CONTROL.leapSeconds) + 4);
    expect(ev.some((e) => e.e === 'impact' && e.k === 'land')).toBe(true);
    expect(Math.hypot(h.x - tx, h.y - ty)).toBeLessThan(h.r + a.r + 2);
    expect(a.hp).toBeLessThan(a.maxHp);
    expect(a.x).toBeGreaterThan(800);
    expect(b.hp).toBe(b.maxHp);
  });

  it('Breakline aimed into rock or past the map edge lands on open ground inside the world', () => {
    const targets: [number, number, number, number][] = [
      // from x, y, aim x, y
      [200, 560, -300, 560],
      [1400, 560, 2000, 560],
      [800, 640, 800, 1200],
      [800, 470, 800, 390], // low wall
      [400, 500, 300, 200], // west plateau
    ];
    for (const [x, y, ax, ay] of targets) {
      const sim = lineupSim(LANE);
      const d = new Driver(sim);
      const h = H(sim, 0);
      place(h, x, y);
      d.input(0, { ax, ay, b: BTN.r });
      d.step(1);
      const tx = h.cast!.tx;
      const ty = h.cast!.ty;
      expect(inRock(tx, ty, h.r)).toBe(false);
      d.step(sec(HEROES.harrow.r.windup) + sec(CONTROL.leapSeconds) + 3);
      expect(inRock(h.x, h.y, h.r)).toBe(false);
      expect(h.x).toBeGreaterThanOrEqual(h.r - 0.01);
      expect(h.x).toBeLessThanOrEqual(WORLD_W - h.r + 0.01);
      expect(Math.hypot(h.x - tx, h.y - ty)).toBeLessThan(h.r + 1);
    }
    // landingPoint is the shared rule: aimed into the south cliff, it stops at the edge.
    const p = landingPoint(800, 640, 800, 1020, 22, []);
    expect(inRock(p.x, p.y, 22)).toBe(false);
    expect(p.y).toBeGreaterThan(LANE_BOTTOM + 12 - 22 - 5);
  });
});

// ---------------------------------------------------------------------------
describe('Tessel', () => {
  function setup() {
    const sim = lineupSim(['cairn', 'tessel', 'loom', 'cairn', 'wisp', 'loom']);
    const d = new Driver(sim);
    const t = H(sim, 1);
    const foe = H(sim, 4);
    place(t, 500, 560);
    place(foe, 750, 560);
    for (const m of sim.minions) m.hp = 0;
    return { sim, d, t, foe };
  }

  it('Etch places visible marks at the cursor (clamped to range), at most three, for 7 s', () => {
    const { sim, d, t } = setup();
    const ab = HEROES.tessel.q;
    for (let i = 0; i < 4; i++) {
      d.input(1, { ax: 600 + i * 40, ay: 560, b: BTN.q });
      d.step(1);
      t.cd.q = 0;
      d.step(1);
    }
    const marks = sim.marksOf(t);
    expect(marks.length).toBe(ab.count);
    expect(marks.map((m) => Math.round(m.x))).toEqual([640, 680, 720]);
    expect(sim.snapshot().marks.length).toBe(3);
    d.input(1, { ax: 1500, ay: 560, b: BTN.q });
    t.cd.q = 0;
    d.step(2);
    const far = sim.marksOf(t).at(-1)!;
    expect(Math.hypot(far.x - t.x, far.y - t.y)).toBeLessThanOrEqual(ab.range + 1);
    d.step(sec(ab.duration) + 2);
    expect(sim.marksOf(t).length).toBe(0);
  });

  it('Ignite needs a mark, flashes for 0.4 s, then roots and damages enemies standing in marks', () => {
    const { sim, d, t, foe } = setup();
    expect(sim.canCast(t, 'e')).toBe(false);
    d.input(1, { ax: 750, ay: 560, b: BTN.q });
    d.step(2);
    expect(sim.canCast(t, 'e')).toBe(true);
    d.input(1, { b: BTN.e });
    d.step(1);
    expect(sim.snapshot().marks[0].f).toBeGreaterThanOrEqual(0);
    expect(foe.hp).toBe(foe.maxHp);
    const ev = d.step(sec(HEROES.tessel.e.power) + 2);
    expect(ev.some((e) => e.e === 'impact' && e.k === 'ignite')).toBe(true);
    expect(foe.maxHp - foe.hp).toBeGreaterThanOrEqual(HEROES.tessel.e.damage - 0.01);
    expect(foe.rootUntil).toBeGreaterThan(sim.tick);
    // Rooted: cannot walk or dash.
    const x = foe.x;
    d.input(4, { mx: 1, b: BTN.dash });
    d.step(5);
    expect(foe.x).toBeCloseTo(x, 3);
  });

  it('the 0.4 s fuse is enough to walk out from near the edge, or dash out from the centre', () => {
    for (const [start, cmd] of [[700, { mx: -1 }], [750, { mx: 1, b: BTN.dash }]] as const) {
      const { sim, d, foe } = setup();
      d.input(1, { ax: 750, ay: 560, b: BTN.q });
      d.step(2);
      place(foe, start, 560);
      d.input(1, { b: BTN.e });
      d.step(1);
      d.step(sec(HEROES.tessel.e.power) + 3, () => d.input(4, cmd));
      expect(foe.hp, `from ${start}`).toBe(foe.maxHp);
      expect(foe.rootUntil).toBeLessThanOrEqual(sim.tick);
    }
  });

  it('Brand marks the first hero hit, the mark follows it, and Ignite hits the carrier 50% harder', () => {
    const { sim, d, foe } = setup();
    d.input(1, { ax: 750, ay: 560, b: BTN.r });
    const ev = d.step(sec(HEROES.tessel.r.windup) + 20);
    expect(ev.some((e) => e.e === 'impact' && e.k === 'brand')).toBe(true);
    const brand = sim.snapshot().marks.find((m) => m.on === foe.id);
    expect(brand).toBeTruthy();
    // The brand follows its carrier.
    d.step(10, () => d.input(4, { my: -1 }));
    const b2 = sim.snapshot().marks.find((m) => m.on === foe.id)!;
    expect(Math.hypot(b2.x - foe.x, b2.y - foe.y)).toBeLessThan(1);
    const hp = foe.hp;
    d.input(1, { b: BTN.e });
    d.step(sec(HEROES.tessel.e.power) + 3);
    expect(hp - foe.hp).toBeGreaterThanOrEqual(HEROES.tessel.e.damage * CONTROL.brandDamageMult - 0.01);
    expect(foe.rootUntil - sim.tick).toBeGreaterThan(sec(HEROES.tessel.e.duration) - 4);
  });
});

// ---------------------------------------------------------------------------
describe('bots use the new kits', () => {
  it('bot Harrows and Tessels cast Q, E and R within a few minutes of a bot match', () => {
    const lineup: HeroId[] = ['harrow', 'tessel', 'loom', 'harrow', 'tessel', 'wisp'];
    const sim = lineupSim(lineup, 11, []);
    const used = new Map<string, Set<string>>();
    while (sim.time < 300 && !sim.result) {
      sim.step();
      for (const e of sim.snapshot().events) {
        if (e.e !== 'cast' || (e.h !== 'harrow' && e.h !== 'tessel')) continue;
        const k = `${e.h}${e.id}`;
        if (!used.has(k)) used.set(k, new Set());
        used.get(k)!.add(e.s);
      }
    }
    expect(used.size).toBe(4);
    for (const [k, s] of used) for (const slot of ['basic', 'q', 'e', 'r']) expect(s.has(slot), `${k} ${slot}`).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('comeback: tower rebuild', () => {
  it('a tower lost before 8:30 rebuilds after 60 s at half health unless enemy minions are near', () => {
    const sim = lineupSim(DEFAULT_LINEUP);
    const d = new Driver(sim);
    const tw = sim.tower(0)!;
    const core = sim.core(0)!;
    // Keep waves out of the way.
    tw.hp = 1;
    sim.damage(tw, 10, null);
    d.step(2);
    expect(tw.alive).toBe(false);
    expect(core.protectedFlag).toBe(false);
    const rb = sim.snapshot().structs.find((s) => s.id === tw.id)!.rb;
    expect(rb).toBeGreaterThan(MATCH.towerRebuildSeconds - 1);
    // Hold an enemy minion at the tower when the timer runs out: the rebuild waits.
    d.step(sec(MATCH.towerRebuildSeconds) - 2, () => {
      for (const m of sim.minions) if (m.team === 0) m.hp = 0;
    });
    const blocker = sim.minions.find((m) => m.team === 1);
    if (blocker) {
      d.step(4, () => {
        blocker.x = tw.x + 40;
        blocker.y = tw.y;
        blocker.hp = blocker.maxHp;
      });
      expect(tw.alive).toBe(false);
      expect(sim.snapshot().structs.find((s) => s.id === tw.id)!.rb).toBe(0);
    }
    // Clear the lane: it rebuilds at half health and locks the core again.
    const ev = d.step(5, () => {
      for (const m of sim.minions) m.hp = 0;
    });
    expect(ev.some((e) => e.e === 'structUp')).toBe(true);
    expect(tw.alive).toBe(true);
    expect(tw.hp).toBeCloseTo(TOWER.maxHp * MATCH.towerRebuildHp, 3);
    expect(core.protectedFlag).toBe(true);
  });

  it('defenders respawn faster and capture a bigger relay shield while their tower is down', () => {
    const sim = lineupSim(DEFAULT_LINEUP);
    expect(sim.respawnSecondsFor(0)).toBeGreaterThan(MATCH.defenderRespawnSeconds);
    expect(sim.relayShieldFor(0)).toBe(MATCH.relayShieldFraction);
    const tw = sim.tower(0)!;
    tw.hp = 1;
    sim.damage(tw, 10, null);
    new Driver(sim).step(2);
    expect(sim.respawnSecondsFor(0)).toBe(MATCH.defenderRespawnSeconds);
    expect(sim.relayShieldFor(0)).toBe(MATCH.relayComebackShield);
  });
});
