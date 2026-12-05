// Bot controller. Bots read the simulation and emit the same InputCmd a human
// would send, so they can never do anything a player cannot. They never read another
// hero's input; enemy movement is judged from observed velocity.
import { HEROES, TICK_RATE, TOWER, type HeroId, type Slot } from './tuning';
import {
  CORE_POS, LANE_BOTTOM, LANE_TOP, LANE_Y, RELAY_POS, SPAWN_PAD, TOWER_POS, angleDiff, clamp, dist,
  inRelay, lineOfSight, navWaypoint, steerAroundCircles, type Team, type Vec,
} from './map';
import { BTN, type InputCmd } from './types';
import { Rng } from './rng';
import type { HeroState, Simulation, Unit } from './sim';

type Goal = 'lane' | 'retreat' | 'relay' | 'siege';

/** Preferred fighting distance per hero. */
const SPACING: Record<HeroId, number> = { cairn: 50, harrow: 50, wisp: 380, loom: 330, tessel: 360 };

/** A hostile area the bot can see and should leave. */
export interface Threat {
  /** Unit vector to escape along. */
  x: number;
  y: number;
  /** Impact is imminent: worth a dash. */
  urgent: boolean;
  /** Per-think chance of reacting (bots are beatable on purpose). */
  react: number;
  /** The threat staggers, roots or shoves (Harrow braces against these). */
  control: boolean;
}

/** Inside test and escape direction for a line from (ox, oy) along angle a. */
function lineEscape(px: number, py: number, ox: number, oy: number, a: number) {
  const ux = Math.cos(a);
  const uy = Math.sin(a);
  const rx = px - ox;
  const ry = py - oy;
  const along = rx * ux + ry * uy;
  const perp = rx * uy - ry * ux;
  const side = perp >= 0 ? 1 : -1;
  return {
    inside: (w: number, len: number) => along > -w && along < len + w && Math.abs(perp) < w,
    x: uy * side,
    y: -ux * side,
  };
}

