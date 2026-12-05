// Which enemy ability is about to hit the local hero, and how to answer it. Uses the same
// geometry as the simulation's hit tests, so a callout appears exactly when the danger is real.
import { HEROES, type HeroId, type Slot } from '../shared/tuning';
import { angleDiff, distToSegment } from '../shared/map';
import type { HeroSnap, Snapshot } from '../shared/types';

export interface Threat {
  /** Caster's entity id (0 for a zone whose owner is unknown). */
  id: number;
  hero: HeroId;
  slot: Slot;
  ability: string;
  /** What to do about it. */
  tell: string;
  /** 0..1 how close the hit is (cast progress / fuse progress); 1 = imminent. */
  urgency: number;
}

/** Hit shape of a telegraphed cast, in simulation units (the same extents the decals draw). */
export type CastShape =
  | { k: 'cone'; x: number; y: number; a: number; range: number; arc: number }
  | { k: 'circle'; x: number; y: number; r: number }
  | { k: 'line'; x: number; y: number; a: number; len: number; half: number };

/** The ground shape of a hero's current cast, or null for casts without a telegraph. */
export function castShape(h: HeroSnap): CastShape | null {
  const c = h.cast;
  if (!c) return null;
  const t = HEROES[h.h];
  const ab = t[c.s];
  switch (h.h) {
    case 'cairn':
      if (c.s === 'basic' || c.s === 'q') return { k: 'cone', x: h.x, y: h.y, a: c.a, range: ab.range, arc: (ab.arc * Math.PI) / 180 };
      if (c.s === 'r') return { k: 'circle', x: c.tx, y: c.ty, r: ab.radius };
      return null;
    case 'harrow':
      if (c.s === 'basic') return { k: 'cone', x: h.x, y: h.y, a: c.a, range: ab.range, arc: (ab.arc * Math.PI) / 180 };
      // The charge connects when bodies touch: Harrow's radius plus a small margin.
      if (c.s === 'q') return { k: 'line', x: h.x, y: h.y, a: c.a, len: ab.range, half: t.radius + 4 };
      if (c.s === 'r') return { k: 'circle', x: c.tx, y: c.ty, r: ab.radius };
      return null;
    case 'wisp':
      if (c.s === 'q') return { k: 'line', x: h.x, y: h.y, a: c.a, len: ab.range, half: ab.radius };
      return null;
    case 'tessel':
      if (c.s === 'r') return { k: 'line', x: h.x, y: h.y, a: c.a, len: ab.range, half: ab.radius };
      return null;
    default:
      return null;
  }
}

/** True when a body of radius r at (x, y) overlaps the shape (the simulation's hit rule). */
export function shapeCovers(s: CastShape, x: number, y: number, r: number): boolean {
  if (s.k === 'circle') return Math.hypot(x - s.x, y - s.y) <= s.r + r;
  if (s.k === 'line') {
    const ex = s.x + Math.cos(s.a) * s.len;
    const ey = s.y + Math.sin(s.a) * s.len;
    return distToSegment(x, y, s.x, s.y, ex, ey) <= s.half + r;
  }
  const d = Math.hypot(x - s.x, y - s.y);
  if (d > s.range + r) return false;
  if (d < 1) return true;
  const slack = Math.asin(Math.min(1, r / d));
  return Math.abs(angleDiff(Math.atan2(y - s.y, x - s.x), s.a)) <= s.arc + slack;
}

/** Enemy telegraphs, marks and fields that currently cover the given hero, most urgent first. */
export function threatsTo(view: Snapshot, me: HeroSnap): Threat[] {
  if (!me.alive) return [];
  const r = HEROES[me.h].radius;
  const out: Threat[] = [];
  for (const h of view.heroes) {
    if (h.t === me.t || !h.alive) continue;
    const t = HEROES[h.h];
    if (h.cast && h.cast.s !== 'basic') {
      const s = castShape(h);
      if (s && shapeCovers(s, me.x, me.y, r)) {
        out.push({ id: h.id, hero: h.h, slot: h.cast.s, ability: t[h.cast.s].name, tell: t.tells[h.cast.s] ?? 'move', urgency: h.cast.p });
      }
    }
    // A charge in flight still threatens anything along its remaining path.
    if (h.mo && h.mo.k === 'charge') {
      const len = Math.hypot(h.mo.tx - h.x, h.mo.ty - h.y);
      const s: CastShape = { k: 'line', x: h.x, y: h.y, a: Math.atan2(h.mo.ty - h.y, h.mo.tx - h.x), len, half: t.radius + 4 };
      if (len > 1 && shapeCovers(s, me.x, me.y, r)) out.push({ id: h.id, hero: h.h, slot: 'q', ability: t.q.name, tell: t.tells.q ?? 'move', urgency: 1 });
    }
  }
  const owner = (team: number, hero: HeroId) => view.heroes.find((h) => h.t === team && h.h === hero);
  for (const m of view.marks) {
    if (m.t === me.t) continue;
    const tess = owner(m.t, 'tessel');
    if (m.on === me.id) {
      out.push({ id: tess?.id ?? 0, hero: 'tessel', slot: 'r', ability: 'Brand', tell: 'Branded: keep away from allies', urgency: m.f >= 0 ? 1 : 0.5 });
      continue;
    }
    if (m.on) continue;
    if (Math.hypot(me.x - m.x, me.y - m.y) > m.r + r * 0.5) continue;
    if (m.f >= 0) out.push({ id: tess?.id ?? 0, hero: 'tessel', slot: 'e', ability: HEROES.tessel.e.name, tell: HEROES.tessel.tells.e!, urgency: 0.6 + 0.4 * m.f });
    else out.push({ id: tess?.id ?? 0, hero: 'tessel', slot: 'q', ability: HEROES.tessel.q.name, tell: HEROES.tessel.tells.q!, urgency: 0.3 });
  }
  for (const z of view.zones) {
    if (z.t === me.t || z.k !== 'mire') continue;
    if (Math.hypot(me.x - z.x, me.y - z.y) > z.r + r * 0.5) continue;
    const w = owner(z.t, 'wisp');
    out.push({ id: w?.id ?? 0, hero: 'wisp', slot: 'e', ability: HEROES.wisp.e.name, tell: HEROES.wisp.tells.e!, urgency: 0.2 });
  }
  return out.sort((a, b) => b.urgency - a.urgency);
}
