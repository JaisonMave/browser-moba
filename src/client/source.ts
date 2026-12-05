// Match sources feed the renderer: a local simulation for practice, or server snapshots online.
import { Simulation, collideSolid, walkStep, RECOVERY_MOVE } from '../shared/sim';
import { CONTROL, HEROES, TICK_RATE } from '../shared/tuning';
import { angleDiff } from '../shared/map';
import type { HeroSnap, InputCmd, MatchConfig, MatchResult, SimEvent, Snapshot } from '../shared/types';
import type { InputController } from './input';

const TICK_MS = 1000 / TICK_RATE;

export interface MatchSource {
  readonly kind: 'local' | 'online';
  readonly seat: number;
  readonly config: MatchConfig;
  update(dtMs: number, input: InputController): void;
  /** Interpolated state for rendering. */
  view(): Snapshot | null;
  /** Latest authoritative state for the HUD. */
  latest(): Snapshot | null;
  takeEvents(): SimEvent[];
  result(): MatchResult | null;
  destroy(): void;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpAngle = (a: number, b: number, t: number) => a + angleDiff(b, a) * t;

/** Blend positions of entities present in both snapshots. */
export function interpolate(a: Snapshot, b: Snapshot, t: number): Snapshot {
  if (t >= 1 || a.matchId !== b.matchId) return b;
  if (t <= 0) t = 0;
  const pos = <T extends { id: number; x: number; y: number }>(listA: T[], listB: T[], angle = false): T[] => {
    const m = new Map<number, T>();
    for (const e of listA) m.set(e.id, e);
    return listB.map((e) => {
      const p = m.get(e.id);
      if (!p) return e;
      // Do not smear across teleports (respawn, long dash corrections).
      if (Math.abs(p.x - e.x) > 160 || Math.abs(p.y - e.y) > 160) return e;
      const out = { ...e, x: lerp(p.x, e.x, t), y: lerp(p.y, e.y, t) };
      if (angle) (out as unknown as { a: number }).a = lerpAngle((p as unknown as { a: number }).a, (e as unknown as { a: number }).a, t);
      return out;
    });
  };
  return {
    ...b,
    heroes: pos(a.heroes, b.heroes, true),
    minions: pos(a.minions, b.minions),
    projs: pos(a.projs, b.projs),
    time: lerp(a.time, b.time, t),
  };
}

// ---------------------------------------------------------------------------

export class LocalSource implements MatchSource {
  readonly kind = 'local';
  readonly seat: number;
  readonly config: MatchConfig;
  sim: Simulation;
  /** Simulation speed multiplier (debug / accelerated checks). */
  speed = 1;
  private acc = 0;
  private prev: Snapshot;
  private cur: Snapshot;
  private events: SimEvent[] = [];
  /** Debug: scripted held input for seats (test automation only). */
  readonly overrides = new Map<number, InputCmd>();
  private overrideSeq = 1_000_000;

  constructor(config: MatchConfig, seat: number) {
    this.config = config;
    this.seat = seat;
    this.sim = new Simulation(config);
    this.cur = this.sim.snapshot();
    this.prev = this.cur;
  }

  update(dtMs: number, input: InputController): void {
    this.acc += Math.min(dtMs, 250) * this.speed;
    let steps = 0;
    while (this.acc >= TICK_MS && steps < 600) {
      this.acc -= TICK_MS;
      steps++;
      this.sim.setInput(this.seat, input.sample());
      for (const [seat, cmd] of this.overrides) this.sim.setInput(seat, { ...cmd, seq: ++this.overrideSeq });
      this.sim.step();
      this.prev = this.cur;
      this.cur = this.sim.snapshot();
      // When fast-forwarding, keep only the events that matter for feedback.
      if (this.speed > 2) this.events.push(...this.cur.events.filter((e) => e.e !== 'dmg' && e.e !== 'heal'));
      else this.events.push(...this.cur.events);
      if (this.sim.result) {
        this.acc = 0;
        break;
      }
    }
    if (this.events.length > 300) this.events.splice(0, this.events.length - 300);
  }