/** Every telegraphed danger a hero is standing in, most urgent first. */
export function threatsTo(sim: Simulation, h: HeroState): Threat[] {
  const out: Threat[] = [];
  const team = h.team;
  const away = (cx: number, cy: number): Vec => {
    const d = dist(h.x, h.y, cx, cy);
    return d > 1 ? { x: (h.x - cx) / d, y: (h.y - cy) / d } : { x: Math.cos(h.angle + Math.PI / 2), y: Math.sin(h.angle + Math.PI / 2) };
  };
  // Projectiles on a collision course.
  for (const p of sim.projs) {
    if (p.team === team || p.kind === 'orb' || p.heal > 0) continue;
    const rx = h.x - p.x;
    const ry = h.y - p.y;
    if (Math.hypot(rx, ry) > 320) continue;
    const sp = Math.hypot(p.vx, p.vy) || 1;
    const ux = p.vx / sp;
    const uy = p.vy / sp;
    const along = rx * ux + ry * uy;
    if (along < 0) continue;
    const perp = rx * uy - ry * ux;
    if (Math.abs(perp) > h.r + p.r + 14) continue;
    const side = perp >= 0 ? 1 : -1;
    out.push({ x: uy * side, y: -ux * side, urgent: along / sp < 0.25, react: 0.25, control: p.kind === 'brand' });
  }
  for (const o of sim.heroes) {
    if (o.team === team || !o.alive) continue;
    const c = o.cast;
    if (c) {
      const ab = o.tune[c.slot];
      const left = c.ticks;
      const cone = (o.heroId === 'cairn' && (c.slot === 'q' || c.slot === 'basic')) || (o.heroId === 'harrow' && c.slot === 'basic');
      const circle = (o.heroId === 'cairn' || o.heroId === 'harrow') && c.slot === 'r';
      const line = (o.heroId === 'wisp' && c.slot === 'q') || (o.heroId === 'tessel' && c.slot === 'r') || (o.heroId === 'harrow' && c.slot === 'q');
      if (cone) {
        const d = dist(h.x, h.y, o.x, o.y);
        const a = Math.atan2(h.y - o.y, h.x - o.x);
        if (d < ab.range + h.r + 20 && Math.abs(angleDiff(a, c.angle)) < (ab.arc * Math.PI) / 180 + 0.3) {
          const side = angleDiff(a, c.angle) >= 0 ? 1 : -1;
          const pa = c.angle + (side * Math.PI) / 2;
          out.push({ x: Math.cos(pa), y: Math.sin(pa), urgent: left < 6, react: 0.3, control: c.slot === 'q' });
        }
      } else if (circle) {
        if (dist(h.x, h.y, c.tx, c.ty) < ab.radius + h.r + 10) {
          out.push({ ...away(c.tx, c.ty), urgent: left < 8, react: 0.3, control: true });
        }
      } else if (line) {
        const w = h.r + ab.radius + (o.heroId === 'harrow' ? o.r : 0) + 10;
        const l = lineEscape(h.x, h.y, o.x, o.y, c.angle);
        if (l.inside(w, ab.range)) out.push({ x: l.x, y: l.y, urgent: left < 5, react: o.heroId === 'wisp' ? 0.2 : 0.3, control: o.heroId !== 'wisp' });
      }
    }
    const m = o.motion;
    if (m) {
      if (m.kind === 'leap' && dist(h.x, h.y, m.tx, m.ty) < o.tune.r.radius + h.r + 6) {
        out.push({ ...away(m.tx, m.ty), urgent: true, react: 0.5, control: true });
      } else if (m.kind === 'charge') {
        const l = lineEscape(h.x, h.y, o.x, o.y, Math.atan2(m.dy, m.dx));
        if (l.inside(h.r + o.r + 8, dist(o.x, o.y, m.tx, m.ty))) out.push({ x: l.x, y: l.y, urgent: true, react: 0.5, control: true });
      }
    }
  }
  // Tessel's marks: always visible; urgent once their fuse is lit.
  for (const mk of sim.marks) {
    if (mk.team === team || mk.on) continue;
    if (dist(h.x, h.y, mk.x, mk.y) > mk.r + h.r * 0.5 + 6) continue;
    const lit = mk.fuse >= 0;
    out.push({ ...away(mk.x, mk.y), urgent: lit, react: lit ? 0.35 : 0.04, control: true });
  }
  out.sort((a, b) => Number(b.urgent) - Number(a.urgent));
  return out;
}

export class BotBrain {
  readonly seat: number;
  private rng: Rng;
  private goal: Goal = 'lane';
  private strafe = 1;
  private strafeUntil = 0;
  private dodgeUntil = 0;
  private dodgeX = 0;
  private dodgeY = 0;
  private aimErrX = 0;
  private aimErrY = 0;
  private upgradeAt = -1;
  private seq = 0;
  private laneOffset: number;
  private lastPos: Vec = { x: 0, y: 0 };
  private stuckTicks = 0;

  constructor(seat: number, seed: number) {
    this.seat = seat;
    this.rng = new Rng(seed);
    this.laneOffset = (seat % 3 - 1) * 45;
  }

