// Authoritative fixed-step match simulation. Runs in the browser for practice
// and on the Node server for online rooms. No rendering, no timers, no I/O.
import {
  CONTROL, CORE, DASH, HEROES, MATCH, MINION, TICK_RATE, TOWER, UPGRADE, WORLD_H, WORLD_W,
  type AbilityTuning, type HeroId, type HeroTuning, type Slot,
} from './tuning';
import {
  CORE_POS, LANE_BOTTOM, LANE_TOP, LANE_Y, RECTS, SPAWNS, SPAWN_PAD, TOWER_POS,
  angleDiff, clamp, dist, distToSegment, inRelay, lineOfSight, pointInRects,
  resolveCircleCircle, resolveCircleRects, segmentsIntersect, steerAroundCircles, type Team,
} from './map';
import {
  BTN, emptyInput, type BarrierSnap, type HeroSnap, type InputCmd, type MarkSnap, type MatchConfig,
  type MatchResult, type MinionSnap, type MotionSnap, type ProjKind, type ProjSnap, type SimEvent,
  type Snapshot, type StructSnap, type ZoneKind, type ZoneSnap,
} from './types';
import { Rng } from './rng';
import { BotBrain } from './bots';

export { defaultSeats, seatTeam, buildSeats, DEFAULT_LINEUP } from './lineup';

export const sec = (s: number) => Math.round(s * TICK_RATE);

/** Minion health/damage multiplier for a wave spawned at match time `time` (seconds). */
export function minionGrowth(time: number): number {
  let g = 1 + MATCH.minionGrowthPerMinute * (time / 60);
  if (MATCH.lateSurgeAt > 0 && time > MATCH.lateSurgeAt) g += MATCH.lateSurgePerMinute * ((time - MATCH.lateSurgeAt) / 60);
  return g;
}

/** Movement multiplier while recovering from a cast. */
export const RECOVERY_MOVE = 0.75;

/**
 * One tick of walking: diagonal input is normalised so every direction moves at the same speed.
 * Shared by the authoritative simulation and client-side prediction.
 */
export function walkStep(p: { x: number; y: number }, mxIn: number, myIn: number, speed: number): void {
  let mx = clamp(Math.round(mxIn), -1, 1);
  let my = clamp(Math.round(myIn), -1, 1);
  if (mx === 0 && my === 0) return;
  const l = Math.hypot(mx, my);
  mx /= l;
  my /= l;
  p.x += (mx * speed) / TICK_RATE;
  p.y += (my * speed) / TICK_RATE;
}

/** Collision against solid structures (circles) and terrain, shared with prediction. */
export function collideSolid(p: { x: number; y: number }, r: number, solids: { x: number; y: number; r: number }[]): void {
  for (const s of solids) resolveCircleCircle(p, r, s, s.r);
  resolveCircleRects(p, r);
}

/**
 * Where a ground-targeted landing (Harrow's Breakline) really ends: pushed out of terrain,
 * solid structures and the map edge. Telegraphs show this point, so they match the hit.
 */
export function landingPoint(fromX: number, fromY: number, x: number, y: number, r: number, solids: { x: number; y: number; r: number }[]): { x: number; y: number } {
  // Walk back along the leap from the aimed point until the body fits on open ground inside the
  // world: a leap aimed into a cliff lands at its edge, never inside it.
  const len = Math.hypot(x - fromX, y - fromY);
  const steps = Math.max(1, Math.ceil(len / 4));
  let p = { x: fromX, y: fromY };
  for (let i = steps; i >= 0; i--) {
    const t = i / steps;
    const q = { x: fromX + (x - fromX) * t, y: fromY + (y - fromY) * t };
    if (q.x < r || q.x > WORLD_W - r || q.y < r || q.y > WORLD_H - r) continue;
    if (circleInRects(q.x, q.y, r)) continue;
    p = q;
    break;
  }
  collideSolid(p, r, solids);
  return p;
}

/** True when a circle overlaps any terrain rect. */
function circleInRects(x: number, y: number, r: number): boolean {
  for (const rc of RECTS) {
    const cx = clamp(x, rc.x1, rc.x2);
    const cy = clamp(y, rc.y1, rc.y2);
    if ((x - cx) ** 2 + (y - cy) ** 2 < r * r) return true;
  }
  return false;
}

export interface Shield {
  amt: number;
  until: number;
}

/** A shove in progress: the unit is moved a fixed step each tick and cannot act. */
export interface Knock {
  vx: number;
  vy: number;
  ticks: number;
  total: number;
  /** Hero credited for a wall slam (0 = none). */
  src: number;
}

interface UnitBase {
  id: number;
  team: Team;
  x: number;
  y: number;
  r: number;
  hp: number;
  maxHp: number;
  shields: Shield[];
  alive: boolean;
  slowUntil: number;
  slowMul: number;
  staggerUntil: number;
  rootUntil: number;
  knock: Knock | null;
}

export interface CastState {
  slot: Slot;
  ticks: number;
  total: number;
  angle: number;
  tx: number;
  ty: number;
}

/** Harrow's committed movement: a charge along a locked line, or a leap to a landing point. */
export interface Motion {
  kind: 'charge' | 'leap';
  ticks: number;
  total: number;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  dx: number;
  dy: number;
}

export interface HeroState extends UnitBase {
  kind: 'hero';
  seat: number;
  spawnIdx: number;
  heroId: HeroId;
  tune: HeroTuning;
  name: string;
  bot: boolean;
  aimX: number;
  aimY: number;
  angle: number;
  cd: Record<Slot | 'dash', number>;
  cast: CastState | null;
  recover: number;
  dashTicks: number;
  dashDx: number;
  dashDy: number;
  volleyLeft: number;
  volleyNext: number;
  motion: Motion | null;
  braceUntil: number;
  respawnTick: number;
  upgrade: number;
  input: InputCmd;
  lastSeq: number;
  lastHitBy: number;
  lastHitTick: number;
  /** Last tick this hero took damage from any source. */
  lastDamagedTick: number;
  /** Observed velocity over the previous tick (units/s). Bots read this, never another hero's input. */
  velX: number;
  velY: number;
  towerAggroUntil: number;
  stats: { kills: number; deaths: number; damage: number; healing: number };
}

export interface MinionState extends UnitBase {
  kind: 'minion';
  targetId: number;
  atkCd: number;
  windup: number;
  retarget: number;
  laneY: number;
  /** Side (+1 south / -1 north) the centre minion takes around a structure; same for both teams. */
  bypass: number;
  damage: number;
}

export interface StructState extends UnitBase {
  kind: 'tower' | 'core';
  targetId: number;
  atkCd: number;
  fortified: boolean;
  protectedFlag: boolean;
  /** Tick at which a fallen tower may rebuild (0 = it will not). */
  rebuildAt: number;
  rebuilt: boolean;
}

export type Unit = HeroState | MinionState | StructState;

export interface Projectile {
  id: number;
  kind: ProjKind;
  team: Team;
  owner: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  travel: number;
  range: number;
  r: number;
  damage: number;
  pierce: boolean;
  /** Passes through minions and structures (Tessel's Brand). */
  heroOnly: boolean;
  hit: Set<number>;
  targetId: number;
  heal: number;
  dead: boolean;
}

export interface Zone {
  id: number;
  kind: ZoneKind;
  team: Team;
  owner: number;
  x: number;
  y: number;
  r: number;
  ticks: number;
  total: number;
  power: number;
  amount: number;
}

export interface Barrier {
  id: number;
  team: Team;
  owner: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  ticks: number;
  total: number;
}

/** Tessel's mark: on the ground, or carried by a Branded hero (`on`). */
export interface Mark {
  id: number;
  team: Team;
  owner: number;
  x: number;
  y: number;
  r: number;
  ticks: number;
  total: number;
  /** Ticks left on the Ignite fuse, or -1 when not triggered. */
  fuse: number;
  fuseTotal: number;
  on: number;
}

export interface RelayState {
  open: boolean;
  opensAt: number;
  progress: number;
  capTeam: number;
  contested: boolean;
  reward: [boolean, boolean];
  captures: [number, number];
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;
const SLOT_BIT: Record<Slot, number> = { basic: BTN.basic, q: BTN.q, e: BTN.e, r: BTN.r };

export class Simulation {
  readonly config: MatchConfig;
  readonly rng: Rng;
  tick = 0;
  heroes: HeroState[] = [];
  minions: MinionState[] = [];
  structs: StructState[] = [];
  projs: Projectile[] = [];
  zones: Zone[] = [];
  barriers: Barrier[] = [];
  marks: Mark[] = [];
  relay: RelayState;
  result: MatchResult | null = null;
  upgradeOpen = false;
  shieldedWaves: [number, number] = [0, 0];
  towerDown: [number | null, number | null] = [null, null];
  /** Breach waves spawned so far by each team (counts the window after the enemy tower fell). */
  breachWaves: [number, number] = [0, 0];
  /** Towers rebuilt per team. */
  rebuilds: [number, number] = [0, 0];
  private nextId = 1;
  private byId = new Map<number, Unit>();
  private events: SimEvent[] = [];
  private brains = new Map<number, BotBrain>();
  /** Effects queued while heroes act, resolved after every hero has moved (order-independent). */
  private deferred: (() => void)[] = [];