  view(): Snapshot {
    return interpolate(this.prev, this.cur, this.acc / TICK_MS);
  }

  latest(): Snapshot {
    return this.cur;
  }

  takeEvents(): SimEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  result(): MatchResult | null {
    return this.sim.result;
  }

  destroy(): void {}
}

// ---------------------------------------------------------------------------

/** Render remote entities this many ticks behind the newest server tick. */
const INTERP_DELAY_TICKS = 4;

export class NetSource implements MatchSource {
  readonly kind = 'online';
  readonly seat: number;
  readonly config: MatchConfig;
  private snaps: Snapshot[] = [];
  private offset: number | null = null;
  private pending: InputCmd[] = [];
  private sampleAcc = 0;
  private send: (cmd: InputCmd) => void;
  private events: { tick: number; ev: SimEvent }[] = [];
  private ready: SimEvent[] = [];
  private finalResult: MatchResult | null = null;
  // Prediction of the local hero.
  private pred: { x: number; y: number } | null = null;
  private prevPred: { x: number; y: number } | null = null;
  private smooth = { x: 0, y: 0 };
  /** Measured round trip in ms. */
  rtt = 0;
  lastSnapAt = 0;

  constructor(config: MatchConfig, seat: number, send: (cmd: InputCmd) => void) {
    this.config = config;
    this.seat = seat;
    this.send = send;
  }

  private clockTicks(): number {
    return (performance.now() / 1000) * TICK_RATE;
  }

  onSnapshot(s: Snapshot, ack: number): void {
    if (s.matchId !== this.config.matchId) return;
    const last = this.snaps[this.snaps.length - 1];
    if (last && s.tick <= last.tick) return;
    this.lastSnapAt = performance.now();
    this.snaps.push(s);
    if (this.snaps.length > 40) this.snaps.shift();
    const off = s.tick - this.clockTicks();
    // Follow the newest server clock, smoothing out jitter.
    if (this.offset === null || Math.abs(off - this.offset) > 15) this.offset = off;
    else this.offset = off > this.offset ? this.offset + (off - this.offset) * 0.5 : this.offset + (off - this.offset) * 0.05;
    for (const ev of s.events) this.events.push({ tick: s.tick, ev });
    if (s.result) this.finalResult = s.result;
    // Reconcile the predicted local hero.
    this.pending = this.pending.filter((c) => c.seq > ack);
    this.reconcile(s);
  }

  private me(s: Snapshot): HeroSnap | undefined {
    return s.heroes.find((h) => h.seat === this.seat);
  }

  private canPredict(h: HeroSnap | undefined): h is HeroSnap {
    // Forced motion (charge, leap, shove), roots and staggers are server-driven: no prediction.
    return !!h && h.alive && !h.dash && !h.stg && !h.bot && !h.root && !h.mo;
  }

  private speedOf(h: HeroSnap): number {
    let sp = HEROES[h.h].speed;
    if (h.slow) sp *= 0.6;
    if (h.brace) sp *= CONTROL.braceMove;
    if (h.cast) sp *= HEROES[h.h][h.cast.s].castMove;
    else if (h.rec) sp *= RECOVERY_MOVE;
    return sp;
  }

  private solids(s: Snapshot) {
    return s.structs.filter((x) => x.alive).map((x) => ({ x: x.x, y: x.y, r: x.k === 'core' ? 46 : 30 }));
  }