  think(sim: Simulation, h: HeroState): InputCmd {
    const t = sim.tick;
    const cmd: InputCmd = { seq: ++this.seq, mx: 0, my: 0, ax: h.aimX, ay: h.aimY, b: 0, up: 0 };

    if (sim.upgradeOpen && h.upgrade === 0) {
      if (this.upgradeAt < 0) this.upgradeAt = t + Math.round(this.rng.range(1, 6) * TICK_RATE);
      if (t >= this.upgradeAt) cmd.up = this.rng.chance(0.5) ? 1 : 2;
    }
    if (!h.alive) return cmd;

    const team = h.team;
    const dir = team === 0 ? 1 : -1;
    const hpFrac = h.hp / h.maxHp;
    const duel = sim.config.mode === 'duel';

    // ---- Goal selection -------------------------------------------------
    const nearEnemyHeroes = sim.heroes.filter((o) => o.team !== team && o.alive && dist(o.x, o.y, h.x, h.y) < 500);
    const nearAllies = sim.heroes.filter((o) => o.team === team && o.alive && o !== h && dist(o.x, o.y, h.x, h.y) < 500);
    if (!duel) {
      if (this.goal === 'retreat') {
        if (hpFrac > 0.9) this.goal = 'lane';
      } else if (hpFrac < 0.28 || (hpFrac < 0.45 && nearEnemyHeroes.length > nearAllies.length + 1)) {
        this.goal = 'retreat';
      }
      if (this.goal !== 'retreat') this.goal = this.wantsRelay(sim, h) ? 'relay' : this.wantsSiege(sim, h) ? 'siege' : 'lane';
    }

    // ---- Target selection ------------------------------------------------
    const basic = h.tune.basic;
    const reach = Math.max(basic.range, 120);
    let target: Unit | null = null;
    let best = Infinity;
    for (const o of sim.heroes) {
      if (o.team === team || !o.alive) continue;
      const d = dist(o.x, o.y, h.x, h.y);
      if (d > reach + 140 || !lineOfSight(h.x, h.y, o.x, o.y)) continue;
      const score = d + (o.hp / o.maxHp) * 200;
      if (score < best) {
        best = score;
        target = o;
      }
    }
    if (!target) {
      // Siege: hit an escorted tower or exposed core before picking off minions.
      for (const s of sim.structs) {
        if (s.team === team || !s.alive || s.protectedFlag || (s.kind === 'tower' && s.fortified)) continue;
        const d = dist(s.x, s.y, h.x, h.y) - s.r;
        if (d < reach && lineOfSight(h.x, h.y, s.x, s.y)) target = s;
      }
    }
    if (!target) {
      for (const m of sim.minions) {
        if (m.team === team) continue;
        const d = dist(m.x, m.y, h.x, h.y);
        if (d < reach + 30 && d < best && lineOfSight(h.x, h.y, m.x, m.y)) {
          best = d;
          target = m;
        }
      }
    }
    if (!target) {
      for (const s of sim.structs) {
        if (s.team === team || !s.alive || s.protectedFlag) continue;
        const d = dist(s.x, s.y, h.x, h.y) - s.r;
        if (d < reach && lineOfSight(h.x, h.y, s.x, s.y)) target = s;
      }
    }

    // ---- Aim -------------------------------------------------------------
    if (t % 15 === 0) {
      this.aimErrX = this.rng.range(-18, 18);
      this.aimErrY = this.rng.range(-18, 18);
    }
    if (target) {
      let lead = 0;
      if (basic.speed > 0) lead = dist(target.x, target.y, h.x, h.y) / basic.speed;
      const v = this.velocity(target);
      cmd.ax = target.x + v.x * lead * 0.7 + this.aimErrX;
      cmd.ay = target.y + v.y * lead * 0.7 + this.aimErrY;
    } else {
      cmd.ax = h.x + dir * 200;
      cmd.ay = h.y;
    }

    // ---- Threats (read once; used for Brace and for dodging) ---------------
    const threats = threatsTo(sim, h);

    // ---- Abilities ---------------------------------------------------------
    const dTarget = target ? dist(target.x, target.y, h.x, h.y) : Infinity;
    if (target) {
      if (dTarget <= basic.range + target.r - 4) cmd.b |= BTN.basic;
      this.useAbilities(sim, h, target, dTarget, cmd, threats);
    }
    this.supportAbilities(sim, h, cmd);

    // ---- Movement --------------------------------------------------------
    let dest = this.destination(sim, h, target, dTarget);
    // Dodge incoming projectiles and telegraphs.
    if (t < this.dodgeUntil) {
      dest = { x: h.x + this.dodgeX * 80, y: h.y + this.dodgeY * 80 };
    } else {
      const threat = threats.find((th) => this.rng.chance(th.react));
      if (threat) {
        this.dodgeX = threat.x;
        this.dodgeY = threat.y;
        this.dodgeUntil = t + 8;
        dest = { x: h.x + threat.x * 80, y: h.y + threat.y * 80 };
        if (threat.urgent && h.cd.dash === 0 && this.rng.chance(0.35)) {
          cmd.b |= BTN.dash;
        }
      }
    }
    const way = navWaypoint(h, dest);
    let dx = way.x - h.x;
    let dy = way.y - h.y;
    const d = Math.hypot(dx, dy);
    if (d > 10) {
      dx /= d;
      dy /= d;
      // Steer around solid structures.
      const v = steerAroundCircles(h.x, h.y, h.r, dx, dy, sim.structs.filter((s) => s.alive));
      dx = v.x;
      dy = v.y;
      cmd.mx = Math.abs(dx) > 0.38 ? Math.sign(dx) : 0;
      cmd.my = Math.abs(dy) > 0.38 ? Math.sign(dy) : 0;
    }
    // Unstick if we have not moved while trying to.
    if ((cmd.mx || cmd.my) && dist(h.x, h.y, this.lastPos.x, this.lastPos.y) < 0.5) this.stuckTicks++;
    else this.stuckTicks = 0;
    if (this.stuckTicks > 10) {
      cmd.my = h.y < LANE_Y ? 1 : -1;
      if (this.stuckTicks > 25) this.stuckTicks = 0;
    }
    this.lastPos = { x: h.x, y: h.y };
    return cmd;
  }