  constructor(config: MatchConfig) {
    this.config = config;
    this.rng = new Rng(config.seed);
    const duel = config.mode === 'duel';
    this.relay = {
      open: false,
      opensAt: duel ? Number.POSITIVE_INFINITY : sec(MATCH.relayOpenAt),
      progress: 0,
      capTeam: -1,
      contested: false,
      reward: [false, false],
      captures: [0, 0],
    };
    if (!duel) {
      for (const team of [0, 1] as Team[]) {
        this.addStruct('tower', team, TOWER_POS[team].x, TOWER_POS[team].y, TOWER.radius, TOWER.maxHp);
        this.addStruct('core', team, CORE_POS[team].x, CORE_POS[team].y, CORE.radius, CORE.maxHp);
      }
    }
    for (const sc of config.seats) {
      const tune = HEROES[sc.hero];
      const spawnIdx = sc.seat % 3;
      const id = this.nextId++;
      const h: HeroState = {
        kind: 'hero', id, team: sc.team, seat: sc.seat, spawnIdx, heroId: sc.hero, tune, name: sc.name,
        bot: sc.bot, x: 0, y: 0, r: tune.radius, hp: tune.maxHp, maxHp: tune.maxHp, shields: [], alive: true,
        slowUntil: 0, slowMul: 1, staggerUntil: 0, rootUntil: 0, knock: null,
        aimX: 800, aimY: LANE_Y, angle: sc.team === 0 ? 0 : Math.PI,
        cd: { basic: 0, q: 0, e: 0, r: 0, dash: 0 }, cast: null, recover: 0, dashTicks: 0, dashDx: 0, dashDy: 0,
        volleyLeft: 0, volleyNext: 0, motion: null, braceUntil: 0, respawnTick: 0, upgrade: 0,
        input: emptyInput(), lastSeq: 0,
        lastHitBy: 0, lastHitTick: -9999, lastDamagedTick: -9999, towerAggroUntil: 0, velX: 0, velY: 0,
        stats: { kills: 0, deaths: 0, damage: 0, healing: 0 },
      };
      this.placeAtSpawn(h);
      this.heroes.push(h);
      this.byId.set(id, h);
    }
  }

  // ---------------------------------------------------------------------------
  // Public API

  get time(): number {
    return this.tick / TICK_RATE;
  }

  heroBySeat(seat: number): HeroState | undefined {
    return this.heroes.find((h) => h.seat === seat);
  }

  unit(id: number): Unit | undefined {
    return this.byId.get(id);
  }

  /** Apply a human command for a seat. Stale or out-of-order commands are ignored. */
  setInput(seat: number, cmd: InputCmd): boolean {
    const h = this.heroBySeat(seat);
    if (!h || h.bot) return false;
    if (cmd.seq <= h.lastSeq) return false;
    h.lastSeq = cmd.seq;
    // Accumulate pressed buttons so a tap between ticks is never lost.
    const pending = h.input.b;
    h.input = { ...cmd, b: cmd.b | pending, up: cmd.up || h.input.up };
    return true;
  }

  /** Hand a seat to a bot (disconnect) or back to a human (reconnect). */
  setBot(seat: number, bot: boolean, name?: string): void {
    const h = this.heroBySeat(seat);
    if (!h) return;
    h.bot = bot;
    if (name) h.name = name;
    // Clear held movement so the hero never keeps walking on its own.
    h.input = emptyInput(0);
    // A new controller starts its own sequence numbers.
    h.lastSeq = 0;
    if (!bot) this.brains.delete(seat);
  }

  step(): void {
    if (this.result) return;
    this.tick++;
    const t = this.tick;

    // 1. Inputs (bots think using the previous tick's state)
    for (const h of this.heroes) {
      if (h.bot) {
        let brain = this.brains.get(h.seat);
        if (!brain) {
          brain = new BotBrain(h.seat, this.config.seed * 31 + h.seat * 977);
          this.brains.set(h.seat, brain);
        }
        h.input = brain.think(this, h);
      }
    }

    // 2. Timed events
    if (this.config.mode === 'match') {
      const first = sec(MATCH.firstWave);
      const interval = sec(MATCH.waveInterval);
      if (t >= first && (t - first) % interval === 0) this.spawnWave(t);
      if (!this.upgradeOpen && t >= sec(MATCH.upgradeAt)) {
        this.upgradeOpen = true;
        this.emit({ e: 'upgradeOffer' });
      }
    }

    // Units are processed in alternating order (West-first on even ticks, East-first on odd
    // ticks) so that "who acts first within a tick" never systematically favours one side.
    const fwd = t % 2 === 0;
    const ord = <T,>(a: T[]): T[] => (fwd ? a : [...a].reverse());

    // 3. Heroes: act and move, then resolve their effects against the same positions.
    const before = this.heroes.map((h) => [h.x, h.y]);
    for (const h of ord(this.heroes)) this.updateHero(h);
    this.heroes.forEach((h, i) => {
      h.velX = (h.x - before[i][0]) * TICK_RATE;
      h.velY = (h.y - before[i][1]) * TICK_RATE;
    });
    const queued = this.deferred;
    this.deferred = [];
    for (const fn of queued) fn();
    // 4. Minions
    for (const m of ord(this.minions)) this.updateMinion(m);
    this.separateMinions();
    // 5. Structures
    for (const s of ord(this.structs)) this.updateStruct(s);
    // 6. Projectiles
    for (const p of ord(this.projs)) this.updateProjectile(p);
    this.projs = this.projs.filter((p) => !p.dead);
    // 7. Zones, barriers and marks
    for (const z of ord(this.zones)) this.updateZone(z);
    this.zones = this.zones.filter((z) => z.ticks > 0);
    for (const b of this.barriers) b.ticks--;
    this.barriers = this.barriers.filter((b) => b.ticks > 0);
    this.updateMarks();
    // 8. Relay
    this.updateRelay();
    // 9. Spawn pad regeneration
    for (const h of this.heroes) {
      if (!h.alive || h.hp <= 0) continue;
      const pad = SPAWN_PAD[h.team];
      if (dist(h.x, h.y, pad.x, pad.y) <= MATCH.spawnPadRadius && this.tick - h.lastDamagedTick > sec(MATCH.spawnRegenSafeSeconds)) {
        h.hp = Math.min(h.maxHp, h.hp + (h.maxHp * MATCH.spawnRegen) / TICK_RATE);
      }
    }
    // 10. Resolve deaths simultaneously, then check the end condition once.
    this.resolveDeaths();
    this.checkEnd();
    // Clear the accumulated button presses for humans; held buttons are re-sent by the client.
    for (const h of this.heroes) if (!h.bot) h.input = { ...h.input, b: 0, up: 0 };
  }

