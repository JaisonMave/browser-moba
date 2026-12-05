// Map geometry shared by movement, projectiles, bots and rendering.
import { WORLD_H, WORLD_W, MATCH } from './tuning';

export interface Rect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** rock = tall terrain, wall = the low central cover. Both block movement and shots. */
  kind: 'rock' | 'wall';
}

export interface Vec {
  x: number;
  y: number;
}

/** Team 0 = West (left), team 1 = East (right). */
export type Team = 0 | 1;

export const LANE_Y = 560;
export const LANE_TOP = 452;
export const LANE_BOTTOM = 672;

export const CORE_POS: [Vec, Vec] = [
  { x: 115, y: 560 },
  { x: 1485, y: 560 },
];
export const TOWER_POS: [Vec, Vec] = [
  { x: 385, y: 560 },
  { x: 1215, y: 560 },
];
export const RELAY_POS: Vec = { x: 800, y: 230 };
export const ENTRANCES: [Vec, Vec] = [
  { x: 595, y: 390 },
  { x: 1005, y: 390 },
];

/** Hero spawn points, indexed by team then slot (0..2). Just behind each core. */
export const SPAWNS: [Vec[], Vec[]] = [
  [
    { x: 62, y: 478 },
    { x: 62, y: 642 },
    { x: 34, y: 560 },
  ],
  [
    { x: 1538, y: 478 },
    { x: 1538, y: 642 },
    { x: 1566, y: 560 },
  ],
];
export const SPAWN_PAD: [Vec, Vec] = [
  { x: 55, y: 560 },
  { x: 1545, y: 560 },
];

function mirror(r: Rect): Rect {
  return { x1: WORLD_W - r.x2, y1: r.y1, x2: WORLD_W - r.x1, y2: r.y2, kind: r.kind };
}

const WEST_ROCKS: Rect[] = [
  // Upper west cliff (everything above the lane west of the relay entrance)
  { x1: 0, y1: 0, x2: 545, y2: LANE_TOP - 12, kind: 'rock' },
  // Inner pillar between the west entrance and the central cover
  { x1: 648, y1: 330, x2: 722, y2: LANE_TOP - 12, kind: 'rock' },
];

export const RECTS: Rect[] = [
  ...WEST_ROCKS,
  ...WEST_ROCKS.map(mirror),
  // Basin ceiling above the relay
  { x1: 545, y1: 0, x2: 1055, y2: 84, kind: 'rock' },
  // Low central cover between midfield and the relay
  { x1: 720, y1: 365, x2: 880, y2: 415, kind: 'wall' },
  // Everything below the lane is cliff
  { x1: 0, y1: LANE_BOTTOM + 12, x2: WORLD_W, y2: WORLD_H, kind: 'rock' },
];

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

/** Push a circle out of all rects and keep it inside the world. Mutates p. */
export function resolveCircleRects(p: Vec, r: number): boolean {
  let hit = false;
  for (let iter = 0; iter < 2; iter++) {
    for (const rc of RECTS) {
      const cx = clamp(p.x, rc.x1, rc.x2);
      const cy = clamp(p.y, rc.y1, rc.y2);
      const dx = p.x - cx;
      const dy = p.y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= r * r) continue;
      hit = true;
      if (d2 > 1e-9) {
        const d = Math.sqrt(d2);
        p.x = cx + (dx / d) * r;
        p.y = cy + (dy / d) * r;
      } else {
        // Centre inside the rect: push out along the shallowest axis.
        const left = p.x - rc.x1;
        const right = rc.x2 - p.x;
        const top = p.y - rc.y1;
        const bottom = rc.y2 - p.y;
        const m = Math.min(left, right, top, bottom);
        if (m === left) p.x = rc.x1 - r;
        else if (m === right) p.x = rc.x2 + r;
        else if (m === top) p.y = rc.y1 - r;
        else p.y = rc.y2 + r;
      }
    }
  }
  p.x = clamp(p.x, r, WORLD_W - r);
  p.y = clamp(p.y, r, WORLD_H - r);
  return hit;
}

/** Push a circle out of another (solid, immovable) circle. */
export function resolveCircleCircle(p: Vec, r: number, c: Vec, cr: number): boolean {
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  const min = r + cr;
  const d2 = dx * dx + dy * dy;
  if (d2 >= min * min) return false;
  const d = Math.sqrt(d2);
  if (d < 1e-6) {
    p.y += min;
    return true;
  }
  p.x = c.x + (dx / d) * min;
  p.y = c.y + (dy / d) * min;
  return true;
}

export function pointInRects(x: number, y: number, pad = 0): boolean {
  for (const rc of RECTS) {
    if (x > rc.x1 - pad && x < rc.x2 + pad && y > rc.y1 - pad && y < rc.y2 + pad) return true;
  }
  return false;
}