  /** Observed velocity of a unit (walking pace at most, so dashes and shoves are not extrapolated). */
  private velocity(u: Unit): Vec {
    if (u.kind === 'hero') {
      let vx = u.velX;
      let vy = u.velY;
      const l = Math.hypot(vx, vy);
      if (l > u.tune.speed * 1.2) {
        vx = (vx / l) * u.tune.speed;
        vy = (vy / l) * u.tune.speed;
      }
      return { x: vx, y: vy };
    }
    if (u.kind === 'minion') return { x: (u.team === 0 ? 1 : -1) * 60, y: 0 };
    return { x: 0, y: 0 };
  }

  private wantsRelay(sim: Simulation, h: HeroState): boolean {
    const r = sim.relay;
    const team = h.team;
    const pathAlive = sim.heroes.filter((o) => o.team === team && o.alive);
    const enemiesOnRelay = sim.heroes.filter((o) => o.team !== team && o.alive && inRelay(o.x, o.y)).length;
    // Head over shortly before it opens, so the trip is not wasted.
    const soon = !r.open && r.opensAt - sim.tick < 6 * TICK_RATE && r.opensAt - sim.tick > 0;
    if (!r.open && !soon) return false;
    if (r.reward[team]) return false;
    // Sort allies by distance to the relay; the nearest one or two go. Loom and Tessel hold points well.
    const bias = (id: HeroId) => (id === 'loom' ? -60 : id === 'tessel' ? -30 : 0);
    const order = pathAlive
      .map((o) => ({ o, d: dist(o.x, o.y, RELAY_POS.x, RELAY_POS.y) + bias(o.heroId) }))
      .sort((a, b) => a.d - b.d);
    const want = enemiesOnRelay > 0 || (r.open && r.capTeam !== team && r.progress > 0) ? 2 : 1;
    const idx = order.findIndex((e) => e.o === h);
    return idx >= 0 && idx < want && h.hp / h.maxHp > 0.4;
  }

  /** Push the exposed core when our side has at least as many heroes up. */
  private wantsSiege(sim: Simulation, h: HeroState): boolean {
    const enemyTower = sim.tower((1 - h.team) as Team);
    if (!enemyTower || enemyTower.alive) return false;
    const allies = sim.heroes.filter((o) => o.team === h.team && o.alive).length;
    const enemies = sim.heroes.filter((o) => o.team !== h.team && o.alive).length;
    // Push with the wave: our minions at their core make a siege worth it even when even.
    const ec = CORE_POS[1 - h.team];
    const escorts = sim.minions.filter((m) => m.team === h.team && dist(m.x, m.y, ec.x, ec.y) < 380).length;
    return (allies >= enemies || escorts >= 2) && h.hp / h.maxHp > 0.45;
  }