  /** Builds a render/network snapshot and drains events gathered since the previous snapshot. */
  snapshot(): Snapshot {
    const t = this.tick;
    const heroes: HeroSnap[] = this.heroes.map((h) => {
      const cdMax = this.cdMaxSeconds(h);
      return {
        id: h.id, seat: h.seat, t: h.team, h: h.heroId, n: h.name, bot: h.bot,
        x: round1(h.x), y: round1(h.y), hp: Math.ceil(Math.max(0, h.hp)), mhp: h.maxHp,
        sh: Math.round(this.shieldTotal(h)), a: round2(h.angle), alive: h.alive,
        rs: h.alive ? 0 : round1(Math.max(0, (h.respawnTick - t) / TICK_RATE)),
        cast: h.cast
          ? { s: h.cast.slot, p: round2(1 - h.cast.ticks / h.cast.total), a: round2(h.cast.angle), tx: round1(h.cast.tx), ty: round1(h.cast.ty) }
          : null,
        rec: h.recover > 0,
        cd: [h.cd.basic, h.cd.q, h.cd.e, h.cd.r, h.cd.dash].map((c) => round1(c / TICK_RATE)),
        cdMax,
        stg: h.staggerUntil > t, slow: h.slowUntil > t, root: h.rootUntil > t, brace: h.braceUntil > t,
        mo: this.motionSnap(h),
        dash: h.dashTicks > 0,
        up: h.upgrade, upOffer: this.upgradeOpen && h.upgrade === 0,
        k: h.stats.kills, d: h.stats.deaths, dmg: Math.round(h.stats.damage), heal: Math.round(h.stats.healing),
      };
    });
    const minions: MinionSnap[] = this.minions.map((m) => ({
      id: m.id, t: m.team, x: round1(m.x), y: round1(m.y), hp: Math.ceil(Math.max(0, m.hp)), mhp: m.maxHp,
      sh: Math.round(this.shieldTotal(m)), w: m.windup >= 0 ? round2(1 - m.windup / sec(MINION.windup)) : -1,
    }));
    const structs: StructSnap[] = this.structs.map((s) => ({
      id: s.id, k: s.kind, t: s.team, x: s.x, y: s.y, hp: Math.ceil(Math.max(0, s.hp)), mhp: s.maxHp,
      alive: s.alive, prot: s.protectedFlag, fort: s.fortified, tg: s.targetId,
      rb: !s.alive && s.rebuildAt > 0 ? round1(Math.max(0, (s.rebuildAt - t) / TICK_RATE)) : -1,
    }));
    const projs: ProjSnap[] = this.projs.map((p) => ({
      id: p.id, k: p.kind, t: p.team, x: round1(p.x), y: round1(p.y), a: round2(Math.atan2(p.vy, p.vx)), r: p.r,
    }));
    const zones: ZoneSnap[] = this.zones.map((z) => ({
      id: z.id, k: z.kind, t: z.team, x: round1(z.x), y: round1(z.y), r: round1(z.r), p: round2(z.ticks / z.total),
    }));
    const barriers: BarrierSnap[] = this.barriers.map((b) => ({
      id: b.id, t: b.team, x1: round1(b.x1), y1: round1(b.y1), x2: round1(b.x2), y2: round1(b.y2), p: round2(b.ticks / b.total),
    }));
    const marks: MarkSnap[] = this.marks.map((m) => ({
      id: m.id, t: m.team, x: round1(m.x), y: round1(m.y), r: m.r, p: round2(m.ticks / m.total),
      f: m.fuse >= 0 ? round2(1 - m.fuse / m.fuseTotal) : -1, on: m.on,
    }));
    const events = this.events;
    this.events = [];
    return {
      matchId: this.config.matchId,
      mode: this.config.mode,
      tick: t,
      time: round2(this.time),
      heroes, minions, structs, projs, zones, barriers, marks,
      relay: {
        open: this.relay.open,
        opensIn: this.relay.open ? 0 : round1(Math.max(0, (this.relay.opensAt - t) / TICK_RATE)),
        prog: round2(this.relay.progress / sec(MATCH.relayCaptureSeconds)),
        cap: this.relay.capTeam,
        contested: this.relay.contested,
        reward: [this.relay.reward[0], this.relay.reward[1]],
        captures: [this.relay.captures[0], this.relay.captures[1]],
      },
      nextWave: this.config.mode === 'match' ? round1(this.secondsToNextWave()) : -1,
      upgradeOpen: this.upgradeOpen,
      events,
      result: this.result,
    };
  }

  private motionSnap(h: HeroState): MotionSnap | null {
    if (h.motion) {
      const m = h.motion;
      return { k: m.kind, p: round2(1 - m.ticks / m.total), tx: round1(m.tx), ty: round1(m.ty) };
    }
    if (h.knock) {
      const k = h.knock;
      return { k: 'knock', p: round2(1 - k.ticks / k.total), tx: round1(h.x + k.vx * k.ticks), ty: round1(h.y + k.vy * k.ticks) };
    }
    return null;
  }

  secondsToNextWave(): number {
    const first = sec(MATCH.firstWave);
    const interval = sec(MATCH.waveInterval);
    if (this.tick < first) return (first - this.tick) / TICK_RATE;
    const since = (this.tick - first) % interval;
    return (interval - since) / TICK_RATE;
  }

  shieldTotal(u: UnitBase): number {
    let s = 0;
    for (const sh of u.shields) s += sh.amt;
    return s;
  }

  heroesOf(team: Team): HeroState[] {
    return this.heroes.filter((h) => h.team === team);
  }

  tower(team: Team): StructState | undefined {
    return this.structs.find((s) => s.kind === 'tower' && s.team === team);
  }

  core(team: Team): StructState | undefined {
    return this.structs.find((s) => s.kind === 'core' && s.team === team);
  }

  /** True once a team's own tower has fallen (comeback levers key off this). */
  towerLost(team: Team): boolean {
    const tw = this.tower(team);
    return !!tw && !tw.alive;
  }

  /** Wave strength bonus this team currently earns from a destroyed enemy tower. */
  breachBonusFor(team: Team, consume = false): number {
    if (!this.towerLost((1 - team) as Team)) return 0;
    const n = this.breachWaves[team];
    if (consume) this.breachWaves[team]++;
    if (n < MATCH.breachWaves) return MATCH.breachBonus;
    return MATCH.breachLasting;
  }

  respawnSecondsFor(team: Team): number {
    return this.towerLost(team) ? MATCH.defenderRespawnSeconds : MATCH.respawnSeconds;
  }

  /** Wave-shield fraction a relay capture earns this team. */
  relayShieldFor(team: Team): number {
    return this.towerLost(team) ? MATCH.relayComebackShield : MATCH.relayShieldFraction;
  }

  /** Marks (ground and Brands) a hero could Ignite right now. */
  marksOf(h: HeroState): Mark[] {
    return this.marks.filter((m) => m.owner === h.id);
  }

  /** Solid circles heroes collide with. */
  solids(): StructState[] {
    return this.structs.filter((s) => s.alive);
  }

  // ---------------------------------------------------------------------------
  // Internals

  private emit(ev: SimEvent): void {
    this.events.push(ev);
    // Guard against unbounded growth if nobody drains (e.g. headless tests).
    if (this.events.length > 4000) this.events.splice(0, this.events.length - 2000);
  }

  private addStruct(kind: 'tower' | 'core', team: Team, x: number, y: number, r: number, hp: number): void {
    const id = this.nextId++;
    const s: StructState = {
      kind, id, team, x, y, r, hp, maxHp: hp, shields: [], alive: true, slowUntil: 0, slowMul: 1, staggerUntil: 0,
      rootUntil: 0, knock: null,
      targetId: 0, atkCd: 0, fortified: true, protectedFlag: kind === 'core', rebuildAt: 0, rebuilt: false,
    };
    this.structs.push(s);
    this.byId.set(id, s);
  }

  private placeAtSpawn(h: HeroState): void {
    if (this.config.mode === 'duel') {
      h.x = h.team === 0 ? 560 : 1040;
      h.y = LANE_Y + (h.spawnIdx - 1) * 60;
    } else {
      const sp = SPAWNS[h.team][h.spawnIdx];
      h.x = sp.x;
      h.y = sp.y;
    }
    h.angle = h.team === 0 ? 0 : Math.PI;
  }

  cdMaxSeconds(h: HeroState): number[] {
    return [
      h.tune.basic.cooldown,
      h.tune.q.cooldown * (h.upgrade === 1 ? UPGRADE.qCooldownMult : 1),
      h.tune.e.cooldown,
      h.tune.r.cooldown,
      DASH.cooldown,
    ];
  }

  // --- Crowd control ---------------------------------------------------------

  /** Brace (and a hero in mid-leap) ignores stagger, roots and shoves. */
  unstoppable(u: Unit): boolean {
    return u.kind === 'hero' && (u.braceUntil > this.tick || u.motion?.kind === 'leap');
  }

  stagger(u: Unit, ticks: number): void {
    if (u.kind === 'tower' || u.kind === 'core' || ticks <= 0 || this.unstoppable(u)) return;
    u.staggerUntil = Math.max(u.staggerUntil, this.tick + ticks);
    if (u.kind === 'hero' && u.motion?.kind === 'charge') u.motion = null;
  }

  root(u: Unit, ticks: number): void {
    if (u.kind === 'tower' || u.kind === 'core' || ticks <= 0 || this.unstoppable(u)) return;
    u.rootUntil = Math.max(u.rootUntil, this.tick + ticks);
  }

  /**
   * Shove a hero `distance` units along (dx, dy) over CONTROL.knockSeconds, then stagger it for
   * `after` ticks. Terrain, structures or the map edge end the shove early in a wall slam.
   */
  knock(u: Unit, dx: number, dy: number, distance: number, after: number, src: HeroState | null): boolean {
    if (u.kind !== 'hero' || !u.alive || this.unstoppable(u)) return false;
    const l = Math.hypot(dx, dy) || 1;
    const ticks = Math.max(1, sec(CONTROL.knockSeconds));
    u.knock = { vx: (dx / l) * (distance / ticks), vy: (dy / l) * (distance / ticks), ticks, total: ticks, src: src ? src.id : 0 };
    u.staggerUntil = Math.max(u.staggerUntil, this.tick + ticks + after);
    u.cast = null;
    u.dashTicks = 0;
    u.volleyLeft = 0;
    u.motion = null;
    return true;
  }