/** Segment against axis-aligned rect (slab test), rect inflated by pad. */
export function segmentHitsRect(ax: number, ay: number, bx: number, by: number, rc: Rect, pad = 0): boolean {
  const x1 = rc.x1 - pad;
  const y1 = rc.y1 - pad;
  const x2 = rc.x2 + pad;
  const y2 = rc.y2 + pad;
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const p = [-dx, dx, -dy, dy];
  const q = [ax - x1, x2 - ax, ay - y1, y2 - ay];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

export function lineOfSight(ax: number, ay: number, bx: number, by: number, pad = 0): boolean {
  for (const rc of RECTS) if (segmentHitsRect(ax, ay, bx, by, rc, pad)) return false;
  return true;
}

/** Distance from point p to segment ab. */
export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function segmentsIntersect(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): boolean {
  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  return d1 * d2 <= 0 && d3 * d4 <= 0;
}

export function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function inRelay(x: number, y: number): boolean {
  return dist(x, y, RELAY_POS.x, RELAY_POS.y) <= MATCH.relayRadius;
}

// ---------------------------------------------------------------------------
// Navigation graph used by bots. Straight lines are used when clear.

export const NAV_NODES: Vec[] = [
  { x: 595, y: 560 }, // 0 west lane junction
  { x: 595, y: 405 }, // 1 west entrance
  { x: 600, y: 280 }, // 2 west basin
  { x: 800, y: 230 }, // 3 relay
  { x: 1000, y: 280 }, // 4 east basin
  { x: 1005, y: 405 }, // 5 east entrance
  { x: 1005, y: 560 }, // 6 east lane junction
  { x: 800, y: 560 }, // 7 midfield
  { x: 385, y: 500 }, // 8 west tower (north side)
  { x: 1215, y: 500 }, // 9 east tower (north side)
];
const NAV_EDGES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [0, 7], [7, 6], [0, 8], [6, 9],
];

const N = NAV_NODES.length;
const navDist: number[][] = [];
const navNext: number[][] = [];
(function buildNav() {
  for (let i = 0; i < N; i++) {
    navDist.push(new Array(N).fill(Infinity));
    navNext.push(new Array(N).fill(-1));
    navDist[i][i] = 0;
    navNext[i][i] = i;
  }
  for (const [a, b] of NAV_EDGES) {
    const d = dist(NAV_NODES[a].x, NAV_NODES[a].y, NAV_NODES[b].x, NAV_NODES[b].y);
    navDist[a][b] = navDist[b][a] = d;
    navNext[a][b] = b;
    navNext[b][a] = a;
  }
  for (let k = 0; k < N; k++)
    for (let i = 0; i < N; i++)
      for (let j = 0; j < N; j++)
        if (navDist[i][k] + navDist[k][j] < navDist[i][j]) {
          navDist[i][j] = navDist[i][k] + navDist[k][j];
          navNext[i][j] = navNext[i][k];
        }
})();

const NAV_PAD = 16;

/** Returns the next point to walk toward when travelling from `from` to `to`. */
export function navWaypoint(from: Vec, to: Vec): Vec {
  if (lineOfSight(from.x, from.y, to.x, to.y, NAV_PAD)) return to;
  let best = Infinity;
  let bestS = -1;
  let bestE = -1;
  for (let s = 0; s < N; s++) {
    const ns = NAV_NODES[s];
    if (!lineOfSight(from.x, from.y, ns.x, ns.y, NAV_PAD)) continue;
    const ds = dist(from.x, from.y, ns.x, ns.y);
    for (let e = 0; e < N; e++) {
      const ne = NAV_NODES[e];
      if (!lineOfSight(ne.x, ne.y, to.x, to.y, NAV_PAD)) continue;
      const total = ds + navDist[s][e] + dist(ne.x, ne.y, to.x, to.y);
      if (total < best) {
        best = total;
        bestS = s;
        bestE = e;
      }
    }
  }
  if (bestS < 0) return to;
  // Walk the path and pick the furthest node still visible from `from`.
  let target = bestS;
  let cur = bestS;
  while (cur !== bestE) {
    cur = navNext[cur][bestE];
    if (cur < 0) break;
    const n = NAV_NODES[cur];
    if (lineOfSight(from.x, from.y, n.x, n.y, NAV_PAD)) target = cur;
    else break;
  }
  const t = NAV_NODES[target];
  if (dist(from.x, from.y, t.x, t.y) < 12 && target !== bestE) {
    const nx = navNext[target][bestE];
    if (nx >= 0) return NAV_NODES[nx];
  }
  if (target === bestE && lineOfSight(from.x, from.y, to.x, to.y, NAV_PAD)) return to;
  return t;
}

export interface Circle {
  x: number;
  y: number;
  r: number;
}

/**
 * Bend a desired unit direction so a mover of radius r slides around solid circles
 * that lie ahead of it, choosing the tangent closest to where it wants to go.
 */
export function steerAroundCircles(px: number, py: number, r: number, dx: number, dy: number, circles: Circle[], lookahead = 70): Vec {
  for (const c of circles) {
    const ox = c.x - px;
    const oy = c.y - py;
    const od = Math.hypot(ox, oy);
    const clear = c.r + r + 4;
    if (od > clear + lookahead || od < 1e-6) continue;
    const along = ox * dx + oy * dy;
    if (along <= 0) continue;
    const perp = Math.abs(ox * dy - oy * dx);
    if (perp >= clear) continue;
    // Tangent candidates perpendicular to the obstacle direction.
    let tx = -oy / od;
    let ty = ox / od;
    if (tx * dx + ty * dy < 0) {
      tx = -tx;
      ty = -ty;
    }
    if (Math.abs(tx * dx + ty * dy) < 0.05) {
      // Dead ahead: break the tie toward the lane centre line.
      const toward = py <= c.y ? -1 : 1;
      tx = 0;
      ty = toward;
    }
    // Drift slightly away from the obstacle when hugging it.
    const push = od < clear + 2 ? 0.35 : 0;
    dx = tx - (ox / od) * push;
    dy = ty - (oy / od) * push;
    const l = Math.hypot(dx, dy) || 1;
    dx /= l;
    dy /= l;
  }
  return { x: dx, y: dy };
}