  private destination(sim: Simulation, h: HeroState, target: Unit | null, dTarget: number): Vec {
    const team = h.team;
    const dir = team === 0 ? 1 : -1;
    const t = sim.tick;
    if (t >= this.strafeUntil) {
      this.strafe = this.rng.chance(0.5) ? 1 : -1;
      this.strafeUntil = t + Math.round(this.rng.range(0.4, 1.1) * TICK_RATE);
    }
    if (this.goal === 'retreat') {
      return SPAWN_PAD[team];
    }
    if (this.goal === 'relay') {
      if (inRelay(h.x, h.y) && target && target.kind === 'hero' && dTarget < 200) {
        return { x: clamp(h.x + this.strafe * 30, RELAY_POS.x - 50, RELAY_POS.x + 50), y: RELAY_POS.y + this.strafe * 20 };
      }
      return { x: RELAY_POS.x + this.laneOffset * 0.5, y: RELAY_POS.y + 10 };
    }
    if (this.goal === 'siege' && !(target && target.kind === 'hero')) {
      const ec = CORE_POS[1 - team];
      return { x: ec.x - dir * 95, y: LANE_Y + this.laneOffset };
    }
    // Lane: stand behind the front-most friendly minion.
    let front: number | null = null;
    for (const m of sim.minions) {
      if (m.team !== team) continue;
      if (front === null || m.x * dir > front * dir) front = m.x;
    }
    const ownTower = TOWER_POS[team];
    const enemyTower = sim.tower((1 - team) as Team);
    let anchorX = front !== null ? front - dir * 70 : ownTower.x + dir * 150;
    if (sim.config.mode === 'duel') anchorX = 800 - dir * 150;
    // Stay out of a live enemy tower's range unless our minions are tanking it.
    if (enemyTower && enemyTower.alive) {
      const tankers = sim.minions.some(
        (m) => m.team === team && dist(m.x, m.y, enemyTower.x, enemyTower.y) < TOWER.range + 10,
      );
      const limit = enemyTower.x - dir * (TOWER.range + 30);
      if (!tankers && (anchorX - limit) * dir > 0) anchorX = limit;
      if (tankers) anchorX = Math.min(Math.max(anchorX, Math.min(limit, enemyTower.x - dir * 120)), Math.max(limit, enemyTower.x - dir * 120));
    }
    // With the enemy tower down, push to the core.
    if (enemyTower && !enemyTower.alive) {
      const ec = CORE_POS[1 - team];
      const front2 = front ?? ec.x - dir * 300;
      anchorX = (front2 - ec.x) * dir < -200 ? front2 - dir * 50 : ec.x - dir * 110;
    }
    let x = anchorX;
    let y = LANE_Y + this.laneOffset;
    if (target && target.kind === 'hero') {
      // Keep preferred spacing while fighting.
      const pref = SPACING[h.heroId];
      const ax = h.x - target.x;
      const ay = h.y - target.y;
      const al = Math.hypot(ax, ay) || 1;
      x = target.x + (ax / al) * pref;
      y = target.y + (ay / al) * pref;
      // Sidestep to make shots harder to land.
      x += -(ay / al) * this.strafe * 60;
      y += (ax / al) * this.strafe * 60;
    }
    y = clamp(y, LANE_TOP + 20, LANE_BOTTOM - 20);
    x = clamp(x, 30, 1570);
    return { x, y };
  }

  /** True when an enemy tower would shoot a hero standing at (x, y) (no friendly minions to absorb it). */
  private towerCovers(sim: Simulation, team: Team, x: number, y: number): boolean {
    const tw = sim.tower((1 - team) as Team);
    if (!tw || !tw.alive || dist(x, y, tw.x, tw.y) > TOWER.range + 40) return false;
    return !sim.minions.some((m) => m.team === team && dist(m.x, m.y, tw.x, tw.y) < TOWER.range);
  }

  private ready(sim: Simulation, h: HeroState, slot: Slot): boolean {
    return h.cd[slot] === 0 && !h.cast && h.recover === 0 && !h.motion && sim.canCast(h, slot);
  }

  private aimAt(cmd: InputCmd, x: number, y: number): void {
    cmd.ax = clamp(Math.round(x), -150, 1750);
    cmd.ay = clamp(Math.round(y), -150, 1050);
  }

