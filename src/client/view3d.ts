// WebGL 3D view of the battlefield (Three.js), drawn from simulation snapshots.
//
// The simulation stays 2D and authoritative; this view only reads snapshots. A fixed, elevated
// perspective camera looks north over the whole map. Telegraphs are ground decals with the exact
// hit extents; health bars, names and numbers are drawn on a 2D overlay canvas projected from 3D.
import * as THREE from 'three';
import { HEROES, MATCH, TOWER, WORLD_W, type HeroId } from '../shared/tuning';
import { RECTS, RELAY_POS, SPAWN_PAD, LANE_TOP, LANE_BOTTOM, type Team } from '../shared/map';
import { Rng } from '../shared/rng';
import type { HeroSnap, MinionSnap, ProjKind, SimEvent, Snapshot, StructSnap } from '../shared/types';
import { makeCamera, letterbox, pointerToSim, simToClient, simToWorld, yawFor, VIEW_ASPECT } from './projection';
import { DecalLayer, Shape, Style } from './decals';
import { buildCore, buildHero, buildMinion, buildRelay, buildTower, TEAM_COLOR, TEAM_DARK, TEAM_LIGHT, type MinionRig, type Rig, type StructRig, type RelayRig } from './models';
import { castShape } from './threat';
import { DANGER, DANGER_CSS, GOLD, HEAL, MIRE, SHIELD, TEAM_CSS, fmtClock, type FrameData } from './render';

const PROJ_HEIGHT = 20;
/** Visual size of hero models relative to their simulation radius. */
const MODEL_SCALE = 1.3;

interface HeroView {
  rig: Rig;
  hero: HeroId;
  team: Team;
  flashUntil: number;
  hitTilt: number;
  lunge: number;
  flashing: boolean;
  emissive: THREE.Color[];
}

interface MinionView {
  rig: MinionRig;
  flashUntil: number;
  flashing: boolean;
  seen: number;
}

interface StructView {
  rig: StructRig;
  k: 'tower' | 'core';
  beam: THREE.Line | null;
  faded: boolean;
}

interface Particle {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number; max: number;
  r: number; g: number; b: number;
  size: number;
}

interface RingFx {
  x: number; y: number;
  r0: number; r1: number;
  life: number; max: number;
  color: number;
  width: number;
}

interface Floater {
  x: number; y: number; h: number;
  text: string;
  color: string;
  size: number;
  life: number;
  max: number;
}

export interface PerfStats {
  frames: number;
  /** Mean and 95th-percentile interval between rendered frames, ms. */
  meanMs: number;
  p95Ms: number;
  maxMs: number;
  /** Mean CPU time spent in render(), ms. */
  cpuMs: number;
  drawCalls: number;
  triangles: number;
}

export class View3D {
  readonly canvas: HTMLCanvasElement;
  readonly overlay: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  /** The fixed camera used for aiming. Never shaken. */
  readonly camera: THREE.PerspectiveCamera;
  /** Copy of the camera that receives screen shake, used only to draw. */
  private drawCam: THREE.PerspectiveCamera;
  private decals = new DecalLayer();
  private heroes = new Map<number, HeroView>();
  private minions = new Map<number, MinionView>();
  private structs = new Map<number, StructView>();
  private relay: RelayRig;
  private projGroup = new THREE.Group();
  private projPool = new Map<ProjKind, THREE.Group[]>();
  private projUsed = new Map<ProjKind, number>();
  private barrierPool: THREE.Mesh[] = [];
  private particles: Particle[] = [];
  private points: THREE.Points;
  private rings: RingFx[] = [];
  private floaters: Floater[] = [];
  private now = 0;
  private shake = 0;
  private dpr = 1;
  onEvent: ((ev: SimEvent, view: Snapshot, seat: number) => void) | null = null;
  // Frame timing (for the test API and the performance report).
  private frameTimes: number[] = [];
  private cpuTimes: number[] = [];
  private lastFrameAt = 0;

  constructor(parent: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x0a1119);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.canvas = this.renderer.domElement;
    this.canvas.id = 'view3d';
    parent.appendChild(this.canvas);
    this.overlay = document.createElement('canvas');
    this.overlay.id = 'overlay';
    parent.appendChild(this.overlay);
    this.ctx = this.overlay.getContext('2d')!;

    this.camera = makeCamera(VIEW_ASPECT);
    this.drawCam = this.camera.clone();
    this.scene.fog = new THREE.Fog(0x0a1119, 2600, 4200);

