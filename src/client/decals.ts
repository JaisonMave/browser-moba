// Ground decals: telegraphs, fields, marks and rings drawn flat on the battlefield.
//
// Shape tells the story before colour does:
//   hostile  = diagonal hatching inside a DASHED outline
//   friendly = soft fill inside a SOLID thin outline
//   heal     = rows of PLUS signs inside a solid outline
//   mark     = Tessel's rune (double ring with spokes); hostile marks add the hatching
// Extents are the exact simulation hit extents, so "my body overlaps the shape" means "I get hit".
import * as THREE from 'three';
import { simToWorld, HALF_H } from './projection';
import { LANE_BOTTOM } from '../shared/map';

export const enum Shape {
  Circle = 0,
  Sector = 1,
  Rect = 2,
  Ring = 3,
}

export const enum Style {
  Friendly = 0,
  Hostile = 1,
  Heal = 2,
  Mark = 3,
  HostileMark = 4,
  /** Outline only (range rings, spawn pads, relay edge). Dashed when `dashed` is set. */
  Outline = 5,
}

const vert = /* glsl */ `
varying vec2 vLocal;
varying float vWorldZ;
uniform float uExtent;
void main() {
  vLocal = (uv - 0.5) * 2.0 * uExtent;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorldZ = w.z;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const frag = /* glsl */ `
precision highp float;
varying vec2 vLocal;
varying float vWorldZ;
uniform float uClipZ;
uniform vec3 uColor;
uniform float uAlpha;
uniform int uShape;
uniform int uStyle;
uniform vec2 uSize;      // circle: (radius, 0) sector: (range, halfArc) rect: (length, halfWidth) ring: (radius, width)
uniform float uProgress; // inner fill grows with cast progress; 1 = full
uniform float uTime;
uniform float uDashed;
uniform float uLine;

const float PI = 3.14159265;