  /** Advance a shove one tick; a wall, structure or the map edge ends it in a slam. */
  private stepKnock(u: HeroState): void {
    const k = u.knock!;
    const wantX = u.x + k.vx;
    const wantY = u.y + k.vy;
    u.x = wantX;
    u.y = wantY;
    this.collideUnit(u);
    // Anything that pushed the unit back against the shove is a wall.
    const back = ((wantX - u.x) * k.vx + (wantY - u.y) * k.vy) / (Math.hypot(k.vx, k.vy) || 1);
    if (back > 0.5) {
      u.knock = null;
      u.staggerUntil = Math.max(u.staggerUntil, this.tick + sec(CONTROL.wallSlamStagger));
      const src = k.src ? (this.byId.get(k.src) as HeroState | undefined) : undefined;
      this.damage(u, CONTROL.wallSlamDamage, src ?? null);
      this.emit({ e: 'impact', k: 'wall', x: Math.round(u.x), y: Math.round(u.y), r: u.r, t: src ? src.team : u.team });
      return;
    }
    k.ticks--;
    if (k.ticks <= 0) u.knock = null;
  }

  // --- Heroes ----------------------------------------------------------------

  private updateHero(h: HeroState): void {
    const t = this.tick;
    if (!h.alive) {
      if (h.upgrade === 0 && this.upgradeOpen && (h.input.up === 1 || h.input.up === 2)) this.applyUpgrade(h, h.input.up);
      if (t >= h.respawnTick) {
        h.alive = true;
        h.hp = h.maxHp;
        h.shields = [];
        this.placeAtSpawn(h);
        this.emit({ e: 'respawn', id: h.id });
      }
      return;
    }
    // Expire shields
    if (h.shields.length) h.shields = h.shields.filter((s) => s.until > t && s.amt > 0.01);
    // Cooldowns
    for (const k of ['basic', 'q', 'e', 'r', 'dash'] as const) if (h.cd[k] > 0) h.cd[k]--;

    const inp = h.input;
    // Aim always follows the mouse, even while moving or winding up.
    if (Number.isFinite(inp.ax) && Number.isFinite(inp.ay)) {
      h.aimX = inp.ax;
      h.aimY = inp.ay;
      const dx = inp.ax - h.x;
      const dy = inp.ay - h.y;
      if (dx * dx + dy * dy > 1) h.angle = Math.atan2(dy, dx);
    }
    if (h.upgrade === 0 && this.upgradeOpen && (inp.up === 1 || inp.up === 2)) this.applyUpgrade(h, inp.up);

    // Being shoved overrides everything else.
    if (h.knock) {
      this.stepKnock(h);
      return;
    }
    // Committed movement (Harrow's charge or leap).
    if (h.motion) {
      this.stepMotion(h);
      if (h.motion) return;
    }

    const staggered = h.staggerUntil > t;
    const rooted = h.rootUntil > t;
    if (staggered) {
      h.cast = null;
      h.dashTicks = 0;
      h.volleyLeft = 0;
    }
    if (rooted) h.dashTicks = 0;

    // Wind-up progression
    if (h.cast) {
      if (h.heroId === 'wisp' && h.cast.slot === 'q') h.cast.angle = h.angle; // charged shot tracks aim
      h.cast.ticks--;
      if (h.cast.ticks <= 0) {
        const c = h.cast;
        h.cast = null;
        this.deferred.push(() => this.execute(h, c.slot, c.angle, c.tx, c.ty));
        h.recover = Math.max(h.recover, sec(h.tune[c.slot].recovery));
      }
    } else if (h.recover > 0) {
      h.recover--;
    }

    // Volley (Wisp R) fires over several ticks
    if (h.volleyLeft > 0 && !staggered && t >= h.volleyNext) {
      const ab = h.tune.r;
      const a = h.angle + (this.rng.next() - 0.5) * 0.1;
      this.deferred.push(() => this.fireProjectile(h, 'flurry', a, ab));
      h.volleyLeft--;
      h.volleyNext = t + Math.max(1, Math.round(sec(ab.duration) / ab.count));
    }

    // New actions
    if (!staggered) {
      const busy = h.cast !== null || h.recover > 0 || h.volleyLeft > 0 || h.motion !== null;
      if ((inp.b & BTN.dash) && h.cd.dash === 0 && h.dashTicks === 0 && !busy && !rooted) {
        let dx = inp.mx;
        let dy = inp.my;
        if (dx === 0 && dy === 0) {
          dx = Math.cos(h.angle);
          dy = Math.sin(h.angle);
        }
        const l = Math.hypot(dx, dy) || 1;
        h.dashDx = dx / l;
        h.dashDy = dy / l;
        h.dashTicks = Math.max(1, sec(DASH.duration));
        h.cd.dash = sec(DASH.cooldown);
        this.emit({ e: 'cast', id: h.id, s: 'dash', h: h.heroId, x: h.x, y: h.y });
      } else if (!busy && h.dashTicks === 0) {
        for (const slot of ['r', 'q', 'e', 'basic'] as Slot[]) {
          if ((inp.b & SLOT_BIT[slot]) && h.cd[slot] === 0 && this.canCast(h, slot)) {
            this.startCast(h, slot);
            break;
          }
        }
      }
    }

    // Movement
    if (staggered) return;
    if (h.dashTicks > 0) {
      const step = DASH.speed / TICK_RATE;
      h.x += h.dashDx * step;
      h.y += h.dashDy * step;
      h.dashTicks--;
    } else if (!rooted) {
      let speed = h.tune.speed;
      if (h.slowUntil > t) speed *= h.slowMul;
      if (h.braceUntil > t) speed *= CONTROL.braceMove;
      if (h.cast) speed *= h.tune[h.cast.slot].castMove;
      else if (h.recover > 0) speed *= RECOVERY_MOVE;
      walkStep(h, inp.mx, inp.my, speed);
    }
    this.collideUnit(h);
    this.faceAim(h);
  }

  /** Abilities that need a condition beyond their cooldown. */
  canCast(h: HeroState, slot: Slot): boolean {
    if (h.heroId === 'harrow' && (slot === 'q' || slot === 'r') && h.rootUntil > this.tick) return false;
    if (h.heroId === 'tessel' && slot === 'e') return this.marks.some((m) => m.owner === h.id && m.fuse < 0);
    return true;
  }

  private stepMotion(h: HeroState): void {
    const m = h.motion!;
    if (m.kind === 'leap') {
      m.ticks--;
      const p = 1 - m.ticks / m.total;
      h.x = m.sx + (m.tx - m.sx) * p;
      h.y = m.sy + (m.ty - m.sy) * p;
      if (m.ticks <= 0) {
        h.motion = null;
        h.x = m.tx;
        h.y = m.ty;
        this.collideUnit(h);
        this.deferred.push(() => this.landImpact(h));
      }
      return;
    }
    // Charge: a rooted Harrow stops where it stands.
    if (h.rootUntil > this.tick) {
      h.motion = null;
      return;
    }
    const ab = h.tune.q;
    const stepLen = ab.speed / TICK_RATE;
    const sub = Math.max(1, Math.ceil(stepLen / 8));
    for (let i = 0; i < sub && h.motion; i++) {
      const ox = h.x;
      const oy = h.y;
      const wantX = ox + (m.dx * stepLen) / sub;
      const wantY = oy + (m.dy * stepLen) / sub;
      // An enemy Weave stops the charge.
      if (this.barriers.some((b) => b.team !== h.team && (segmentsIntersect(ox, oy, wantX, wantY, b.x1, b.y1, b.x2, b.y2) || distToSegment(wantX, wantY, b.x1, b.y1, b.x2, b.y2) < h.r * 0.6))) {
        this.emit({ e: 'blocked', x: Math.round(ox), y: Math.round(oy) });
        h.motion = null;
        break;
      }
      h.x = wantX;
      h.y = wantY;
      this.collideUnit(h);
      const back = (wantX - h.x) * m.dx + (wantY - h.y) * m.dy;
      for (const o of this.heroes) {
        if (o.team === h.team || !o.alive || o.hp <= 0) continue;
        if (dist(o.x, o.y, h.x, h.y) > o.r + h.r + 4) continue;
        h.motion = null;
        const dx = m.dx;
        const dy = m.dy;
        this.deferred.push(() => this.ramHit(h, o, dx, dy));
        break;
      }
      if (h.motion && back > 0.5) h.motion = null; // hit terrain, a structure or the map edge
    }
    if (h.motion) {
      m.ticks--;
      if (m.ticks <= 0) h.motion = null;
    }
  }

  private ramHit(h: HeroState, o: HeroState, dx: number, dy: number): void {
    if (!o.alive) return;
    const ab = h.tune.q;
    this.damage(o, ab.damage, h);
    this.emit({ e: 'impact', k: 'ram', x: Math.round(o.x), y: Math.round(o.y), r: o.r + 10, t: h.team });
    this.knock(o, dx, dy, ab.amount, sec(ab.duration), h);
  }

