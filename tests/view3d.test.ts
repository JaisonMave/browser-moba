// 3D aiming math (camera framing, pointer raycast, letterbox) and the threat callouts.
// Pure math: runs in Node without WebGL.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { FRAME, letterbox, makeCamera, pointerToSim, simToClient, simToWorld, VIEW_ASPECT, yawFor } from '../src/client/projection';
import { castShape, shapeCovers, threatsTo } from '../src/client/threat';
import { Simulation } from '../src/shared/sim';
import { buildSeats } from '../src/shared/lineup';
import { HEROES, WORLD_H, WORLD_W, type HeroId } from '../src/shared/tuning';
import { BTN, emptyInput } from '../src/shared/types';

const cam = makeCamera(VIEW_ASPECT);

describe('fixed 3D camera', () => {
  it('frames the whole lane and relay basin inside the view', () => {
    for (const [x, y] of [[FRAME.x1, FRAME.y1], [FRAME.x2, FRAME.y1], [FRAME.x1, FRAME.y2], [FRAME.x2, FRAME.y2], [800, 230], [34, 560], [1566, 560]]) {
      const p = simToWorld(x, y).project(cam);
      expect(Math.abs(p.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(p.y)).toBeLessThanOrEqual(1);
    }
  });

  it('screen right is east and screen up is north (WASD matches the screen)', () => {
    const c = simToWorld(800, 560).project(cam);
    const east = simToWorld(900, 560).project(cam);
    const north = simToWorld(800, 460).project(cam);
    expect(east.x).toBeGreaterThan(c.x);
    expect(Math.abs(east.y - c.y)).toBeLessThan(1e-6);
    expect(north.y).toBeGreaterThan(c.y);
    expect(Math.abs(north.x - c.x)).toBeLessThan(1e-6);
    // Near the side edges, "up" leans only slightly toward the centre (perspective), well under 15 deg.
    for (const x of [40, 1560]) {
      const a = simToWorld(x, 600).project(cam);
      const b = simToWorld(x, 500).project(cam);
      const lean = Math.atan2(Math.abs(b.x - a.x), b.y - a.y);
      expect(lean).toBeLessThan((15 * Math.PI) / 180);
    }
  });

  it('a model turned by yawFor(a) faces the simulation direction a', () => {
    for (const a of [0, 0.7, Math.PI / 2, -2.4, Math.PI]) {
      const fwd = new THREE.Vector3(1, 0, 0).applyEuler(new THREE.Euler(0, yawFor(a), 0));
      expect(fwd.x).toBeCloseTo(Math.cos(a), 6);
      expect(fwd.z).toBeCloseTo(Math.sin(a), 6);
    }
  });
});

describe('pointer raycast onto the ground', () => {
  const rects = [
    { left: 0, top: 0, width: 1600, height: 900 },
    // Resized and letterboxed: tall window (bars top and bottom) and wide window (bars left and right).
    { ...letterbox(1000, 1100), name: 'tall' },
    { ...letterbox(2400, 900), name: 'wide' },
    { left: 37, top: 11, width: 811, height: 456 },
  ];

  it('letterbox keeps the 16:9 view centred', () => {
    const t = letterbox(1000, 1100);
    expect(t.width).toBe(1000);
    expect(t.height).toBe(Math.round(1000 / VIEW_ASPECT));
    expect(t.top).toBe(Math.floor((1100 - t.height) / 2));
    const w = letterbox(2400, 900);
    expect(w.height).toBe(900);
    expect(w.left).toBe(Math.floor((2400 - w.width) / 2));
  });

  it('round-trips simulation points through the screen at every size, near all four edges', () => {
    const pts = [
      [20, 460], [1580, 460], [20, 670], [1580, 670], // lane corners (west/east edges, south cliff)
      [800, 100], [560, 100], [1040, 100], // north edge of the relay basin
      [800, 560], [385, 560], [1215, 560],
    ];
    for (const r of rects) {
      for (const [x, y] of pts) {
        const c = simToClient(cam, r, x, y);
        const back = pointerToSim(cam, r, c.x, c.y)!;
        expect(back.x).toBeCloseTo(x, 3);
        expect(back.y).toBeCloseTo(y, 3);
      }
    }
  });

  it('a pointer outside the letterboxed view clamps to the world', () => {
    const r = letterbox(1000, 1100);
    const p = pointerToSim(cam, r, r.left - 50, r.top + r.height / 2)!;
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.x).toBeLessThanOrEqual(WORLD_W);
    const q = pointerToSim(cam, r, r.left + r.width / 2, r.top + r.height + 40)!;
    expect(q.y).toBeLessThanOrEqual(WORLD_H);
  });

  it('aim from the raycast drives casts in the simulation: dash, shots and ground targets land where pointed', () => {
    // Projectile aim and a ground-targeted cast near each edge, pointed through the 3D camera.
    const r = { left: 0, top: 0, width: 1280, height: 720 };
    const cases: { hero: HeroId; at: [number, number]; aim: [number, number] }[] = [
      { hero: 'cairn', at: [120, 600], aim: [60, 520] }, // west edge, Landfall
      { hero: 'cairn', at: [1480, 600], aim: [1560, 650] }, // east edge
      { hero: 'cairn', at: [800, 600], aim: [760, 670] }, // south cliff
      { hero: 'cairn', at: [800, 300], aim: [820, 110] }, // north of the relay
    ];
    for (const c of cases) {
      const lineup: HeroId[] = [c.hero, 'wisp', 'loom', 'cairn', 'wisp', 'loom'];
      const sim = new Simulation({ matchId: 1, seed: 3, mode: 'match', seats: buildSeats(lineup, new Map([[0, 'a'], [1, 'b'], [2, 'c'], [3, 'd'], [4, 'e'], [5, 'f']])) });
      const h = sim.heroBySeat(0)!;
      h.x = c.at[0];
      h.y = c.at[1];
      const screen = simToClient(cam, r, c.aim[0], c.aim[1]);
      const aim = pointerToSim(cam, r, screen.x, screen.y)!;
      sim.setInput(0, { ...emptyInput(1), ax: Math.round(aim.x), ay: Math.round(aim.y), b: BTN.r });
      sim.step();
      expect(h.cast?.slot).toBe('r');
      expect(Math.hypot(h.cast!.tx - c.aim[0], h.cast!.ty - c.aim[1])).toBeLessThan(1.5);
      // Facing (projectile and cone direction) points at the cursor.
      expect(Math.abs(h.angle - Math.atan2(c.aim[1] - h.y, c.aim[0] - h.x))).toBeLessThan(0.02);
    }
  });
});