void main() {
  // Nothing is drawn past the south cliff edge (the ground ends there).
  if (vWorldZ > uClipZ) discard;
  vec2 p = vec2(vLocal.x, -vLocal.y); // local +x is the shape's forward direction
  float r = length(p);
  float ang = atan(p.y, p.x);
  float d;      // signed distance to the boundary, negative inside
  float per;    // coordinate along the boundary, for dashes
  float fillD;  // signed distance to the progress-scaled fill region
  if (uShape == 0 || uShape == 3) {
    d = r - uSize.x;
    per = ang * uSize.x;
    fillD = r - uSize.x * uProgress;
  } else if (uShape == 1) {
    float da = abs(ang) - uSize.y;
    d = max(r - uSize.x, da * max(r, 1.0));
    per = (r > uSize.x - 4.0) ? ang * uSize.x : r;
    fillD = max(r - uSize.x * uProgress, da * max(r, 1.0));
  } else {
    float dx = max(-p.x, p.x - uSize.x);
    float dy = abs(p.y) - uSize.y;
    d = max(dx, dy);
    per = (dy > dx) ? p.x : p.y;
    fillD = max(max(-p.x, p.x - uSize.x * uProgress), dy);
  }
  if (uShape == 3) {
    // Expanding ring effect: a band of the given width just inside the radius.
    float band = abs(d + uSize.y * 0.5) - uSize.y * 0.5;
    if (band > 0.0) discard;
    gl_FragColor = vec4(uColor, uAlpha);
    return;
  }
  if (d > uLine) discard;

  float edge = 1.0 - smoothstep(0.0, uLine, abs(d) - uLine * 0.5);
  if (uDashed > 0.5) {
    float dash = step(0.45, fract(per / 16.0 - uTime * 0.6));
    edge *= dash;
  }
  float inside = d <= 0.0 ? 1.0 : 0.0;
  float a = edge;
  vec3 col = uColor;

  if (uStyle == 1 || uStyle == 4) {
    // Hostile: 45-degree hatching, denser in the part the cast has already "filled".
    float stripe = step(0.62, fract((p.x + p.y) / 11.0));
    float filled = fillD <= 0.0 ? 1.0 : 0.0;
    a = max(a, inside * (0.10 + 0.22 * filled + stripe * (0.30 + 0.35 * filled)));
  } else if (uStyle == 0) {
    float filled = fillD <= 0.0 ? 1.0 : 0.0;
    a = max(a, inside * (0.08 + 0.20 * filled));
  } else if (uStyle == 2) {
    vec2 c = mod(p + 14.0, 28.0) - 14.0;
    float plus = (abs(c.x) < 2.2 && abs(c.y) < 8.0) || (abs(c.y) < 2.2 && abs(c.x) < 8.0) ? 1.0 : 0.0;
    a = max(a, inside * (0.10 + 0.55 * plus));
  } else if (uStyle == 5) {
    a = max(a, inside * 0.04);
  }
  if (uStyle == 3 || uStyle == 4) {
    // Rune: inner ring and six spokes, slowly turning.
    float ringIn = 1.0 - smoothstep(0.0, 2.0, abs(r - uSize.x * 0.55) - 1.2);
    float sp = abs(sin((ang + uTime * 0.4) * 3.0));
    float spokes = (r > uSize.x * 0.2 && r < uSize.x * 0.92 && sp < 0.06) ? 1.0 : 0.0;
    a = max(a, inside * max(ringIn, spokes) * 0.85);
    // Fuse: the whole mark flashes bright before it erupts.
    if (uProgress < 1.0 && uProgress >= 0.0) {
      float flash = 0.5 + 0.5 * sin(uTime * 40.0);
      a = max(a, inside * (0.25 + 0.45 * uProgress) * (0.6 + 0.4 * flash));
      col = mix(uColor, vec3(1.0), 0.35 * flash);
    }
  }
  gl_FragColor = vec4(col, clamp(a * uAlpha, 0.0, 1.0));
}`;

/** World z of the lane's south cliff edge (sim y = LANE_BOTTOM + 12). */
const CLIP_Z = LANE_BOTTOM + 12 - HALF_H;

const plane = new THREE.PlaneGeometry(1, 1);
plane.rotateX(-Math.PI / 2);

export interface DecalSpec {
  shape: Shape;
  style: Style;
  color: number;
  x: number;
  y: number;
  /** Facing angle (sim radians) for sectors and rects. */
  a?: number;
  /** Circle radius, sector range, rect length, ring radius. */
  size: number;
  /** Sector half arc (radians), rect half width, ring width. */
  size2?: number;
  progress?: number;
  alpha?: number;
  dashed?: boolean;
  line?: number;
  /** Draw order among decals (higher on top). */
  layer?: number;
}

export class Decal {
  readonly mesh: THREE.Mesh;
  readonly mat: THREE.ShaderMaterial;

  constructor() {
    this.mat = new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color() },
        uAlpha: { value: 1 },
        uShape: { value: 0 },
        uStyle: { value: 0 },
        uSize: { value: new THREE.Vector2() },
        uProgress: { value: 1 },
        uTime: { value: 0 },
        uDashed: { value: 0 },
        uLine: { value: 2.5 },
        uExtent: { value: 1 },
        uClipZ: { value: CLIP_Z },
      },
    });
    this.mesh = new THREE.Mesh(plane, this.mat);
    this.mesh.frustumCulled = false;
  }

  set(s: DecalSpec, time: number): void {
    const u = this.mat.uniforms;
    (u.uColor.value as THREE.Color).setHex(s.color);
    u.uAlpha.value = s.alpha ?? 1;
    u.uShape.value = s.shape;
    u.uStyle.value = s.style;
    (u.uSize.value as THREE.Vector2).set(s.size, s.size2 ?? 0);
    u.uProgress.value = s.progress ?? 1;
    u.uTime.value = time;
    u.uDashed.value = (s.dashed ?? (s.style === Style.Hostile || s.style === Style.HostileMark)) ? 1 : 0;
    u.uLine.value = s.line ?? (s.style === Style.Hostile ? 3 : 2);
    const extent = (s.shape === Shape.Rect ? Math.hypot(s.size, s.size2 ?? 0) : s.size) + 6;
    u.uExtent.value = extent;
    simToWorld(s.x, s.y, 0.6 + (s.layer ?? 0) * 0.08, this.mesh.position);
    this.mesh.scale.set(extent * 2, 1, extent * 2);
    this.mesh.rotation.y = -(s.a ?? 0);
    this.mesh.renderOrder = 1 + (s.layer ?? 0);
    this.mesh.visible = true;
  }
}

/** A pool of decals rebuilt every frame: call begin(), add() as needed, then end(). */
export class DecalLayer {
  readonly group = new THREE.Group();
  private pool: Decal[] = [];
  private used = 0;
  time = 0;

  begin(time: number): void {
    this.time = time;
    this.used = 0;
  }

  add(s: DecalSpec): void {
    let d = this.pool[this.used];
    if (!d) {
      d = new Decal();
      this.pool.push(d);
      this.group.add(d.mesh);
    }
    this.used++;
    d.set(s, this.time);
  }

  end(): void {
    for (let i = this.used; i < this.pool.length; i++) this.pool[i].mesh.visible = false;
  }

  get count(): number {
    return this.used;
  }
}