  private useAbilities(sim: Simulation, h: HeroState, target: Unit, d: number, cmd: InputCmd, threats: Threat[]): void {
    const isHero = target.kind === 'hero';
    const roll = this.rng.next();
    const hpFrac = h.hp / h.maxHp;
    switch (h.heroId) {
      case 'cairn': {
        if (this.ready(sim, h, 'q') && d < HEROES.cairn.q.range && (isHero || roll < 0.05)) cmd.b |= BTN.q;
        else if (this.ready(sim, h, 'r') && isHero && d < HEROES.cairn.r.range) {
          this.aimAt(cmd, target.x, target.y);
          cmd.b |= BTN.r;
        }
        break;
      }
      case 'wisp': {
        if (this.ready(sim, h, 'q') && isHero && d < HEROES.wisp.q.range * 0.85 && roll < 0.2) cmd.b |= BTN.q;
        else if (this.ready(sim, h, 'e') && isHero && d < HEROES.wisp.e.range && roll < 0.1) {
          this.aimAt(cmd, target.x, target.y);
          cmd.b |= BTN.e;
        } else if (this.ready(sim, h, 'r') && d < HEROES.wisp.r.range * 0.8 && (isHero || target.kind === 'tower' || target.kind === 'core') && roll < 0.15) {
          cmd.b |= BTN.r;
        }
        break;
      }
      case 'loom': {
        if (this.ready(sim, h, 'e') && isHero && d < 520 && roll < 0.05) {
          // Barrier between us and the enemy.
          const a = Math.atan2(target.y - h.y, target.x - h.x);
          this.aimAt(cmd, h.x + Math.cos(a) * 120, h.y + Math.sin(a) * 120);
          cmd.b |= BTN.e;
        }
        break;
      }
      case 'harrow': {
        const tune = HEROES.harrow;
        // Brace against an incoming stagger, root or shove, or when focused down.
        const crowd = sim.heroes.filter((e) => e.team !== h.team && e.alive && dist(e.x, e.y, h.x, h.y) < 190).length;
        if (this.ready(sim, h, 'e') && (threats.some((th) => th.control && th.urgent) || (hpFrac < 0.6 && isHero && d < 260) || crowd >= 2)) {
          cmd.b |= BTN.e;
          break;
        }
        if (!isHero || hpFrac < 0.4) break;
        const o = target as HeroState;
        // An initiator only goes in with help, and never into a tower that is not busy with minions.
        if (this.towerCovers(sim, h.team, o.x, o.y)) break;
        const allies = sim.heroes.filter((a) => a.team === h.team && a.alive && a !== h && dist(a.x, a.y, o.x, o.y) < 450).length;
        const enemies = sim.heroes.filter((e) => e.team !== h.team && e.alive && dist(e.x, e.y, o.x, o.y) < 450).length;
        if (allies + 1 < enemies) break;
        if (this.ready(sim, h, 'r') && d < tune.r.range + 40 && allies >= 1) {
          // Leap onto the biggest cluster of enemy heroes.
          const near = sim.heroes.filter((e) => e.team !== h.team && e.alive && dist(e.x, e.y, o.x, o.y) < tune.r.radius).length;
          if (near >= 2 || roll < 0.12) {
            const v = this.velocity(o);
            this.aimAt(cmd, o.x + v.x * 0.5, o.y + v.y * 0.5);
            cmd.b |= BTN.r;
            break;
          }
        }
        if (this.ready(sim, h, 'q') && d > 70 && d < tune.q.range * 0.9 && lineOfSight(h.x, h.y, o.x, o.y, 6) && (allies >= 1 || o.hp / o.maxHp < 0.5 || hpFrac > 0.8)) {
          // Lead partially: the lane locks for 0.45 s, so a moving target can step out.
          const v = this.velocity(o);
          const tt = tune.q.windup + d / tune.q.speed;
          this.aimAt(cmd, o.x + v.x * tt * 0.5, o.y + v.y * tt * 0.5);
          cmd.b |= BTN.q;
        }
        break;
      }
      case 'tessel': {
        const tune = HEROES.tessel;
        const mine = sim.marksOf(h);
        // Ignite when an enemy hero stands in a mark, or a Brand is on someone.
        if (this.ready(sim, h, 'e')) {
          const inMark = sim.heroes.some((e) => e.team !== h.team && e.alive && e.braceUntil <= sim.tick &&
            mine.some((m) => m.fuse < 0 && (m.on === e.id || dist(e.x, e.y, m.x, m.y) < m.r + e.r * 0.5 - 6)));
          const minionsIn = sim.minions.filter((mn) => mn.team !== h.team && mine.some((m) => m.fuse < 0 && !m.on && dist(mn.x, mn.y, m.x, m.y) < m.r)).length;
          if (inMark || (minionsIn >= 3 && roll < 0.05)) {
            cmd.b |= BTN.e;
            break;
          }
        }
        if (isHero && this.ready(sim, h, 'r') && d < tune.r.range * 0.85 && lineOfSight(h.x, h.y, target.x, target.y, 6) && roll < 0.06) {
          const v = this.velocity(target);
          const tt = tune.r.windup + d / tune.r.speed;
          this.aimAt(cmd, target.x + v.x * tt * 0.6, target.y + v.y * tt * 0.6);
          cmd.b |= BTN.r;
          break;
        }
        if (this.ready(sim, h, 'q') && d < tune.q.range && (isHero ? roll < 0.15 : roll < 0.02)) {
          // Etch where the target is heading.
          const v = this.velocity(target);
          this.aimAt(cmd, target.x + v.x * 0.6, target.y + v.y * 0.6);
          cmd.b |= BTN.q;
        }
        break;
      }
    }
  }