  private landImpact(h: HeroState): void {
    const ab = h.tune.r;
    this.emit({ e: 'impact', k: 'land', x: Math.round(h.x), y: Math.round(h.y), r: ab.radius, t: h.team });
    for (const u of [...this.heroes, ...this.minions]) {
      if (u.team === h.team || !u.alive || u.hp <= 0) continue;
      const d = dist(u.x, u.y, h.x, h.y);
      if (d > ab.radius + u.r) continue;
      this.damage(u, ab.damage, h);
      if (u.kind === 'hero') {
        const dx = d > 1 ? u.x - h.x : Math.cos(h.angle);
        const dy = d > 1 ? u.y - h.y : Math.sin(h.angle);
        if (!this.knock(u, dx, dy, ab.amount, sec(ab.duration), h)) this.stagger(u, sec(ab.duration));
      } else this.stagger(u, sec(ab.duration));
    }
  }

  private faceAim(h: HeroState): void {
    const dx = h.aimX - h.x;
    const dy = h.aimY - h.y;
    if (dx * dx + dy * dy > 1) h.angle = Math.atan2(dy, dx);
  }

  private collideUnit(u: UnitBase): void {
    collideSolid(u, u.r, this.structs.filter((s) => s.alive && s !== u));
  }

  private applyUpgrade(h: HeroState, choice: number): void {
    h.upgrade = choice;
    if (choice === 1) h.cd.q = Math.min(h.cd.q, Math.round(sec(h.tune.q.cooldown) * UPGRADE.qCooldownMult));
    this.emit({ e: 'upgrade', id: h.id, choice });
  }

  /** Clamp a targeted point to the ability range. */
  private targetPoint(h: HeroState, ab: AbilityTuning): { tx: number; ty: number } {
    let dx = h.aimX - h.x;
    let dy = h.aimY - h.y;
    const d = Math.hypot(dx, dy);
    if (d > ab.range && d > 0) {
      dx = (dx / d) * ab.range;
      dy = (dy / d) * ab.range;
    }
    return { tx: h.x + dx, ty: h.y + dy };
  }

  private startCast(h: HeroState, slot: Slot): void {
    const ab = h.tune[slot];
    let cd = sec(ab.cooldown);
    if (slot === 'q' && h.upgrade === 1) cd = Math.round(cd * UPGRADE.qCooldownMult);
    h.cd[slot] = cd;
    let { tx, ty } = this.targetPoint(h, ab);
    if (h.heroId === 'harrow' && slot === 'r') {
      // The landing circle shown during the wind-up is exactly where Harrow will land.
      const p = landingPoint(h.x, h.y, tx, ty, h.r, this.solids());
      tx = p.x;
      ty = p.y;
    } else if (h.heroId === 'harrow' && slot === 'q') {
      // Ram's lane is locked at the start of the wind-up: it shows where the charge will go.
      tx = h.x + Math.cos(h.angle) * ab.range;
      ty = h.y + Math.sin(h.angle) * ab.range;
    }
    const windup = sec(ab.windup);
    this.emit({ e: 'cast', id: h.id, s: slot, h: h.heroId, x: h.x, y: h.y });
    if (windup > 0) {
      h.cast = { slot, ticks: windup, total: windup, angle: h.angle, tx, ty };
    } else {
      // Resolved after movement, aimed from where the hero ends up this tick.
      this.deferred.push(() => this.execute(h, slot, h.angle, tx, ty));
      h.recover = Math.max(h.recover, sec(ab.recovery));
    }
  }

  private execute(h: HeroState, slot: Slot, angle: number, tx: number, ty: number): void {
    if (!h.alive) return;
    const ab = h.tune[slot];
    this.emit({ e: 'fire', id: h.id, s: slot, h: h.heroId, x: h.x, y: h.y });
    switch (`${h.heroId}:${slot}`) {
      case 'cairn:basic':
        this.coneHit(h, angle, ab.range, ab.arc, ab.damage, 0);
        break;
      case 'cairn:q':
        this.coneHit(h, angle, ab.range, ab.arc, ab.damage, sec(ab.duration));
        break;
      case 'cairn:e': {
        let target: HeroState = h;
        let best = 130;
        for (const o of this.heroes) {
          if (o === h || o.team !== h.team || !o.alive) continue;
          if (dist(o.x, o.y, h.x, h.y) > ab.range) continue;
          const d = dist(o.x, o.y, h.aimX, h.aimY);
          if (d < best) {
            best = d;
            target = o;
          }
        }
        const amt = ab.amount * (h.upgrade === 2 ? UPGRADE.cairnShieldMult : 1);
        target.shields.push({ amt, until: this.tick + sec(ab.duration) });
        this.emit({ e: 'shield', id: target.id, x: target.x, y: target.y, v: Math.round(amt) });
        break;
      }
      case 'cairn:r': {
        this.emit({ e: 'slam', x: tx, y: ty, r: ab.radius, t: h.team });
        for (const u of this.enemyUnits(h.team)) {
          if (dist(u.x, u.y, tx, ty) <= ab.radius + u.r) {
            this.damage(u, ab.damage, h);
            this.stagger(u, sec(ab.duration));
          }
        }
        break;
      }
      case 'wisp:basic':
        this.fireProjectile(h, 'bolt', angle, ab);
        break;
      case 'wisp:q':
        this.fireProjectile(h, 'lance', angle, ab, true);
        break;
      case 'wisp:e': {
        const up = h.upgrade === 2;
        this.zones.push({
          id: this.nextId++, kind: 'mire', team: h.team, owner: h.id, x: tx, y: ty,
          r: ab.radius * (up ? UPGRADE.wispFieldRadiusMult : 1), ticks: sec(ab.duration), total: sec(ab.duration),
          power: up ? UPGRADE.wispFieldSlow : ab.power, amount: 0,
        });
        break;
      }
      case 'wisp:r':
        h.volleyLeft = ab.count;
        h.volleyNext = this.tick;
        break;
      case 'loom:basic':
        this.fireProjectile(h, 'needle', angle, ab);
        break;
      case 'loom:q': {
        const p = this.fireProjectile(h, 'mend', angle, ab);
        p.heal = ab.amount;
        p.damage = 0;
        break;
      }
      case 'loom:e': {
        const up = h.upgrade === 2;
        const half = ab.radius * (up ? UPGRADE.loomBarrierLengthMult : 1);
        const ticks = sec(ab.duration + (up ? UPGRADE.loomBarrierExtraSeconds : 0));
        const px = -Math.sin(angle);
        const py = Math.cos(angle);
        this.barriers.push({
          id: this.nextId++, team: h.team, owner: h.id,
          x1: tx - px * half, y1: ty - py * half, x2: tx + px * half, y2: ty + py * half, ticks, total: ticks,
        });
        break;
      }
      case 'loom:r':
        this.zones.push({
          id: this.nextId++, kind: 'haven', team: h.team, owner: h.id, x: tx, y: ty, r: ab.radius,
          ticks: sec(ab.duration), total: sec(ab.duration), power: 0, amount: ab.amount,
        });
        break;
      case 'harrow:basic':
        this.coneHit(h, angle, ab.range, ab.arc, ab.damage, 0);
        break;
      case 'harrow:q': {
        const dx = Math.cos(angle);
        const dy = Math.sin(angle);
        const ticks = Math.max(1, Math.ceil(ab.range / (ab.speed / TICK_RATE)));
        h.motion = { kind: 'charge', ticks, total: ticks, sx: h.x, sy: h.y, tx, ty, dx, dy };
        break;
      }
      case 'harrow:e': {
        const extra = h.upgrade === 2 ? UPGRADE.harrowBraceExtraSeconds : 0;
        h.braceUntil = this.tick + sec(ab.duration + extra);
        // Brace breaks existing roots and staggers.
        h.rootUntil = 0;
        h.staggerUntil = Math.min(h.staggerUntil, this.tick);
        break;
      }
      case 'harrow:r': {
        const ticks = Math.max(1, sec(CONTROL.leapSeconds));
        h.motion = { kind: 'leap', ticks, total: ticks, sx: h.x, sy: h.y, tx, ty, dx: 0, dy: 0 };
        break;
      }
      case 'tessel:basic':
        this.fireProjectile(h, 'shard', angle, ab);
        break;
      case 'tessel:q': {
        const r = ab.radius * (h.upgrade === 2 ? UPGRADE.tesselMarkRadiusMult : 1);
        const ground = this.marks.filter((m) => m.owner === h.id && m.on === 0 && m.fuse < 0);
        if (ground.length >= ab.count) this.marks = this.marks.filter((m) => m !== ground[0]);
        this.marks.push({
          id: this.nextId++, team: h.team, owner: h.id, x: clamp(tx, 0, WORLD_W), y: clamp(ty, 0, WORLD_H), r,
          ticks: sec(ab.duration), total: sec(ab.duration), fuse: -1, fuseTotal: 1, on: 0,
        });
        break;
      }
      case 'tessel:e': {
        const fuse = Math.max(1, sec(ab.power));
        for (const m of this.marks) {
          if (m.owner !== h.id || m.fuse >= 0) continue;
          m.fuse = fuse;
          m.fuseTotal = fuse;
          m.ticks = Math.max(m.ticks, fuse + 1);
        }
        break;
      }
      case 'tessel:r': {
        const p = this.fireProjectile(h, 'brand', angle, ab);
        p.heroOnly = true;
        break;
      }
    }
  }