  private reconcile(s: Snapshot): void {
    const h = this.me(s);
    if (!this.canPredict(h)) {
      this.pred = null;
      this.prevPred = null;
      this.smooth = { x: 0, y: 0 };
      return;
    }
    const p = { x: h.x, y: h.y };
    const solids = this.solids(s);
    const sp = this.speedOf(h);
    const r = HEROES[h.h].radius;
    for (const c of this.pending) {
      walkStep(p, c.mx, c.my, sp);
      collideSolid(p, r, solids);
    }
    if (this.pred) {
      const ex = this.pred.x - p.x;
      const ey = this.pred.y - p.y;
      if (Math.hypot(ex, ey) < 120) {
        this.smooth.x += ex;
        this.smooth.y += ey;
        if (this.prevPred) {
          this.prevPred.x -= ex;
          this.prevPred.y -= ey;
        }
      } else {
        this.smooth = { x: 0, y: 0 };
        this.prevPred = null;
      }
    }
    this.pred = p;
  }

  update(dtMs: number, input: InputController): void {
    this.sampleAcc += Math.min(dtMs, 250);
    while (this.sampleAcc >= TICK_MS) {
      this.sampleAcc -= TICK_MS;
      const cmd = input.sample();
      this.send(cmd);
      this.pending.push(cmd);
      if (this.pending.length > 90) this.pending.shift();
      const latest = this.latest();
      const h = latest ? this.me(latest) : undefined;
      if (this.pred && this.canPredict(h) && !latest?.result) {
        this.prevPred = { ...this.pred };
        walkStep(this.pred, cmd.mx, cmd.my, this.speedOf(h));
        collideSolid(this.pred, HEROES[h.h].radius, this.solids(latest!));
      }
    }
    const k = Math.exp(-dtMs / 90);
    this.smooth.x *= k;
    this.smooth.y *= k;
    // Release events whose tick has been reached on the render timeline.
    const rt = this.renderTick();
    if (this.events.length) {
      const keep: { tick: number; ev: SimEvent }[] = [];
      for (const e of this.events) {
        if (e.tick <= rt + 1) this.ready.push(e.ev);
        else keep.push(e);
      }
      this.events = keep;
    }
  }

  private renderTick(): number {
    if (this.offset === null) return 0;
    return this.clockTicks() + this.offset - INTERP_DELAY_TICKS;
  }

  view(): Snapshot | null {
    const n = this.snaps.length;
    if (!n) return null;
    const rt = this.renderTick();
    let out: Snapshot = this.snaps[n - 1];
    if (n >= 2 && rt < this.snaps[n - 1].tick) {
      for (let i = n - 1; i > 0; i--) {
        const a = this.snaps[i - 1];
        const b = this.snaps[i];
        if (a.tick <= rt && rt <= b.tick) {
          out = interpolate(a, b, (rt - a.tick) / (b.tick - a.tick));
          break;
        }
        if (i === 1 && rt < a.tick) out = a;
      }
    }
    // The local hero is drawn at its predicted position.
    if (this.pred) {
      const alpha = Math.min(1, this.sampleAcc / TICK_MS);
      const base = this.prevPred
        ? { x: lerp(this.prevPred.x, this.pred.x, alpha), y: lerp(this.prevPred.y, this.pred.y, alpha) }
        : this.pred;
      const latest = this.snaps[n - 1];
      const lh = this.me(latest);
      out = {
        ...out,
        heroes: out.heroes.map((h) =>
          h.seat === this.seat && lh ? { ...lh, x: base.x + this.smooth.x, y: base.y + this.smooth.y } : h,
        ),
      };
    } else {
      // Show the freshest HUD-relevant values for our own hero even when not predicting.
      const lh = this.me(this.snaps[n - 1]);
      if (lh) out = { ...out, heroes: out.heroes.map((h) => (h.seat === this.seat ? { ...lh, x: h.x, y: h.y } : h)) };
    }
    return out;
  }

  latest(): Snapshot | null {
    return this.snaps[this.snaps.length - 1] ?? null;
  }

  takeEvents(): SimEvent[] {
    const e = this.ready;
    this.ready = [];
    return e;
  }

  result(): MatchResult | null {
    return this.finalResult;
  }

  destroy(): void {
    this.snaps = [];
  }
}
