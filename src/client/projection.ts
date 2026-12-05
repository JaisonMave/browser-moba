// Fixed elevated camera and the mapping between simulation coordinates and the 3D view.
//
// The simulation is 2D (x east, y south, 1600 x 900). The 3D world puts that plane on the
// ground: three.x = x - 800, three.z = y - 450, three.y = height. The camera sits south of the
// battlefield looking north, so screen-up is north (sim -y) and screen-right is east (sim +x):
// W/A/S/D move up/left/down/right on screen.
import * as THREE from 'three';
import { WORLD_H, WORLD_W } from '../shared/tuning';
import { clamp } from '../shared/map';

export const HALF_W = WORLD_W / 2;
export const HALF_H = WORLD_H / 2;

/** Simulation point -> 3D ground point. */
export function simToWorld(x: number, y: number, h = 0, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(x - HALF_W, h, y - HALF_H);
}

/** 3D point -> simulation point (height ignored). */
export function worldToSim(v: THREE.Vector3): { x: number; y: number } {
  return { x: v.x + HALF_W, y: v.z + HALF_H };
}

/** Simulation angle (radians, x toward y) -> rotation about the 3D up axis for a +x-facing model. */
export function yawFor(a: number): number {
  return -a;
}

/** Camera pitch below the horizon and vertical field of view. */
export const CAMERA_PITCH_DEG = 60;
export const CAMERA_FOV_DEG = 30;
/** Canvas aspect ratio. The view is letterboxed to this ratio. */
export const VIEW_ASPECT = 16 / 9;

/**
 * Sim-space rectangle that must stay inside the frame: the full width of the lane, the relay
 * basin, and a margin below the lane for health bars of heroes at the south edge.
 */
export const FRAME = { x1: 0, x2: WORLD_W, y1: 70, y2: 700 } as const;

/**
 * Builds the fixed camera: pitch and field of view are constant; distance and look-at point are
 * solved so FRAME fills the view with a small margin. Deterministic for an aspect ratio.
 */
export function makeCamera(aspect = VIEW_ASPECT): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, aspect, 10, 6000);
  const pitch = THREE.MathUtils.degToRad(CAMERA_PITCH_DEG);
  const dir = new THREE.Vector3(0, -Math.sin(pitch), -Math.cos(pitch)); // looking north and down
  const corners = [
    simToWorld(FRAME.x1, FRAME.y1),
    simToWorld(FRAME.x2, FRAME.y1),
    simToWorld(FRAME.x1, FRAME.y2),
    simToWorld(FRAME.x2, FRAME.y2),
  ];
  const target = simToWorld((FRAME.x1 + FRAME.x2) / 2, (FRAME.y1 + FRAME.y2) / 2);
  const place = (dist: number) => {
    cam.position.copy(target).addScaledVector(dir, -dist);
    cam.lookAt(target);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
  };
  const extent = () => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const c of corners) {
      const p = c.clone().project(cam);
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
    }
    return { x0, x1, y0, y1 };
  };
  // Two passes: centre the frame vertically, then fit the distance.
  for (let pass = 0; pass < 3; pass++) {
    let lo = 200, hi = 8000;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      place(mid);
      const e = extent();
      if (Math.max(-e.x0, e.x1, -e.y0, e.y1) > 0.97) lo = mid;
      else hi = mid;
    }
    place(hi);
    const e = extent();
    // Shift the look-at along the ground so the projected frame is vertically centred.
    const off = (e.y0 + e.y1) / 2;
    if (Math.abs(off) < 0.002) break;
    target.z -= off * 260;
  }
  return cam;
}

const ray = new THREE.Raycaster();
const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const hit = new THREE.Vector3();
const ndc = new THREE.Vector2();

/**
 * Projects a pointer position (CSS pixels relative to the page) onto the ground plane and returns
 * the simulation point it covers, clamped to the world. `rect` is the canvas' on-screen box, so
 * letterboxing and resizing are accounted for. Returns null when the ray misses the ground.
 */
export function pointerToSim(cam: THREE.Camera, rect: { left: number; top: number; width: number; height: number }, clientX: number, clientY: number): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -(((clientY - rect.top) / rect.height) * 2 - 1));
  ray.setFromCamera(ndc, cam);
  if (!ray.ray.intersectPlane(ground, hit)) return null;
  const s = worldToSim(hit);
  return { x: clamp(s.x, 0, WORLD_W), y: clamp(s.y, 0, WORLD_H) };
}

const tmp = new THREE.Vector3();

/** Simulation point (at a height) -> CSS pixel position on the page. */
export function simToClient(cam: THREE.Camera, rect: { left: number; top: number; width: number; height: number }, x: number, y: number, h = 0): { x: number; y: number } {
  simToWorld(x, y, h, tmp).project(cam);
  return { x: rect.left + ((tmp.x + 1) / 2) * rect.width, y: rect.top + ((1 - tmp.y) / 2) * rect.height };
}

/** Largest rectangle of the given aspect ratio that fits in w x h, centred. */
export function letterbox(w: number, h: number, aspect = VIEW_ASPECT): { left: number; top: number; width: number; height: number } {
  let width = w;
  let height = Math.round(w / aspect);
  if (height > h) {
    height = h;
    width = Math.round(h * aspect);
  }
  return { left: Math.floor((w - width) / 2), top: Math.floor((h - height) / 2), width, height };
}