  private *enemyUnits(team: Team): Generator<Unit> {
    for (const o of this.heroes) if (o.team !== team && o.alive) yield o;
    for (const m of this.minions) if (m.team !== team && m.alive) yield m;
    for (const s of this.structs) if (s.team !== team && s.alive) yield s;
  }

  private coneHit(h: HeroState, angle: number, range: number, arcDeg: number, damage: number, stagger: number): void {
    const arc = (arcDeg * Math.PI) / 180;
    for (const u of this.enemyUnits(h.team)) {
      const d = dist(u.x, u.y, h.x, h.y);
      if (d > range + u.r) continue;
      const a = Math.atan2(u.y - h.y, u.x - h.x);
      // Allow the unit's body to clip the edge of the cone.
      const slack = d > 1 ? Math.asin(Math.min(1, u.r / d)) : Math.PI;
      if (Math.abs(angleDiff(a, angle)) > arc + slack) continue;
      if (!lineOfSight(h.x, h.y, u.x, u.y)) continue;
      this.damage(u, damage, h);
      if (stagger > 0) this.stagger(u, stagger);
    }
  }

  private fireProjectile(h: HeroState, kind: ProjKind, angle: number, ab: AbilityTuning, pierce = false): Projectile {
    const p: Projectile = {
      id: this.nextId++, kind, team: h.team, owner: h.id,
      x: h.x + Math.cos(angle) * (h.r * 0.6), y: h.y + Math.sin(angle) * (h.r * 0.6),
      vx: Math.cos(angle) * ab.speed, vy: Math.sin(angle) * ab.speed, speed: ab.speed,
      travel: 0, range: ab.range, r: ab.radius, damage: ab.damage, pierce, heroOnly: false,
      hit: new Set(), targetId: 0, heal: 0, dead: false,
    };
    this.projs.push(p);
    return p;
  }

  /** Apply damage, shields first. Returns damage dealt to health+shield. */
  damage(target: Unit, amount: number, src: HeroState | null): number {
    if (!target.alive || target.hp <= 0 || amount <= 0) return 0;
    if (target.kind === 'core' && target.protectedFlag) {
      this.emit({ e: 'blocked', x: target.x, y: target.y });
      return 0;
    }
    // Towers resist heroes unless enemy minions escort the attack.
    if (src && target.kind === 'tower' && target.fortified) {
      amount *= MATCH.heroStructureMult;
      if (amount <= 0) {
        this.emit({ e: 'blocked', x: target.x, y: target.y });
        return 0;
      }
    }
    if (target.kind === 'hero' && target.braceUntil > this.tick) {
      amount *= 1 - (target.upgrade === 2 ? UPGRADE.harrowBraceReduction : target.tune.e.power);
    }
    let left = amount;
    let absorbed = 0;
    for (const s of target.shields) {
      if (left <= 0) break;
      const take = Math.min(s.amt, left);
      s.amt -= take;
      left -= take;
      absorbed += take;
    }
    if (absorbed > 0) target.shields = target.shields.filter((s) => s.amt > 0.01);
    target.hp -= left;
    if (target.kind === 'hero') target.lastDamagedTick = this.tick;
    if (src) {
      src.stats.damage += amount;
      if (target.kind === 'hero') {
        target.lastHitBy = src.id;
        target.lastHitTick = this.tick;
        const tw = this.tower(target.team);
        if (tw && tw.alive && dist(target.x, target.y, tw.x, tw.y) <= TOWER.range + 40) {
          src.towerAggroUntil = this.tick + sec(2.5);
        }
      }
    }
    this.emit({ e: 'dmg', id: target.id, x: Math.round(target.x), y: Math.round(target.y), v: Math.round(amount), src: src ? src.id : 0, shield: left <= 0 });
    return amount;
  }

  heal(target: Unit, amount: number, src: HeroState | null): void {
    if (!target.alive || target.hp <= 0) return;
    const v = Math.min(amount, target.maxHp - target.hp);
    if (v <= 0) return;
    target.hp += v;
    if (src) src.stats.healing += v;
    this.emit({ e: 'heal', id: target.id, x: Math.round(target.x), y: Math.round(target.y), v: Math.round(v) });
  }

  private spawnWave(t: number): void {
    if (this.result) return;
    const growth = minionGrowth(t / TICK_RATE);
    for (const team of [0, 1] as Team[]) {
      const core = this.core(team);
      if (!core || !core.alive) continue;
      const dir = team === 0 ? 1 : -1;
      const shielded = this.relay.reward[team];
      if (shielded) {
        this.relay.reward[team] = false;
        this.shieldedWaves[team]++;
      }
      const breach = 1 + this.breachBonusFor(team, true);
      for (let i = 0; i < MATCH.minionsPerWave; i++) {
        const id = this.nextId++;
        const laneY = LANE_Y + (i - (MATCH.minionsPerWave - 1) / 2) * 34;
        const maxHp = Math.round(MINION.maxHp * growth * breach);
        const m: MinionState = {
          kind: 'minion', id, team, x: core.x + dir * 78, y: laneY, r: MINION.radius, hp: maxHp, maxHp,
          shields: shielded ? [{ amt: maxHp * this.relayShieldFor(team), until: Number.POSITIVE_INFINITY }] : [],
          alive: true, slowUntil: 0, slowMul: 1, staggerUntil: 0, rootUntil: 0, knock: null,
          targetId: 0, atkCd: 0, windup: -1,
          retarget: i, laneY, damage: MINION.damage * growth * breach,
          bypass: Math.round(t / sec(MATCH.waveInterval)) % 2 ? 1 : -1,
        };
        this.minions.push(m);
        this.byId.set(id, m);
      }
      this.emit({ e: 'wave', t: team, shielded });
    }
  }

  private findMinionTarget(m: MinionState): Unit | null {
    let best: Unit | null = null;
    let bestD = MINION.aggroRange;
    for (const o of this.minions) {
      if (o.team === m.team || !o.alive || o.hp <= 0) continue;
      const d = dist(o.x, o.y, m.x, m.y) - o.r;
      if (d < bestD) {
        bestD = d;
        best = o;
      }
    }
    if (best) return best;
    bestD = MINION.aggroRange;
    for (const h of this.heroes) {
      if (h.team === m.team || !h.alive || h.hp <= 0) continue;
      if (h.y < LANE_TOP - 5) continue; // don't chase into the relay approaches
      const d = dist(h.x, h.y, m.x, m.y) - h.r;
      if (d < bestD) {
        bestD = d;
        best = h;
      }
    }
    if (best) return best;
    for (const s of this.structs) {
      if (s.team === m.team || !s.alive || s.protectedFlag) continue;
      const d = dist(s.x, s.y, m.x, m.y) - s.r;
      if (d < MINION.aggroRange) return s;
    }
    return null;
  }

  private updateMinion(m: MinionState): void {
    if (!m.alive || m.hp <= 0) return;
    const t = this.tick;
    if (m.shields.length) m.shields = m.shields.filter((s) => s.until > t && s.amt > 0.01);
    if (m.staggerUntil > t) {
      m.windup = -1;
      return;
    }
    if (m.atkCd > 0) m.atkCd--;
    let target = m.targetId ? this.byId.get(m.targetId) : undefined;
    if (target && (!target.alive || target.hp <= 0 || (target.kind === 'core' && target.protectedFlag))) target = undefined;
    if (m.windup >= 0) {
      m.windup--;
      if (m.windup < 0) {
        if (target && dist(target.x, target.y, m.x, m.y) <= MINION.attackRange + m.r + target.r + 12) {
          const dmg = target.kind === 'tower' || target.kind === 'core' ? m.damage * MINION.structureMult : m.damage;
          this.damage(target, dmg, null);
        }
        m.atkCd = sec(MINION.attackInterval);
      }
      return;
    }
    m.retarget--;
    if (!target || m.retarget <= 0 || target.kind === 'tower' || target.kind === 'core') {
      m.retarget = 6;
      const nt = this.findMinionTarget(m);
      if (nt) target = nt;
      else if (target && dist(target.x, target.y, m.x, m.y) > MINION.aggroRange + target.r + 40) target = undefined;
    }
    m.targetId = target ? target.id : 0;
    let speed = MINION.speed;
    if (m.slowUntil > t) speed *= m.slowMul;
    if (m.rootUntil > t) speed = 0;
    const step = speed / TICK_RATE;
    let dx: number;
    let dy: number;
    if (target) {
      const d = dist(target.x, target.y, m.x, m.y);
      if (d <= MINION.attackRange + m.r + target.r) {
        if (m.atkCd <= 0) m.windup = sec(MINION.windup);
        return;
      }
      dx = (target.x - m.x) / d;
      dy = (target.y - m.y) / d;
      const v = steerAroundCircles(m.x, m.y, m.r, dx, dy, this.structs.filter((s) => s.alive && s.id !== target?.id), 40);
      dx = v.x;
      dy = v.y;
    } else {
      // Walk the lane; pass any structure ahead on a fixed bypass line.
      const dir = m.team === 0 ? 1 : -1;
      let wantY = m.laneY;
      for (const s of this.structs) {
        if (!s.alive) continue;
        const ahead = (s.x - m.x) * dir;
        const clear = s.r + m.r + 8;
        if (ahead < -clear || ahead > 110) continue;
        if (Math.abs(m.laneY - s.y) >= clear) continue;
        const side = m.laneY > s.y ? 1 : m.laneY < s.y ? -1 : m.bypass;
        wantY = s.y + side * clear;
      }
      dx = dir;
      dy = clamp((wantY - m.y) / 12, -1.2, 1.2);
      const l = Math.hypot(dx, dy);
      dx /= l;
      dy /= l;
    }
    m.x += dx * step;
    m.y += dy * step;
    for (const s of this.structs) if (s.alive) resolveCircleCircle(m, m.r, s, s.r);
    m.y = clamp(m.y, LANE_TOP + m.r - 20, LANE_BOTTOM - m.r + 20);
    resolveCircleRects(m, m.r);
  }