  /** Support skills that target allies (Cairn E, Loom Q/R) and Tessel holding the relay. */
  private supportAbilities(sim: Simulation, h: HeroState, cmd: InputCmd): void {
    if (cmd.b & (BTN.q | BTN.e | BTN.r)) return;
    const allies = sim.heroes.filter((o) => o.team === h.team && o.alive);
    const hurt = allies
      .filter((o) => o.hp / o.maxHp < 0.65 && dist(o.x, o.y, h.x, h.y) < 520)
      .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp);
    const enemiesNear = sim.heroes.some((o) => o.team !== h.team && o.alive && dist(o.x, o.y, h.x, h.y) < 420);
    if (h.heroId === 'cairn' && this.ready(sim, h, 'e') && enemiesNear) {
      const ally = hurt.find((o) => dist(o.x, o.y, h.x, h.y) < HEROES.cairn.e.range) ?? h;
      if (ally.hp / ally.maxHp < 0.7) {
        this.aimAt(cmd, ally.x, ally.y);
        cmd.b |= BTN.e;
      }
    }
    if (h.heroId === 'loom') {
      const other = hurt.find((o) => o !== h && lineOfSight(h.x, h.y, o.x, o.y));
      if (other && this.ready(sim, h, 'q')) {
        this.aimAt(cmd, other.x, other.y);
        cmd.b = (cmd.b & ~BTN.basic) | BTN.q;
      } else if (this.ready(sim, h, 'r') && hurt.length >= 1 && (hurt.length >= 2 || hurt[0].hp / hurt[0].maxHp < 0.4)) {
        const a = hurt[0];
        if (dist(a.x, a.y, h.x, h.y) < HEROES.loom.r.range) {
          this.aimAt(cmd, a.x, a.y);
          cmd.b = (cmd.b & ~BTN.basic) | BTN.r;
        }
      }
    }
    if (h.heroId === 'tessel' && this.goal === 'relay' && this.ready(sim, h, 'q') && inRelay(h.x, h.y)) {
      const enemyIn = sim.heroes.some((o) => o.team !== h.team && o.alive && inRelay(o.x, o.y));
      if (enemyIn && !sim.marksOf(h).some((m) => !m.on && dist(m.x, m.y, RELAY_POS.x, RELAY_POS.y) < 40)) {
        this.aimAt(cmd, RELAY_POS.x, RELAY_POS.y);
        cmd.b |= BTN.q;
      }
    }
  }
}