    const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x2a2a35, 1.6);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
    sun.position.set(-500, 1100, 650);
    sun.target.position.set(0, 0, 0);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera;
    sc.left = -1000; sc.right = 1000; sc.top = 700; sc.bottom = -700; sc.near = 200; sc.far = 2600;
    sun.shadow.bias = -0.0008;
    this.scene.add(sun, sun.target);

    this.buildTerrain();
    this.relay = buildRelay(MATCH.relayRadius);
    simToWorld(RELAY_POS.x, RELAY_POS.y, 0, this.relay.root.position);
    this.scene.add(this.relay.root);
    this.scene.add(this.decals.group, this.projGroup);

    const pg = new THREE.BufferGeometry();
    const N = 900;
    pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    pg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(N * 4), 4));
    pg.setAttribute('size', new THREE.BufferAttribute(new Float32Array(N), 1));
    pg.setDrawRange(0, 0);
    this.points = new THREE.Points(
      pg,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { uScale: { value: 1 } },
        vertexShader: `attribute vec4 color; attribute float size; varying vec4 vColor; uniform float uScale;
          void main() { vColor = color; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = size * uScale * (900.0 / -mv.z); gl_Position = projectionMatrix * mv; }`,
        fragmentShader: `varying vec4 vColor; void main() { vec2 c = gl_PointCoord - 0.5; if (dot(c, c) > 0.25) discard; gl_FragColor = vColor; }`,
      }),
    );
    this.points.frustumCulled = false;
    this.points.renderOrder = 20;
    this.scene.add(this.points);

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  // ---------------------------------------------------------------------------
  // Layout and coordinate conversion

  resize(): void {
    const box = letterbox(window.innerWidth, window.innerHeight, VIEW_ASPECT);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(box.width, box.height, false);
    for (const c of [this.canvas, this.overlay]) {
      c.style.position = 'fixed';
      c.style.left = `${box.left}px`;
      c.style.top = `${box.top}px`;
      c.style.width = `${box.width}px`;
      c.style.height = `${box.height}px`;
    }
    this.overlay.width = Math.round(box.width * this.dpr);
    this.overlay.height = Math.round(box.height * this.dpr);
    (this.points.material as THREE.ShaderMaterial).uniforms.uScale.value = (box.height * this.dpr) / 900;
  }

  rect(): DOMRect {
    return this.canvas.getBoundingClientRect();
  }

  /** Client (CSS pixel) point -> simulation point on the ground, using the unshaken camera. */
  pointerToSim(clientX: number, clientY: number): { x: number; y: number } | null {
    return pointerToSim(this.camera, this.rect(), clientX, clientY);
  }

  /** Simulation point at a height -> client (CSS pixel) point. */
  simToClient(x: number, y: number, h = 0): { x: number; y: number } {
    return simToClient(this.camera, this.rect(), x, y, h);
  }

  perf(reset = false): PerfStats {
    const ft = [...this.frameTimes].sort((a, b) => a - b);
    const mean = ft.length ? ft.reduce((a, b) => a + b, 0) / ft.length : 0;
    const cpu = this.cpuTimes.length ? this.cpuTimes.reduce((a, b) => a + b, 0) / this.cpuTimes.length : 0;
    const out = {
      frames: ft.length,
      meanMs: round2(mean),
      p95Ms: round2(ft[Math.floor(ft.length * 0.95)] ?? 0),
      maxMs: round2(ft[ft.length - 1] ?? 0),
      cpuMs: round2(cpu),
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    };
    if (reset) {
      this.frameTimes = [];
      this.cpuTimes = [];
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Static battlefield

  private buildTerrain(): void {
    const rng = new Rng(7);
    const add = (o: THREE.Object3D) => {
      this.scene.add(o);
      return o;
    };
    const mat = (c: number) => new THREE.MeshLambertMaterial({ color: c, flatShading: true });
    const box = (x1: number, y1: number, x2: number, y2: number, h: number, top: number, side: number, y0 = 0) => {
      const g = new THREE.BoxGeometry(x2 - x1, h, y2 - y1);
      const m = new THREE.Mesh(g, [mat(side), mat(side), mat(top), mat(side), mat(side), mat(side)]);
      simToWorld((x1 + x2) / 2, (y1 + y2) / 2, y0 + h / 2, m.position);
      m.receiveShadow = true;
      m.castShadow = true;
      return add(m);
    };
    // Ground with per-face colour jitter for a low-poly look.
    const ground = (x1: number, y1: number, x2: number, y2: number, base: number, jitter: number, cell = 40, tint = false) => {
      const g = new THREE.PlaneGeometry(x2 - x1, y2 - y1, Math.max(1, Math.round((x2 - x1) / cell)), Math.max(1, Math.round((y2 - y1) / cell))).toNonIndexed();
      g.rotateX(-Math.PI / 2);
      const n = g.attributes.position.count;
      const cols = new Float32Array(n * 3);
      const baseCol = new THREE.Color(base);
      const tints = [new THREE.Color(TEAM_DARK[0]), new THREE.Color(TEAM_DARK[1])];
      const pos = g.attributes.position;
      const c = new THREE.Color();
      for (let i = 0; i < n; i += 3) {
        const k = 1 + (rng.next() - 0.5) * jitter;
        c.copy(baseCol);
        if (tint) {
          // Face centre in sim x: blend toward the owning team's colour near each base.
          const fx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3 + (x1 + x2) / 2;
          const w = Math.max(0, 1 - fx / 520);
          const e = Math.max(0, 1 - (WORLD_W - fx) / 520);
          if (w > 0) c.lerp(tints[0], w * 0.55);
          if (e > 0) c.lerp(tints[1], e * 0.55);
        }
        for (let j = 0; j < 3; j++) {
          cols[(i + j) * 3] = c.r * k;
          cols[(i + j) * 3 + 1] = c.g * k;
          cols[(i + j) * 3 + 2] = c.b * k;
        }
      }
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
      simToWorld((x1 + x2) / 2, (y1 + y2) / 2, 0, m.position);
      m.receiveShadow = true;
      return add(m);
    };
    // Lane and relay basin floors; the lane ends take on each team's colour.
    ground(0, LANE_TOP - 12, WORLD_W, LANE_BOTTOM + 12, 0x46505e, 0.12, 40, true);
    ground(545, 84, 1055, LANE_TOP - 12, 0x3f4855, 0.12);
    // Plateaus (rock), extended past the world edge so the frame is filled.
    const TOP = 0x34473d;
    const SIDE = 0x555a64;
    const plateaus: [number, number, number, number, number][] = [];
    for (const r of RECTS) {
      if (r.kind !== 'rock' || r.y1 >= LANE_BOTTOM) continue;
      let { x1, y1, x2 } = r;
      const y2 = r.y2;
      if (x1 <= 0) x1 = -900;
      if (x2 >= WORLD_W) x2 = WORLD_W + 900;
      if (y1 <= 0) y1 = -900;
      const pillar = r.x2 - r.x1 < 120;
      const h = pillar ? 34 : 46;
      box(x1, y1, x2, y2, h, TOP, SIDE);
      if (!pillar) plateaus.push([x1, y1, x2, y2, h]);
    }
    // Lane ends: closed by rock beyond the world edge.
    box(-900, LANE_TOP - 12, 0, LANE_BOTTOM + 12, 46, TOP, SIDE);
    box(WORLD_W, LANE_TOP - 12, WORLD_W + 900, LANE_BOTTOM + 12, 46, TOP, SIDE);
    // Low central wall.
    const wall = RECTS.find((r) => r.kind === 'wall')!;
    box(wall.x1, wall.y1, wall.x2, wall.y2, 22, 0x9aa3b2, 0x6c7482);
    // South edge: a cliff dropping into a dark river, so nothing stands between camera and lane.
    box(-900, LANE_BOTTOM + 12, WORLD_W + 900, LANE_BOTTOM + 26, 150, 0x5a5f69, 0x3b3f47, -150);
    const water = new THREE.Mesh(new THREE.PlaneGeometry(6000, 1600), new THREE.MeshLambertMaterial({ color: 0x0f2533 }));
    water.rotation.x = -Math.PI / 2;
    simToWorld(800, LANE_BOTTOM + 800, -140, water.position);
    add(water);
    // Kerb stones along the lane's south edge.
    for (let x = 10; x < WORLD_W; x += 46) {
      const k = new THREE.Mesh(new THREE.BoxGeometry(34 + rng.range(-6, 6), 5, 8), mat(0x6c717b));
      simToWorld(x, LANE_BOTTOM + 8, 2.5, k.position);
      k.rotation.y = rng.range(-0.1, 0.1);
      add(k);
    }
    // Spawn platforms.
    for (const t of [0, 1] as Team[]) {
      const p = SPAWN_PAD[t];
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(MATCH.spawnPadRadius, MATCH.spawnPadRadius + 4, 3, 16), mat(TEAM_DARK[t]));
      simToWorld(p.x, p.y, 1.5, pad.position);
      pad.receiveShadow = true;
      add(pad);
    }
    // Trees and boulders on plateaus (instanced), kept back from the playable edge.
    const trunks: THREE.Matrix4[] = [];
    const crowns: THREE.Matrix4[] = [];
    const boulders: THREE.Matrix4[] = [];
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    for (const [x1, y1, x2, y2, h] of plateaus) {
      const area = (Math.min(x2, WORLD_W + 300) - Math.max(x1, -300)) * (y2 - Math.max(y1, -300));
      const n = Math.floor(area / 5200);
      for (let i = 0; i < n; i++) {
        const x = rng.range(Math.max(x1, -300) + 18, Math.min(x2, WORLD_W + 300) - 18);
        const y = rng.range(Math.max(y1, -300) + 18, y2 - 26);
        const p = simToWorld(x, y, h);
        if (rng.chance(0.75)) {
          const s = rng.range(0.75, 1.35);
          e.set(0, rng.range(0, 6), 0);
          q.setFromEuler(e);
          trunks.push(new THREE.Matrix4().compose(p.clone().add(new THREE.Vector3(0, 6 * s, 0)), q, new THREE.Vector3(s, s, s)));
          crowns.push(new THREE.Matrix4().compose(p.clone().add(new THREE.Vector3(0, 30 * s, 0)), q, new THREE.Vector3(s, s, s)));
        } else {
          const s = rng.range(0.6, 1.6);
          e.set(rng.range(0, 3), rng.range(0, 3), 0);
          q.setFromEuler(e);
          boulders.push(new THREE.Matrix4().compose(p.clone().add(new THREE.Vector3(0, 4 * s, 0)), q, new THREE.Vector3(s, s * 0.7, s)));
        }
      }
    }
    const inst = (geo: THREE.BufferGeometry, color: number, list: THREE.Matrix4[]) => {
      const im = new THREE.InstancedMesh(geo, mat(color), list.length);
      list.forEach((m, i) => im.setMatrixAt(i, m));
      im.castShadow = true;
      im.receiveShadow = true;
      add(im);
    };
    inst(new THREE.CylinderGeometry(2.5, 3.5, 12, 5), 0x5a4330, trunks);
    const crown = new THREE.ConeGeometry(15, 44, 6);
    inst(crown, 0x2f6a4a, crowns);
    inst(new THREE.DodecahedronGeometry(10, 0), 0x6d717a, boulders);
  }

  // ---------------------------------------------------------------------------
  // Frame

  render(fd: FrameData, dtMs: number): void {
    const t0 = performance.now();
    if (this.lastFrameAt) {
      this.frameTimes.push(t0 - this.lastFrameAt);
      if (this.frameTimes.length > 1200) this.frameTimes.shift();
    }
    this.lastFrameAt = t0;
    this.now += dtMs;
    const time = this.now / 1000;
    const { view, seat, events } = fd;
    this.decals.begin(time);
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);

    if (view) {
      const me = view.heroes.find((h) => h.seat === seat);
      const myTeam: Team = me ? me.t : 0;
      for (const ev of events) this.handleEvent(ev, view, seat, me);
      this.syncStructs(view, myTeam, me);
      this.syncRelay(view, myTeam, time);
      this.syncZonesMarks(view, myTeam);
      this.syncHeroes(view, seat, myTeam, time, fd);
      this.syncMinions(view);
      this.syncProjectiles(view);
      this.syncBarriers(view);
    }
    this.updateEffects(dtMs);
    this.decals.end();

    // Camera shake on the draw camera only; aiming keeps using the fixed camera.
    this.drawCam.copy(this.camera);
    if (this.shake > 0.01) {
      this.drawCam.position.x += (Math.random() - 0.5) * this.shake * 14;
      this.drawCam.position.y += (Math.random() - 0.5) * this.shake * 14;
      this.shake *= Math.exp(-dtMs / 90);
    }
    this.drawCam.updateMatrixWorld(true);
    this.renderer.render(this.scene, this.drawCam);
    if (view) this.drawOverlay(view, seat, fd);
    this.drawFloaters(dtMs);
    this.cpuTimes.push(performance.now() - t0);
    if (this.cpuTimes.length > 1200) this.cpuTimes.shift();
  }

  // ---------------------------------------------------------------------------
  // Events

  private handleEvent(ev: SimEvent, view: Snapshot, seat: number, me: HeroSnap | undefined): void {
    this.onEvent?.(ev, view, seat);
    switch (ev.e) {
      case 'dmg': {
        const hv = this.heroes.get(ev.id);
        if (hv) {
          hv.flashUntil = this.now + 110;
          hv.hitTilt = Math.min(0.4, hv.hitTilt + 0.22);
        }
        const mv = this.minions.get(ev.id);
        if (mv) mv.flashUntil = this.now + 90;
        const mine = me && ev.id === me.id;
        const byMe = me && ev.src === me.id;
        if (mine || byMe || ev.v >= 60) {
          this.floatText(ev.x + (Math.random() - 0.5) * 14, ev.y, 46, String(ev.v), mine ? '#ff6b7d' : byMe ? '#ffffff' : '#c8d0da', mine || byMe ? 19 : 14);
        }
        this.burst(ev.x, ev.y, 22, ev.shield ? SHIELD : 0xffe0b0, 5, 90);
        if (mine) this.shake = Math.max(this.shake, 0.5);
        break;
      }
      case 'heal':
        this.floatText(ev.x, ev.y, 50, `+${ev.v}`, '#6ee7a0', 16);
        this.burst(ev.x, ev.y, 20, HEAL, 4, 50);
        break;
      case 'shield':
        this.floatText(ev.x, ev.y, 54, `shield ${ev.v}`, '#e8eef6', 14);
        this.ring(ev.x, ev.y, 14, 34, 300, SHIELD, 3);
        break;
      case 'blocked':
        this.burst(ev.x, ev.y, 18, 0xbfc8d6, 4, 70);
        break;
      case 'death':
        this.burst(ev.x, ev.y, 18, TEAM_COLOR[ev.t], ev.kind === 'hero' ? 26 : 10, ev.kind === 'hero' ? 200 : 110);
        this.ring(ev.x, ev.y, 8, ev.kind === 'hero' ? 70 : 30, 450, TEAM_COLOR[ev.t], 4);
        break;
      case 'slam':
        this.ring(ev.x, ev.y, ev.r * 0.3, ev.r * 1.1, 380, ev.t === (me?.t ?? 0) ? TEAM_LIGHT[ev.t] : DANGER, 6);
        this.burst(ev.x, ev.y, 6, 0xc9b28a, 20, 160);
        this.shake = Math.max(this.shake, 0.4);
        break;
      case 'impact': {
        const hostile = ev.t !== (me?.t ?? 0);
        const col = ev.k === 'ignite' || ev.k === 'brand' ? 0xd8c4ff : hostile ? DANGER : TEAM_LIGHT[ev.t];
        if (ev.k === 'wall') {
          this.burst(ev.x, ev.y, 10, 0xc9b28a, 26, 170);
          this.floatText(ev.x, ev.y, 60, 'WALL SLAM', '#ffd166', 16);
          this.shake = Math.max(this.shake, 0.6);
        } else if (ev.k === 'ram') {
          this.burst(ev.x, ev.y, 16, 0xffe0b0, 16, 150);
          this.shake = Math.max(this.shake, 0.4);
        } else if (ev.k === 'land') {
          this.burst(ev.x, ev.y, 6, 0xc9b28a, 24, 180);
          this.shake = Math.max(this.shake, 0.5);
        } else this.burst(ev.x, ev.y, 10, col, 18, 140);
        this.ring(ev.x, ev.y, ev.r * 0.4, ev.r * 1.1, 360, col, 6);
        break;
      }
      case 'capture':
        this.ring(RELAY_POS.x, RELAY_POS.y, 20, 180, 900, TEAM_COLOR[ev.t], 8);
        break;
      case 'structDown':
        this.burst(ev.x, ev.y, 40, 0xd8c7a0, 50, 260);
        this.ring(ev.x, ev.y, 20, 200, 900, GOLD, 8);
        this.shake = Math.max(this.shake, 1);
        break;
      case 'structUp':
        this.burst(ev.x, ev.y, 30, TEAM_COLOR[ev.t], 36, 200);
        this.ring(ev.x, ev.y, 20, 160, 900, TEAM_COLOR[ev.t], 8);
        this.floatText(ev.x, ev.y, 150, 'TOWER REBUILT', TEAM_CSS[ev.t], 18);
        break;
      case 'fire': {
        const hv = this.heroes.get(ev.id);
        if (hv) hv.lunge = 1;
        break;
      }
      case 'cast':
        if (ev.s === 'dash') this.ring(ev.x, ev.y, 6, 30, 200, 0xffffff, 3);
        break;
      case 'respawn': {
        const h = view.heroes.find((x) => x.id === ev.id);
        if (h) this.ring(h.x, h.y, 10, 50, 500, TEAM_COLOR[h.t], 4);
        break;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Structures and relay

  private syncStructs(v: Snapshot, myTeam: Team, me: HeroSnap | undefined): void {
    for (const s of v.structs) {
      let sv = this.structs.get(s.id);
      if (!sv) {
        const rig = s.k === 'tower' ? buildTower(s.t) : buildCore(s.t);
        simToWorld(s.x, s.y, 0, rig.root.position);
        this.scene.add(rig.root);
        let beam: THREE.Line | null = null;
        if (s.k === 'tower') {
          beam = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: DANGER, transparent: true, opacity: 0.8 }));
          beam.frustumCulled = false;
          this.scene.add(beam);
        }
        sv = { rig, k: s.k, beam, faded: false };
        this.structs.set(s.id, sv);
      }
      const rig = sv.rig;
      rig.alive.visible = s.alive;
      rig.rubble.visible = !s.alive;
      if (s.alive) {
        rig.crystal.rotation.y = this.now / (s.k === 'core' ? 1400 : 900);
        rig.crystal.position.y = (s.k === 'core' ? 66 : 108) + Math.sin(this.now / 500) * 3;
        if (rig.dome) rig.dome.visible = s.prot;
      }
      // Fade a structure while any hero stands just behind it (north), so nobody is hidden.
      const behind = s.alive && v.heroes.some((h) => h.alive && h.y < s.y && s.y - h.y < (s.k === 'core' ? 110 : 120) && Math.abs(h.x - s.x) < (s.k === 'core' ? 70 : 52));
      if (behind !== sv.faded) {
        sv.faded = behind;
        for (const m of rig.fadeMats) {
          m.transparent = behind;
          m.opacity = behind ? 0.32 : 1;
          m.depthWrite = !behind;
          m.needsUpdate = true;
        }
      }
      if (s.k === 'tower') {
        const enemy = s.t !== myTeam;
        if (s.alive) {
          const near = me && me.alive && enemy && Math.hypot(me.x - s.x, me.y - s.y) < TOWER.range + 170;
          this.decals.add({ shape: Shape.Circle, style: near ? Style.Hostile : Style.Outline, color: near ? DANGER : TEAM_COLOR[s.t], x: s.x, y: s.y, size: TOWER.range, alpha: near ? 0.55 : 0.22, dashed: near, line: near ? 3 : 1.5 });
          if (s.fort) this.decals.add({ shape: Shape.Circle, style: Style.Outline, color: 0xffffff, x: s.x, y: s.y, size: 44, alpha: 0.4, dashed: false, line: 2, layer: 1 });
          const tg = s.tg ? findUnit(v, s.tg) : null;
          if (tg && sv.beam) {
            const pos = sv.beam.geometry.attributes.position as THREE.BufferAttribute;
            const a = simToWorld(s.x, s.y, 106);
            const b = simToWorld(tg.x, tg.y, 14);
            pos.setXYZ(0, a.x, a.y, a.z);
            pos.setXYZ(1, b.x, b.y, b.z);
            pos.needsUpdate = true;
            sv.beam.visible = true;
            (sv.beam.material as THREE.LineBasicMaterial).color.setHex(tg.t === myTeam ? DANGER : TEAM_LIGHT[s.t]);
            this.decals.add({ shape: Shape.Ring, style: Style.Hostile, color: tg.t === myTeam ? DANGER : TEAM_LIGHT[s.t], x: tg.x, y: tg.y, size: 24 + 3 * Math.sin(this.now / 120), size2: 3, layer: 4 });
          } else if (sv.beam) sv.beam.visible = false;
        } else {
          if (sv.beam) sv.beam.visible = false;
          if (s.rb >= 0) {
            const frac = 1 - s.rb / MATCH.towerRebuildSeconds;
            this.decals.add({ shape: Shape.Sector, style: Style.Friendly, color: TEAM_COLOR[s.t], x: s.x, y: s.y, a: -Math.PI / 2, size: 44, size2: Math.PI * Math.max(0.02, frac), alpha: 0.8, layer: 1 });
            this.decals.add({ shape: Shape.Circle, style: Style.Outline, color: TEAM_COLOR[s.t], x: s.x, y: s.y, size: 44, dashed: true, alpha: 0.8, layer: 1 });
          }
        }
      }
    }
  }

  private syncRelay(v: Snapshot, myTeam: Team, time: number): void {
    const R = MATCH.relayRadius;
    const r = v.relay;
    const rig = this.relay;
    const duel = v.mode === 'duel';
    rig.ring.rotation.x = Math.PI / 2 + Math.sin(time * 0.8) * 0.3;
    rig.ring.rotation.z = time * (r.open ? 1.6 : 0.3);
    rig.core.rotation.y = time;
    const capCol = r.cap >= 0 ? TEAM_COLOR[r.cap] : GOLD;
    const live = r.open && !duel;
    rig.glow.emissive.setHex(live ? (r.contested ? 0xffffff : capCol) : 0x222222);
    rig.glow.color.setHex(live ? capCol : 0x666a72);
    rig.pylons.forEach((p, i) => {
      const lit = live && r.cap >= 0 && r.prog > i / 4;
      rig.pylonMats[i].emissive.setHex(lit ? TEAM_COLOR[r.cap] : live ? 0x403010 : 0x000000);
      p.rotation.y = time * 0.8;
    });
    if (duel) {
      this.decals.add({ shape: Shape.Circle, style: Style.Outline, color: 0x5d6b7e, x: RELAY_POS.x, y: RELAY_POS.y, size: R, dashed: true, alpha: 0.5 });
      return;
    }
    if (!r.open) {
      this.decals.add({ shape: Shape.Circle, style: Style.Outline, color: 0x8794a6, x: RELAY_POS.x, y: RELAY_POS.y, size: R, dashed: true, alpha: 0.8, line: 2.5 });
    } else {
      this.decals.add({ shape: Shape.Circle, style: Style.Outline, color: r.contested ? 0xffffff : GOLD, x: RELAY_POS.x, y: RELAY_POS.y, size: R, dashed: r.contested, alpha: 0.75 + 0.25 * Math.sin(time * 5), line: 3.5 });
      if (r.cap >= 0 && r.prog > 0) {
        this.decals.add({ shape: Shape.Sector, style: Style.Friendly, color: TEAM_COLOR[r.cap], x: RELAY_POS.x, y: RELAY_POS.y, a: -Math.PI / 2, size: R - 4, size2: Math.PI * r.prog, alpha: r.cap === myTeam ? 0.9 : 1, layer: 1 });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Fields and marks

  private syncZonesMarks(v: Snapshot, myTeam: Team): void {
    for (const z of v.zones) {
      const enemy = z.t !== myTeam;
      if (z.k === 'mire') {
        this.decals.add({ shape: Shape.Circle, style: enemy ? Style.Hostile : Style.Friendly, color: enemy ? 0xc77dff : MIRE, x: z.x, y: z.y, size: z.r, alpha: 0.9, layer: 1 });
      } else {
        // Healing field: plus pattern, outlined in the owner's colour.
        this.decals.add({ shape: Shape.Circle, style: Style.Heal, color: HEAL, x: z.x, y: z.y, size: z.r, alpha: 0.9, layer: 1 });
        this.decals.add({ shape: Shape.Circle, style: Style.Outline, color: TEAM_COLOR[z.t], x: z.x, y: z.y, size: z.r + 4, alpha: 0.9, dashed: enemy, line: 2.5, layer: 1 });
      }
      // Remaining time.
      this.decals.add({ shape: Shape.Sector, style: Style.Outline, color: 0xffffff, x: z.x, y: z.y, a: -Math.PI / 2, size: 12, size2: Math.PI * z.p, alpha: 0.5, layer: 2 });
    }
    for (const m of v.marks) {
      const enemy = m.t !== myTeam;
      let x = m.x;
      let y = m.y;
      if (m.on) {
        const carrier = v.heroes.find((h) => h.id === m.on);
        if (carrier) {
          x = carrier.x;
          y = carrier.y;
        }
      }
      this.decals.add({
        shape: Shape.Circle,
        style: enemy ? Style.HostileMark : Style.Mark,
        color: enemy ? DANGER : 0xc9b6ff,
        x, y,
        size: m.r,
        progress: m.f >= 0 ? Math.min(0.999, m.f) : 1,
        alpha: 0.75 + 0.25 * m.p,
        layer: 2,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Heroes

  private syncHeroes(v: Snapshot, seat: number, myTeam: Team, time: number, fd: FrameData): void {
    const seen = new Set<number>();
    const threatening = new Set(fd.threats.map((t) => t.id));
    for (const h of v.heroes) {
      seen.add(h.id);
      let hv = this.heroes.get(h.id);
      if (!hv || hv.hero !== h.h || hv.team !== h.t) {
        if (hv) this.scene.remove(hv.rig.root);
        // Models are drawn 30% larger than the hitbox for readability; the ground ring shows the real body.
        const rig = buildHero(h.h, h.t, HEROES[h.h].radius * MODEL_SCALE);
        this.scene.add(rig.root);
        hv = { rig, hero: h.h, team: h.t, flashUntil: 0, hitTilt: 0, lunge: 0, flashing: false, emissive: rig.mats.map((m) => m.emissive.clone()) };
        this.heroes.set(h.id, hv);
      }
      const rig = hv.rig;
      rig.root.visible = h.alive;
      if (!h.alive) continue;
      const R = HEROES[h.h].radius;
      const isMe = h.seat === seat;
      const ally = h.t === myTeam;
      // Position, facing, leap arc.
      let lift = 0;
      if (h.mo?.k === 'leap') lift = Math.sin(h.mo.p * Math.PI) * 90;
      simToWorld(h.x, h.y, lift, rig.root.position);
      rig.root.rotation.y = yawFor(h.a);
      // Windup lean, release lunge, hit recoil, stagger wobble.
      const dt = 1 / 60;
      hv.hitTilt *= Math.exp(-dt / 0.12);
      hv.lunge *= Math.exp(-dt / 0.1);
      let lean = 0;
      if (h.cast) {
        const p = h.cast.p;
        // Harrow lowers its horns for Ram; everyone else rears back to wind up.
        lean = h.h === 'harrow' && h.cast.s === 'q' ? -0.32 * p : 0.24 * p;
      }
      if (h.mo?.k === 'charge') lean = -0.38;
      rig.body.rotation.z = lean - 0.3 * hv.lunge + hv.hitTilt;
      rig.body.position.x = hv.lunge * 6 - hv.hitTilt * 10;
      rig.body.rotation.x = h.stg ? Math.sin(time * 22) * 0.16 : h.mo?.k === 'knock' ? Math.sin(time * 30) * 0.2 : 0;
      const bob = rig.hover > 0 ? Math.sin(time * 3 + h.id) * 2.5 : 0;
      rig.body.position.y = rig.hover + bob;
      if (rig.orbit) rig.orbit.rotation.y = time * (h.h === 'loom' ? 1.8 : -2.4);
      for (const s of rig.spinners) s.rotation.y = time * 2;
      // White flash on hit.
      const flash = hv.flashUntil > this.now;
      if (flash !== hv.flashing) {
        hv.flashing = flash;
        rig.mats.forEach((m, i) => {
          m.emissive.copy(flash ? new THREE.Color(0xffffff) : hv!.emissive[i]);
          m.emissiveIntensity = flash ? 0.9 : m.emissiveIntensity;
        });
      }
      // Ground ring: you = white solid, ally = team solid, enemy = red dashed (pulsing if it threatens you).
      const threat = !ally && threatening.has(h.id);
      this.decals.add({
        shape: Shape.Circle,
        style: Style.Outline,
        color: isMe ? 0xffffff : ally ? TEAM_COLOR[h.t] : DANGER,
        x: h.x, y: h.y,
        size: R + (threat ? 7 + 3 * Math.sin(time * 14) : 2),
        dashed: !ally,
        line: isMe || threat ? 3.2 : 2.2,
        alpha: 0.95,
        layer: 3,
      });
      if (h.slow) this.decals.add({ shape: Shape.Circle, style: Style.Outline, color: MIRE, x: h.x, y: h.y, size: R + 12, dashed: true, line: 2, layer: 3 });
      if (h.root) this.decals.add({ shape: Shape.Circle, style: Style.Mark, color: 0xd8c4ff, x: h.x, y: h.y, size: R + 9, layer: 3 });
      if (h.brace) this.decals.add({ shape: Shape.Circle, style: Style.Outline, color: 0xffe9a8, x: h.x, y: h.y, size: R + 15, dashed: false, line: 4, layer: 3 });
      // Facing wedge on the ground so aim reads even when the model is small.
      this.decals.add({ shape: Shape.Sector, style: Style.Friendly, color: ally ? 0xffffff : DANGER, x: h.x, y: h.y, a: h.a, size: R + 16, size2: 0.22, alpha: 0.55, layer: 2 });
      // Telegraphs: the exact hit extents.
      this.castDecal(h, ally);
    }
    for (const [id, hv] of this.heroes) {
      if (!seen.has(id)) {
        this.scene.remove(hv.rig.root);
        this.heroes.delete(id);
      }
    }
  }

  private castDecal(h: HeroSnap, ally: boolean): void {
    const color = ally ? TEAM_LIGHT[h.t] : DANGER;
    const style = ally ? Style.Friendly : Style.Hostile;
    const s = castShape(h);
    if (s && h.cast) {
      const p = Math.max(0.05, h.cast.p);
      if (s.k === 'cone') this.decals.add({ shape: Shape.Sector, style, color, x: s.x, y: s.y, a: s.a, size: s.range, size2: s.arc, progress: p, layer: 4 });
      else if (s.k === 'circle') this.decals.add({ shape: Shape.Circle, style, color, x: s.x, y: s.y, size: s.r, progress: p, layer: 4 });
      else this.decals.add({ shape: Shape.Rect, style, color, x: s.x, y: s.y, a: s.a, size: s.len, size2: s.half, progress: p, layer: 4 });
    }
    // Harrow in motion: the remaining charge lane, or the landing circle.
    if (h.mo && h.mo.k !== 'knock') {
      const t = HEROES[h.h];
      if (h.mo.k === 'charge') {
        const len = Math.hypot(h.mo.tx - h.x, h.mo.ty - h.y);
        if (len > 2) this.decals.add({ shape: Shape.Rect, style, color, x: h.x, y: h.y, a: Math.atan2(h.mo.ty - h.y, h.mo.tx - h.x), size: len, size2: t.radius + 4, progress: 1, layer: 4 });
      } else {
        this.decals.add({ shape: Shape.Circle, style, color, x: h.mo.tx, y: h.mo.ty, size: t.r.radius, progress: Math.max(0.05, h.mo.p), layer: 4 });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Minions, projectiles, barriers

  private syncMinions(v: Snapshot): void {
    const stamp = this.now;
    for (const m of v.minions) {
      let mv = this.minions.get(m.id);
      if (!mv) {
        const rig = buildMinion(m.t);
        this.scene.add(rig.root);
        mv = { rig, flashUntil: 0, flashing: false, seen: stamp };
        this.minions.set(m.id, mv);
        simToWorld(m.x, m.y, 0, rig.root.position);
      }
      mv.seen = stamp;
      const root = mv.rig.root;
      const prev = root.position.clone();
      simToWorld(m.x, m.y, 0, root.position);
      const dx = root.position.x - prev.x;
      const dz = root.position.z - prev.z;
      if (dx * dx + dz * dz > 0.04) root.rotation.y = Math.atan2(-dz, dx);
      else if (Math.abs(dx) < 0.01) root.rotation.y = m.t === 0 ? 0 : Math.PI;
      const wind = m.w > 0 ? m.w : 0;
      mv.rig.body.scale.setScalar(1 + wind * 0.25);
      mv.rig.body.rotation.x = wind * 0.4;
      mv.rig.shield.visible = m.sh > 0;
      const flash = mv.flashUntil > this.now;
      if (flash !== mv.flashing) {
        mv.flashing = flash;
        mv.rig.mats[0].emissive.setHex(flash ? 0xffffff : 0x000000);
      }
    }
    for (const [id, mv] of this.minions) {
      if (mv.seen !== stamp) {
        this.scene.remove(mv.rig.root);
        this.minions.delete(id);
      }
    }
  }

  private projectileMesh(kind: ProjKind, team: Team): THREE.Group {
    const g = new THREE.Group();
    const basic = (c: number, o = 1) => new THREE.MeshBasicMaterial({ color: c, transparent: o < 1, opacity: o });
    const col = TEAM_COLOR[team];
    const light = TEAM_LIGHT[team];
    const add = (geo: THREE.BufferGeometry, m: THREE.Material, x = 0) => {
      const me = new THREE.Mesh(geo, m);
      me.position.x = x;
      g.add(me);
      return me;
    };
    switch (kind) {
      case 'bolt':
      case 'flurry': {
        const o = add(new THREE.OctahedronGeometry(6, 0), basic(0xffffff));
        o.scale.set(2.2, 0.8, 0.8);
        add(new THREE.BoxGeometry(22, 5, 5), basic(col, 0.55), -12);
        break;
      }
      case 'lance':
        add(new THREE.BoxGeometry(70, 5, 5), basic(0xffffff), -22);
        add(new THREE.BoxGeometry(84, 12, 12), basic(col, 0.4), -28);
        break;
      case 'needle':
        add(new THREE.BoxGeometry(20, 3, 3), basic(light), -6);
        add(new THREE.SphereGeometry(3, 6, 4), basic(0xffffff));
        break;
      case 'mend':
        add(new THREE.SphereGeometry(11, 8, 6), basic(HEAL, 0.45));
        add(new THREE.BoxGeometry(14, 4, 4), basic(0xffffff));
        add(new THREE.BoxGeometry(4, 14, 4), basic(0xffffff));
        break;
      case 'orb':
        add(new THREE.SphereGeometry(13, 8, 6), basic(col, 0.35));
        add(new THREE.SphereGeometry(6, 8, 6), basic(0xffffff));
        break;
      case 'shard': {
        const o = add(new THREE.OctahedronGeometry(6, 0), basic(0xe2d6ff));
        o.scale.set(2, 0.9, 0.9);
        add(new THREE.BoxGeometry(18, 5, 5), basic(col, 0.5), -10);
        break;
      }
      case 'brand': {
        const o = add(new THREE.OctahedronGeometry(10, 0), basic(0xffffff));
        o.scale.set(1.8, 1, 1);
        add(new THREE.BoxGeometry(46, 10, 10), basic(0xc7a6ff, 0.5), -22);
        add(new THREE.TorusGeometry(12, 2, 3, 10), basic(col)).rotation.y = Math.PI / 2;
        break;
      }
    }
    // Ground shadow so the real (2D) position of the shot is readable.
    const sh = new THREE.Mesh(new THREE.CircleGeometry(kind === 'lance' || kind === 'brand' ? 9 : 6, 10), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.45, depthWrite: false }));
    sh.rotation.x = -Math.PI / 2;
    sh.position.y = -PROJ_HEIGHT + 0.8;
    g.add(sh);
    g.userData.team = team;
    return g;
  }

  private syncProjectiles(v: Snapshot): void {
    this.projUsed.clear();
    const used = new Set<THREE.Group>();
    for (const p of v.projs) {
      const key = `${p.k}${p.t}` as unknown as ProjKind;
      const list = this.projPool.get(key) ?? [];
      this.projPool.set(key, list);
      const i = this.projUsed.get(key) ?? 0;
      this.projUsed.set(key, i + 1);
      let g = list[i];
      if (!g) {
        g = this.projectileMesh(p.k, p.t);
        list.push(g);
        this.projGroup.add(g);
      }
      used.add(g);
      g.visible = true;
      simToWorld(p.x, p.y, PROJ_HEIGHT, g.position);
      g.rotation.y = yawFor(p.a);
      if (p.k === 'brand' || p.k === 'shard') g.rotation.x = this.now / 80;
    }
    for (const list of this.projPool.values()) for (const g of list) if (!used.has(g)) g.visible = false;
  }

  private syncBarriers(v: Snapshot): void {
    let i = 0;
    for (const b of v.barriers) {
      let m = this.barrierPool[i];
      if (!m) {
        // Weave: a glowing translucent energy wall (additive), not a solid slab.
        m = new THREE.Mesh(new THREE.BoxGeometry(1, 40, 3), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending }));
        this.barrierPool.push(m);
        this.scene.add(m);
      }
      i++;
      const len = Math.hypot(b.x2 - b.x1, b.y2 - b.y1);
      simToWorld((b.x1 + b.x2) / 2, (b.y1 + b.y2) / 2, 23, m.position);
      m.scale.x = len;
      m.rotation.y = yawFor(Math.atan2(b.y2 - b.y1, b.x2 - b.x1));
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.color.setHex(TEAM_COLOR[b.t]);
      mat.opacity = 0.35 + 0.35 * b.p + 0.1 * Math.sin(this.now / 90);
      // The barrier's line on the ground: friendly solid edge, so its extent is exact.
      const ang = Math.atan2(b.y2 - b.y1, b.x2 - b.x1);
      this.decals.add({ shape: Shape.Rect, style: Style.Friendly, color: TEAM_LIGHT[b.t], x: b.x1, y: b.y1, a: ang, size: len, size2: 4, alpha: 0.9, layer: 3 });
      m.visible = true;
    }
    for (; i < this.barrierPool.length; i++) this.barrierPool[i].visible = false;
  }

  // ---------------------------------------------------------------------------
  // Effects

  private burst(x: number, y: number, h: number, color: number, n: number, speed: number): void {
    const c = new THREE.Color(color);
    for (let i = 0; i < n && this.particles.length < 900; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = speed * (0.3 + Math.random() * 0.7);
      this.particles.push({
        x, y, z: h,
        vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: 40 + Math.random() * 120,
        life: 0, max: 250 + Math.random() * 300,
        r: c.r, g: c.g, b: c.b,
        size: 3 + Math.random() * 4,
      });
    }
  }

  private ring(x: number, y: number, r0: number, r1: number, ms: number, color: number, width: number): void {
    if (this.rings.length < 80) this.rings.push({ x, y, r0, r1, life: 0, max: ms, color, width });
  }

  private floatText(x: number, y: number, h: number, text: string, color: string, size: number): void {
    if (this.floaters.length < 60) this.floaters.push({ x, y, h, text, color, size, life: 0, max: 800 });
  }

  private updateEffects(dtMs: number): void {
    const dt = dtMs / 1000;
    const pos = this.points.geometry.attributes.position as THREE.BufferAttribute;
    const col = this.points.geometry.attributes.color as THREE.BufferAttribute;
    const size = this.points.geometry.attributes.size as THREE.BufferAttribute;
    let n = 0;
    this.particles = this.particles.filter((p) => {
      p.life += dtMs;
      if (p.life >= p.max) return false;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z = Math.max(1, p.z + p.vz * dt);
      p.vz -= 420 * dt;
      p.vx *= 0.92;
      p.vy *= 0.92;
      const w = simToWorld(p.x, p.y, p.z);
      pos.setXYZ(n, w.x, w.y, w.z);
      col.setXYZW(n, p.r, p.g, p.b, 1 - p.life / p.max);
      size.setX(n, p.size);
      n++;
      return true;
    });
    pos.needsUpdate = true;
    col.needsUpdate = true;
    size.needsUpdate = true;
    this.points.geometry.setDrawRange(0, n);
    this.rings = this.rings.filter((r) => {
      r.life += dtMs;
      if (r.life >= r.max) return false;
      const t = r.life / r.max;
      this.decals.add({ shape: Shape.Ring, style: Style.Friendly, color: r.color, x: r.x, y: r.y, size: r.r0 + (r.r1 - r.r0) * t, size2: r.width, alpha: 1 - t, layer: 5 });
      return true;
    });
  }

  // ---------------------------------------------------------------------------
  // 2D overlay: bars, names, callouts, relay text, floating numbers

  private toOverlay(x: number, y: number, h: number): { x: number; y: number } {
    const p = simToWorld(x, y, h).project(this.drawCam);
    return { x: ((p.x + 1) / 2) * this.overlay.width, y: ((1 - p.y) / 2) * this.overlay.height };
  }

  private get uiScale(): number {
    return Math.max(0.7, this.overlay.height / 900);
  }

  private bar(x: number, y: number, w: number, h: number, frac: number, color: string, shieldFrac = 0): void {
    const c = this.ctx;
    frac = Math.max(0, Math.min(1, frac));
    c.fillStyle = 'rgba(0,0,0,0.75)';
    c.fillRect(x - w / 2 - 1, y - h / 2 - 1, w + 2, h + 2);
    c.fillStyle = color;
    c.fillRect(x - w / 2, y - h / 2, w * frac, h);
    if (shieldFrac > 0) {
      const sw = Math.min(w * shieldFrac, w);
      c.fillStyle = 'rgba(232,238,246,0.95)';
      c.fillRect(Math.min(x - w / 2 + w * frac, x + w / 2 - sw), y - h / 2, sw, h);
    }
  }

  private text(s: string, x: number, y: number, size: number, color: string, weight = 600, align: CanvasTextAlign = 'center'): void {
    const c = this.ctx;
    c.font = `${weight} ${Math.round(size)}px "Segoe UI", system-ui, sans-serif`;
    c.textAlign = align;
    c.textBaseline = 'middle';
    c.lineWidth = Math.max(2, size / 4.5);
    c.strokeStyle = 'rgba(0,0,0,0.85)';
    c.strokeText(s, x, y);
    c.fillStyle = color;
    c.fillText(s, x, y);
  }

  private drawOverlay(v: Snapshot, seat: number, fd: FrameData): void {
    const c = this.ctx;
    const k = this.uiScale;
    const me = v.heroes.find((h) => h.seat === seat);
    const myTeam: Team = me ? me.t : 0;
    const threats = new Map(fd.threats.map((t) => [t.id, t]));
    // Structures.
    for (const s of v.structs) this.structOverlay(s, myTeam, k);
    // Minions: bars only when damaged.
    for (const m of v.minions) {
      if (m.hp >= m.mhp && m.sh <= 0) continue;
      const p = this.toOverlay(m.x, m.y, 26);
      this.bar(p.x, p.y, 24 * k, 3.5 * k, m.hp / m.mhp, TEAM_CSS[m.t], m.sh / m.mhp);
    }
    // Relay text.
    if (v.mode !== 'duel') this.relayOverlay(v, myTeam, k);
    // Heroes. Overhead tags are stacked so that clustered heroes never print over each other.
    const anchors = new Map<number, { x: number; y: number }>();
    const placed: { x: number; y: number; h: number; w: number }[] = [];
    const leaders: { x1: number; y1: number; x2: number; y2: number; t: number }[] = [];
    // Reserve the relay status line so hero tags stack around it, not over it.
    if (v.mode !== 'duel') {
      const rt = this.toOverlay(RELAY_POS.x, RELAY_POS.y - MATCH.relayRadius - 40, 70);
      placed.push({ x: rt.x, y: rt.y + 14 * k, h: 28 * k, w: 170 * k });
    }
    const alive = v.heroes.filter((h) => h.alive);
    const raw = alive.map((h) => {
      const hv = this.heroes.get(h.id);
      const top = (hv?.rig.height ?? 50) + (hv?.rig.hover ?? 0) + (h.mo?.k === 'leap' ? Math.sin(h.mo.p * Math.PI) * 90 : 0);
      return { h, p: this.toOverlay(h.x, h.y, top + 8) };
    });
    raw.sort((a, b) => b.p.y - a.p.y);
    const tagW = 78 * k;
    // Tags with a callout above them are taller.
    const tall = (h: HeroSnap) => (h.t !== myTeam && ((h.cast && h.cast.s !== 'basic') || threats.has(h.id))) || (h.t === myTeam && h.seat !== seat && !!h.cast && h.cast.s !== 'basic');
    for (const { h, p } of raw) {
      const hh = (tall(h) ? 46 : 26) * k;
      const tw = tall(h) ? 150 * k : tagW;
      const clash = (x: number, y: number) => placed.find((q) => Math.abs(q.x - x) < (Math.max(tw, q.w) + Math.min(tw, q.w)) / 2 + 4 * k && y > q.y - q.h && y - hh < q.y);
      // Prefer the spot over the hero, then one tag width to either side, then stack upward.
      let x = p.x;
      let y = p.y;
      const side = [p.x, p.x - tw - 6 * k, p.x + tw + 6 * k].find((cx) => !clash(cx, p.y));
      if (side !== undefined) x = side;
      else {
        for (let guard = 0; guard < 8; guard++) {
          const hit = clash(x, y);
          if (!hit) break;
          y = hit.y - hit.h;
        }
      }
      placed.push({ x, y, h: hh, w: tw });
      anchors.set(h.id, { x, y });
      // A displaced tag keeps a thin leader line to its hero.
      if (Math.hypot(x - p.x, y - p.y) > 12 * k) leaders.push({ x1: x, y1: y + 2 * k, x2: p.x, y2: p.y + 6 * k, t: h.t });
    }
    c.lineWidth = 1.5;
    for (const l of leaders) {
      c.strokeStyle = TEAM_CSS[l.t];
      c.globalAlpha = 0.8;
      c.beginPath();
      c.moveTo(l.x1, l.y1);
      c.lineTo(l.x2, l.y2);
      c.stroke();
      c.globalAlpha = 1;
    }
    for (const h of alive) {
      const p = anchors.get(h.id)!;
      const isMe = h.seat === seat;
      const ally = h.t === myTeam;
      const w = 54 * k;
      const by = p.y - 6 * k;
      this.bar(p.x, by, w, 6.5 * k, h.hp / h.mhp, isMe ? '#4cd07d' : TEAM_CSS[h.t], h.sh / h.mhp);
      // Team marker: ally circle, enemy downward triangle.
      const mx = p.x - w / 2 - 8 * k;
      c.lineWidth = 2;
      c.strokeStyle = '#ffffff';
      if (ally) {
        c.fillStyle = TEAM_CSS[h.t];
        c.beginPath();
        c.arc(mx, by, 5 * k, 0, Math.PI * 2);
        c.fill();
        c.stroke();
      } else {
        c.fillStyle = DANGER_CSS;
        c.beginPath();
        c.moveTo(mx - 6 * k, by - 5 * k);
        c.lineTo(mx + 6 * k, by - 5 * k);
        c.lineTo(mx, by + 6 * k);
        c.closePath();
        c.fill();
        c.stroke();
      }
      const label = isMe ? 'You' : `${h.n}`;
      this.text(label, p.x, by - 11 * k, 12.5 * k, isMe ? '#ffffff' : ally ? '#d8f6fa' : '#ffd0d6');
      // Status tags.
      const tags: [string, string][] = [];
      if (h.stg) tags.push(['STAGGER', '#ffd166']);
      if (h.root) tags.push(['ROOTED', '#d8c4ff']);
      if (h.brace) tags.push(['BRACED', '#ffe9a8']);
      if (h.slow) tags.push(['SLOW', '#c9c2ff']);
      if (tags.length) this.text(tags.map((t) => t[0]).join(' '), p.x, by + 11 * k, 10.5 * k, tags[0][1], 700);
      // Enemy signature callout: what is coming, louder when it covers you.
      if (!ally && h.cast && h.cast.s !== 'basic') {
        const t = threats.get(h.id);
        const name = HEROES[h.h][h.cast.s].name.toUpperCase();
        if (t) {
          this.pill(`! ${name} - ${t.tell}`, p.x, by - 30 * k, 13 * k, DANGER_CSS, '#ffffff');
        } else {
          this.text(name, p.x, by - 27 * k, 11.5 * k, '#ff9aa8', 700);
        }
      } else if (!ally && threats.has(h.id)) {
        const t = threats.get(h.id)!;
        this.pill(`! ${t.ability.toUpperCase()} - ${t.tell}`, p.x, by - 30 * k, 12 * k, 'rgba(255,93,115,0.85)', '#ffffff');
      } else if (ally && h.cast && h.cast.s !== 'basic' && !isMe) {
        this.text(HEROES[h.h][h.cast.s].name, p.x, by - 27 * k, 11 * k, '#d8f6fa', 600);
      }
    }
  }

  private pill(s: string, x: number, y: number, size: number, bg: string, fg: string): void {
    const c = this.ctx;
    c.font = `700 ${Math.round(size)}px "Segoe UI", system-ui, sans-serif`;
    const w = c.measureText(s).width + size * 1.2;
    const h = size * 1.6;
    c.fillStyle = bg;
    c.beginPath();
    c.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
    c.fill();
    c.strokeStyle = 'rgba(0,0,0,0.6)';
    c.lineWidth = 1.5;
    c.stroke();
    c.fillStyle = fg;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(s, x, y + 0.5);
  }

  private structOverlay(s: StructSnap, myTeam: Team, k: number): void {
    const sv = this.structs.get(s.id);
    const h = s.alive ? (sv?.rig.height ?? 100) : 30;
    const p = this.toOverlay(s.x, s.y, h + 6);
    if (s.alive) {
      const w = (s.k === 'core' ? 86 : 60) * k;
      this.bar(p.x, p.y, w, (s.k === 'core' ? 8 : 6.5) * k, s.hp / s.mhp, TEAM_CSS[s.t]);
      if (s.k === 'tower' && s.fort) this.text('FORTIFIED', p.x, p.y - 11 * k, 9.5 * k, '#e8eef6', 700);
      if (s.k === 'tower' && !s.fort) this.text('EXPOSED', p.x, p.y - 11 * k, 9.5 * k, '#ffd166', 700);
      if (s.k === 'core' && s.prot) this.text('LOCKED', p.x, p.y - 12 * k, 10 * k, '#e8eef6', 700);
    } else if (s.k === 'tower') {
      if (s.rb > 0) {
        const own = s.t === myTeam;
        this.text(`Rebuilds in ${Math.ceil(s.rb)}s`, p.x, p.y, 13 * k, TEAM_CSS[s.t], 700);
        this.text(own ? 'keep enemy minions away' : 'escort minions here to stop it', p.x, p.y + 15 * k, 10.5 * k, '#c9d3df', 600);
      } else if (s.rb === 0) {
        this.text('Rebuild blocked: enemy minions near', p.x, p.y, 11.5 * k, '#ffd166', 700);
      }
    }
  }

  private relayOverlay(v: Snapshot, myTeam: Team, k: number): void {
    const r = v.relay;
    const top = this.toOverlay(RELAY_POS.x, RELAY_POS.y - MATCH.relayRadius - 40, 70);
    const bottom = this.toOverlay(RELAY_POS.x, RELAY_POS.y + MATCH.relayRadius + 14, 0);
    let main: string;
    let color = '#ffd166';
    if (!r.open) {
      main = `Relay opens ${fmtClock(r.opensIn)}`;
      color = '#c9d3df';
    } else if (r.contested) {
      main = 'CONTESTED - progress paused';
      color = '#ffffff';
    } else if (r.cap >= 0) {
      const left = (1 - r.prog) * MATCH.relayCaptureSeconds;
      main = `${r.cap === myTeam ? 'Your team' : 'Enemy'} capturing ${left.toFixed(1)}s`;
      color = TEAM_CSS[r.cap];
    } else main = 'RELAY OPEN - stand inside';
    // Backed so it stays legible when hero tags crowd the relay.
    this.ctx.font = `700 ${Math.round(15 * k)}px "Segoe UI", system-ui, sans-serif`;
    const tw = this.ctx.measureText(main).width + 16 * k;
    this.ctx.fillStyle = 'rgba(8,12,18,0.72)';
    this.ctx.beginPath();
    this.ctx.roundRect(top.x - tw / 2, top.y - 12 * k, tw, 24 * k, 8 * k);
    this.ctx.fill();
    this.text(main, top.x, top.y, 15 * k, color, 700);
    const rewardTeam = r.reward[0] ? 0 : r.reward[1] ? 1 : -1;
    const wave = v.nextWave >= 0 ? `next wave ${Math.ceil(v.nextWave)}s` : '';
    if (rewardTeam >= 0) this.text(`${rewardTeam === myTeam ? 'YOUR' : 'ENEMY'} next wave shielded - ${wave}`, bottom.x, bottom.y, 12 * k, TEAM_CSS[rewardTeam], 700);
    else this.text(`Reward: shields your next wave - ${wave}`, bottom.x, bottom.y, 11.5 * k, '#aeb9c7');
  }

  private drawFloaters(dtMs: number): void {
    const k = this.uiScale;
    this.floaters = this.floaters.filter((f) => {
      f.life += dtMs;
      if (f.life >= f.max) return false;
      const t = f.life / f.max;
      const p = this.toOverlay(f.x, f.y, f.h + 40 * t);
      this.ctx.globalAlpha = 1 - t * t;
      this.text(f.text, p.x, p.y, f.size * k, f.color, 800);
      this.ctx.globalAlpha = 1;
      return true;
    });
  }
}

function findUnit(v: Snapshot, id: number): (HeroSnap | MinionSnap) | null {
  return v.heroes.find((h) => h.id === id && h.alive) ?? v.minions.find((m) => m.id === id) ?? null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------
// Hero portraits for menus, rendered once with a small offscreen renderer.

let portraitCache: Map<string, string> | null = null;
let portraitRenderer: THREE.WebGLRenderer | null = null;

/** A PNG data URL of a hero model (cached). One small offscreen renderer is shared. */
export function heroPortrait(hero: HeroId, team: Team): string {
  if (!portraitCache) portraitCache = new Map();
  const key = `${hero}${team}`;
  const hit = portraitCache.get(key);
  if (hit) return hit;
  try {
    const W = 180, H = 140;
    if (!portraitRenderer) {
      portraitRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      portraitRenderer.setSize(W, H, false);
      portraitRenderer.outputColorSpace = THREE.SRGBColorSpace;
    }
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xdde8ff, 0x303040, 1.8));
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(-60, 120, 90);
    scene.add(sun);
    const rad = HEROES[hero].radius;
    const rig = buildHero(hero, team, rad);
    rig.root.rotation.y = -0.6;
    rig.body.position.y = rig.hover;
    scene.add(rig.root);
    const hgt = rig.height + rig.hover;
    const size = Math.max(hgt, rad * 2.6);
    const cam = new THREE.PerspectiveCamera(30, W / H, 1, 2000);
    cam.position.set(0, hgt * 0.5 + size * 0.45, size * 1.75);
    cam.lookAt(0, hgt * 0.45, 0);
    portraitRenderer.setClearColor(0x000000, 0);
    portraitRenderer.clear();
    portraitRenderer.render(scene, cam);
    const url = portraitRenderer.domElement.toDataURL('image/png');
    portraitCache.set(key, url);
    return url;
  } catch {
    return '';
  }
}