  private separateMinions(): void {
    const ms = this.minions;
    for (let i = 0; i < ms.length; i++) {
      const a = ms[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < ms.length; j++) {
        const b = ms[j];
        if (!b.alive) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const min = a.r + b.r;
        const d2 = dx * dx + dy * dy;
        if (d2 >= min * min || d2 < 1e-6) continue;
        const d = Math.sqrt(d2);
        const push = (min - d) / 2;
        a.x -= (dx / d) * push;
        a.y -= (dy / d) * push;
        b.x += (dx / d) * push;
        b.y += (dy / d) * push;
      }
    }
  }

  private updateStruct(s: StructState): void {
    if (!s.alive) {
      if (s.kind === 'tower' && s.rebuildAt > 0 && this.tick >= s.rebuildAt && !this.result) this.tryRebuild(s);
      return;
    }
    const t = this.tick;
    let escorted = false;
    for (const m of this.minions) {
      if (m.team !== s.team && m.alive && dist(m.x, m.y, s.x, s.y) <= MATCH.escortRadius) {
        escorted = true;
        break;
      }
    }
    s.fortified = !escorted;
    if (s.kind === 'core') {
      const tw = this.tower(s.team);
      s.protectedFlag = !!tw && tw.alive;
      return;
    }
    const range = TOWER.range;
    if (s.atkCd > 0) s.atkCd--;
    const inRange = (u: Unit) => u.alive && u.hp > 0 && dist(u.x, u.y, s.x, s.y) <= range + u.r;
    let target = s.targetId ? this.byId.get(s.targetId) : undefined;
    if (target && !inRange(target)) target = undefined;
    // An enemy hero that attacks a defender inside tower range draws aggro.
    const aggro = this.heroes.find((h) => h.team !== s.team && h.towerAggroUntil > t && inRange(h));
    if (aggro) target = aggro;
    if (!target) {
      let bestD = Infinity;
      for (const m of this.minions) {
        if (m.team === s.team || !inRange(m)) continue;
        const d = dist(m.x, m.y, s.x, s.y);
        if (d < bestD) {
          bestD = d;
          target = m;
        }
      }
    }
    if (!target) {
      let bestD = Infinity;
      for (const h of this.heroes) {
        if (h.team === s.team || !inRange(h)) continue;
        const d = dist(h.x, h.y, s.x, s.y);
        if (d < bestD) {
          bestD = d;
          target = h;
        }
      }
    }
    s.targetId = target ? target.id : 0;
    if (target && s.atkCd <= 0) {
      s.atkCd = sec(TOWER.interval);
      const a = Math.atan2(target.y - s.y, target.x - s.x);
      const dmg = target.kind === 'hero' ? TOWER.damageHero : TOWER.damageMinion;
      this.projs.push({
        id: this.nextId++, kind: 'orb', team: s.team, owner: s.id, x: s.x, y: s.y - 10,
        vx: Math.cos(a) * TOWER.orbSpeed, vy: Math.sin(a) * TOWER.orbSpeed, speed: TOWER.orbSpeed, travel: 0,
        range: 2000, r: 9, damage: dmg,
        pierce: false, heroOnly: false, hit: new Set(), targetId: target.id, heal: 0, dead: false,
      });
    }
  }

  /** A fallen tower returns once, at partial health, while no enemy minion is near it. */
  private tryRebuild(s: StructState): void {
    for (const m of this.minions) {
      if (m.team !== s.team && m.alive && dist(m.x, m.y, s.x, s.y) <= MATCH.escortRadius) return;
    }
    const core = this.core(s.team);
    if (!core || !core.alive) return;
    s.alive = true;
    s.rebuilt = true;
    s.rebuildAt = 0;
    s.hp = s.maxHp * MATCH.towerRebuildHp;
    s.atkCd = sec(1);
    s.shields = [];
    core.protectedFlag = true;
    // The attackers' breach window starts again if they bring it down a second time.
    this.breachWaves[(1 - s.team) as Team] = 0;
    this.rebuilds[s.team]++;
    this.emit({ e: 'structUp', id: s.id, t: s.team, x: s.x, y: s.y });
  }

  private updateProjectile(p: Projectile): void {
    if (p.dead) return;
    if (p.kind === 'orb') {
      const tg = this.byId.get(p.targetId);
      if (!tg || !tg.alive || tg.hp <= 0) {
        p.dead = true;
        return;
      }
      const d = dist(tg.x, tg.y, p.x, p.y);
      const step = p.speed / TICK_RATE;
      if (d <= step + tg.r) {
        p.dead = true;
        this.damage(tg, p.damage, null);
        return;
      }
      p.vx = ((tg.x - p.x) / d) * p.speed;
      p.vy = ((tg.y - p.y) / d) * p.speed;
      p.x += p.vx / TICK_RATE;
      p.y += p.vy / TICK_RATE;
      return;
    }
    const owner = this.byId.get(p.owner) as HeroState | undefined;
    const total = p.speed / TICK_RATE;
    const steps = Math.max(1, Math.ceil(total / 10));
    const sx = p.vx / TICK_RATE / steps;
    const sy = p.vy / TICK_RATE / steps;
    for (let i = 0; i < steps && !p.dead; i++) {
      const ox = p.x;
      const oy = p.y;
      p.x += sx;
      p.y += sy;
      p.travel += Math.hypot(sx, sy);
      if (pointInRects(p.x, p.y)) {
        p.dead = true;
        this.emit({ e: 'blocked', x: Math.round(p.x), y: Math.round(p.y) });
        break;
      }
      if (p.heal <= 0) {
        for (const b of this.barriers) {
          if (b.team === p.team) continue;
          if (segmentsIntersect(ox, oy, p.x, p.y, b.x1, b.y1, b.x2, b.y2) || distToSegment(p.x, p.y, b.x1, b.y1, b.x2, b.y2) < p.r) {
            p.dead = true;
            this.emit({ e: 'blocked', x: Math.round(p.x), y: Math.round(p.y) });
            break;
          }
        }
        if (p.dead) break;
        for (const u of this.enemyUnits(p.team)) {
          if (p.hit.has(u.id) || u.hp <= 0) continue;
          if (p.heroOnly && u.kind !== 'hero') continue;
          if (dist(u.x, u.y, p.x, p.y) > u.r + p.r) continue;
          p.hit.add(u.id);
          this.damage(u, p.damage, owner ?? null);
          if (p.kind === 'brand' && u.kind === 'hero' && owner) this.brand(owner, u);
          if (!p.pierce) {
            p.dead = true;
            break;
          }
        }
      } else {
        for (const h of this.heroes) {
          if (h.team !== p.team || h.id === p.owner || !h.alive || h.hp <= 0) continue;
          if (dist(h.x, h.y, p.x, p.y) > h.r + p.r) continue;
          this.heal(h, p.heal, owner ?? null);
          p.dead = true;
          break;
        }
      }
      if (p.travel >= p.range) p.dead = true;
    }
  }

  private brand(owner: HeroState, target: HeroState): void {
    const ab = owner.tune.r;
    this.marks = this.marks.filter((m) => !(m.owner === owner.id && m.on === target.id && m.fuse < 0));
    this.marks.push({
      id: this.nextId++, team: owner.team, owner: owner.id, x: target.x, y: target.y, r: CONTROL.brandRadius,
      ticks: sec(ab.duration), total: sec(ab.duration), fuse: -1, fuseTotal: 1, on: target.id,
    });
    this.emit({ e: 'impact', k: 'brand', x: Math.round(target.x), y: Math.round(target.y), r: CONTROL.brandRadius, t: owner.team });
  }