describe('threat callouts', () => {
  function duel(enemy: HeroId) {
    const sim = new Simulation({ matchId: 1, seed: 1, mode: 'duel', seats: buildSeats(['cairn', 'wisp', 'loom', 'cairn', enemy, 'loom'], new Map([[1, 'me'], [4, 'foe']]), 'duel') });
    const me = sim.heroBySeat(1)!;
    const foe = sim.heroBySeat(4)!;
    me.x = 700; me.y = 560;
    foe.x = 950; foe.y = 560;
    return { sim, me, foe };
  }

  it('names the caster, ability and counter when an enemy telegraph covers you, and not otherwise', () => {
    const { sim, me } = duel('harrow');
    sim.setInput(4, { ...emptyInput(1), ax: 700, ay: 560, b: BTN.q });
    sim.step();
    let s = sim.snapshot();
    let t = threatsTo(s, s.heroes.find((h) => h.seat === 1)!);
    expect(t[0]).toMatchObject({ hero: 'harrow', slot: 'q', ability: 'Ram', tell: HEROES.harrow.tells.q });
    // Step out of the locked lane: the callout clears.
    me.y = 640;
    sim.step();
    s = sim.snapshot();
    t = threatsTo(s, s.heroes.find((h) => h.seat === 1)!);
    expect(t.filter((x) => x.slot === 'q')).toEqual([]);
  });

  it('cast shapes use the simulation hit extents', () => {
    const { sim } = duel('wisp');
    sim.setInput(4, { ...emptyInput(1), ax: 700, ay: 560, b: BTN.q });
    sim.step();
    const foe = sim.snapshot().heroes.find((h) => h.seat === 4)!;
    const shape = castShape(foe)!;
    expect(shape).toMatchObject({ k: 'line', len: HEROES.wisp.q.range, half: HEROES.wisp.q.radius });
    // Body overlap rule: centre within half-width + body radius.
    const r = HEROES.cairn.radius;
    expect(shapeCovers(shape, 700, 560 + HEROES.wisp.q.radius + r - 0.5, r)).toBe(true);
    expect(shapeCovers(shape, 700, 560 + HEROES.wisp.q.radius + r + 0.5, r)).toBe(false);
  });
});