  private updateMarks(): void {
    if (!this.marks.length) return;
    // Brands follow their carrier and vanish with it.
    for (const m of this.marks) {
      if (!m.on) continue;
      const c = this.byId.get(m.on);
      if (!c || !c.alive) {
        m.ticks = 0;
        m.fuse = -1;
        continue;
      }
      m.x = c.x;
      m.y = c.y;
    }
    // Marks whose fuse runs out this tick erupt together, per owner: each enemy is hit once.
    const erupting = new Map<number, Mark[]>();
    for (const m of this.marks) {
      if (m.fuse < 0 || m.ticks <= 0) continue;
      m.fuse--;
      if (m.fuse <= 0) {
        const list = erupting.get(m.owner) ?? [];
        list.push(m);
        erupting.set(m.owner, list);
      }
    }
    for (const [ownerId, list] of erupting) {
      const owner = this.byId.get(ownerId) as HeroState | undefined;
      const tune = owner ? owner.tune : HEROES.tessel;
      const ab = tune.e;
      const up = owner?.upgrade === 2;
      const root = ab.duration + (up ? UPGRADE.tesselRootExtraSeconds : 0);
      const hit = new Map<number, boolean>();
      for (const m of list) {
        this.emit({ e: 'impact', k: 'ignite', x: Math.round(m.x), y: Math.round(m.y), r: m.r, t: m.team });
        for (const u of [...this.heroes, ...this.minions]) {
          if (u.team === m.team || !u.alive || u.hp <= 0) continue;
          const carrier = m.on === u.id;
          if (!carrier && dist(u.x, u.y, m.x, m.y) > m.r + u.r * 0.5) continue;
          hit.set(u.id, (hit.get(u.id) ?? false) || carrier);
        }
        m.ticks = 0;
      }
      for (const [id, carrier] of hit) {
        const u = this.byId.get(id);
        if (!u || !u.alive) continue;
        let dmg = ab.damage * (carrier ? CONTROL.brandDamageMult : 1);
        if (u.kind === 'minion') dmg *= CONTROL.igniteMinionMult;
        this.damage(u, dmg, owner ?? null);
        this.root(u, sec(root + (carrier ? CONTROL.brandRootExtra : 0)));
      }
    }
    for (const m of this.marks) if (m.fuse < 0) m.ticks--;
    this.marks = this.marks.filter((m) => m.ticks > 0);
  }

  private updateZone(z: Zone): void {
    z.ticks--;
    const t = this.tick;
    const owner = this.byId.get(z.owner) as HeroState | undefined;
    if (z.kind === 'mire') {
      for (const u of [...this.heroes, ...this.minions]) {
        if (u.team === z.team || !u.alive) continue;
        if (dist(u.x, u.y, z.x, z.y) <= z.r + u.r * 0.5) {
          u.slowUntil = t + 2;
          u.slowMul = 1 - z.power;
        }
      }
    } else if (z.kind === 'haven' && z.ticks % 10 === 0) {
      const amt = z.amount / 3;
      for (const u of [...this.heroes, ...this.minions]) {
        if (u.team !== z.team || !u.alive) continue;
        if (dist(u.x, u.y, z.x, z.y) <= z.r + u.r * 0.5) this.heal(u, amt, owner ?? null);
      }
    }
  }

  private updateRelay(): void {
    const r = this.relay;
    const t = this.tick;
    if (!r.open) {
      if (t >= r.opensAt && !this.result) {
        r.open = true;
        r.progress = 0;
        r.capTeam = -1;
        r.contested = false;
        this.emit({ e: 'relayOpen' });
      }
      return;
    }
    const count = [0, 0];
    for (const h of this.heroes) if (h.alive && h.hp > 0 && inRelay(h.x, h.y)) count[h.team]++;
    if (count[0] > 0 && count[1] > 0) {
      if (!r.contested) this.emit({ e: 'contest' });
      r.contested = true; // progress pauses
      return;
    }
    r.contested = false;
    if (count[0] === 0 && count[1] === 0) {
      r.progress = 0;
      r.capTeam = -1;
      return;
    }
    const team: Team = count[0] > 0 ? 0 : 1;
    if (r.capTeam !== team) {
      r.capTeam = team;
      r.progress = 0;
    }
    r.progress++;
    if (r.progress >= sec(MATCH.relayCaptureSeconds)) {
      r.reward[team] = true;
      r.captures[team]++;
      r.open = false;
      r.opensAt = t + sec(MATCH.relayReopenSeconds);
      r.progress = 0;
      r.capTeam = -1;
      this.emit({ e: 'capture', t: team });
    }
  }

  private resolveDeaths(): void {
    const t = this.tick;
    for (const h of this.heroes) {
      if (!h.alive || h.hp > 0) continue;
      h.alive = false;
      h.hp = 0;
      h.cast = null;
      h.recover = 0;
      h.dashTicks = 0;
      h.volleyLeft = 0;
      h.motion = null;
      h.knock = null;
      h.braceUntil = 0;
      h.rootUntil = 0;
      h.shields = [];
      h.staggerUntil = 0;
      h.slowUntil = 0;
      h.respawnTick = t + sec(this.respawnSecondsFor(h.team));
      h.stats.deaths++;
      let by = 0;
      if (h.lastHitBy && t - h.lastHitTick <= sec(MATCH.assistSeconds)) {
        const killer = this.byId.get(h.lastHitBy) as HeroState | undefined;
        if (killer && killer.team !== h.team) {
          killer.stats.kills++;
          by = killer.id;
        }
      }
      this.emit({ e: 'death', id: h.id, x: Math.round(h.x), y: Math.round(h.y), kind: 'hero', t: h.team, by });
    }
    let removed = false;
    for (const m of this.minions) {
      if (m.hp > 0) continue;
      m.alive = false;
      removed = true;
      this.byId.delete(m.id);
      this.emit({ e: 'death', id: m.id, x: Math.round(m.x), y: Math.round(m.y), kind: 'minion', t: m.team, by: 0 });
    }
    if (removed) this.minions = this.minions.filter((m) => m.alive);
    for (const s of this.structs) {
      if (!s.alive || s.hp > 0) continue;
      s.alive = false;
      s.hp = 0;
      s.targetId = 0;
      if (s.kind === 'tower') {
        if (this.towerDown[s.team] === null) this.towerDown[s.team] = Math.round(this.time * 10) / 10;
        const core = this.core(s.team);
        if (core) core.protectedFlag = false;
        const canRebuild = MATCH.towerRebuildSeconds > 0 && !s.rebuilt && this.time < MATCH.towerRebuildUntil;
        s.rebuildAt = canRebuild ? t + sec(MATCH.towerRebuildSeconds) : 0;
      }
      this.emit({ e: 'structDown', id: s.id, k: s.kind, t: s.team, x: s.x, y: s.y });
    }
  }

  private checkEnd(): void {
    if (this.result) return;
    if (this.config.mode === 'duel') {
      const dead = [0, 1].map((tm) => this.heroes.some((h) => h.team === tm && !h.alive));
      if (dead[0] || dead[1]) this.finish(dead[0] && dead[1] ? -1 : dead[0] ? 1 : 0, dead[0] && dead[1] ? 'draw' : 'duel');
      return;
    }
    const c0 = this.core(0);
    const c1 = this.core(1);
    const down0 = !!c0 && !c0.alive;
    const down1 = !!c1 && !c1.alive;
    if (down0 && down1) return this.finish(-1, 'draw');
    if (down0) return this.finish(1, 'core');
    if (down1) return this.finish(0, 'core');
    if (this.time >= MATCH.timeLimit) {
      const score = (tm: Team) => {
        const tw = this.tower(tm);
        const co = this.core(tm);
        return (tw && tw.alive ? 1 : 0) * 10 + (co ? co.hp / co.maxHp : 0);
      };
      const s0 = score(0);
      const s1 = score(1);
      this.finish(Math.abs(s0 - s1) < 1e-6 ? -1 : s0 > s1 ? 0 : 1, 'timeout');
    }
  }

  private finish(winner: number, reason: MatchResult['reason']): void {
    this.result = {
      matchId: this.config.matchId,
      mode: this.config.mode,
      winner,
      reason,
      duration: Math.round(this.time * 10) / 10,
      towerDown: [this.towerDown[0], this.towerDown[1]],
      relayCaptures: [this.relay.captures[0], this.relay.captures[1]],
      shieldedWaves: [this.shieldedWaves[0], this.shieldedWaves[1]],
      rebuilds: [this.rebuilds[0], this.rebuilds[1]],
      players: this.heroes.map((h) => ({
        seat: h.seat, name: h.name, hero: h.heroId, team: h.team, bot: h.bot, kills: h.stats.kills,
        deaths: h.stats.deaths, damage: Math.round(h.stats.damage), healing: Math.round(h.stats.healing), upgrade: h.upgrade,
      })),
    };
    this.emit({ e: 'end' });
  }
}
