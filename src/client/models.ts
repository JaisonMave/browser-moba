// Low-poly models built from primitives. Every hero has its own silhouette:
//   Cairn  - wide stone golem with boulder shoulders
//   Wisp   - tall, slim, floating archer with a bow arc
//   Loom   - round weaver with a halo and three orbiting spindles
//   Harrow - low horned quadruped with long forward horns
//   Tessel - tall crystal diamond with a prism staff and circling shards
// Models face +x; the renderer turns them to the hero's aim. Footprints match the sim radius.
import * as THREE from 'three';
import type { HeroId } from '../shared/tuning';

export const TEAM_COLOR = [0x39c5d6, 0xf2883a];
export const TEAM_LIGHT = [0xa6eef6, 0xffc89a];
export const TEAM_DARK = [0x174e57, 0x6b3410];

const lambert = (color: number, emissive = 0x000000, emissiveIntensity = 1) =>
  new THREE.MeshLambertMaterial({ color, emissive, emissiveIntensity, flatShading: true });

export interface Rig {
  root: THREE.Group;
  /** Tilts and lunges for windups, hits and staggers. */
  body: THREE.Group;
  /** Idle-animated parts (spin around their own Y). */
  spinners: THREE.Object3D[];
  /** Parts that orbit the body. */
  orbit: THREE.Group | null;
  /** Floating height of the body (Wisp, Tessel hover). */
  hover: number;
  mats: THREE.MeshLambertMaterial[];
  /** Height of the top of the model, for overhead UI. */
  height: number;
}

function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}

export function buildHero(hero: HeroId, team: 0 | 1, r: number): Rig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const teamMat = lambert(TEAM_COLOR[team]);
  const darkMat = lambert(TEAM_DARK[team]);
  const mats = [teamMat, darkMat];
  const spinners: THREE.Object3D[] = [];
  let orbit: THREE.Group | null = null;
  let hover = 0;
  let height = r * 2.4;

  switch (hero) {
    case 'cairn': {
      const stone = lambert(0x8d8a84);
      const eye = lambert(0xffffff, TEAM_LIGHT[team], 1.2);
      mats.push(stone, eye);
      const torso = mesh(new THREE.DodecahedronGeometry(r * 0.8, 0), teamMat, 0, r * 1.15, 0);
      torso.scale.set(1.0, 0.95, 1.2);
      body.add(torso);
      for (const s of [-1, 1]) {
        body.add(mesh(new THREE.IcosahedronGeometry(r * 0.46, 0), stone, -r * 0.05, r * 1.55, s * r * 0.86));
        body.add(mesh(new THREE.IcosahedronGeometry(r * 0.36, 0), stone, r * 0.35, r * 0.62, s * r * 0.98));
        body.add(mesh(new THREE.BoxGeometry(r * 0.42, r * 0.6, r * 0.42), darkMat, -r * 0.05, r * 0.3, s * r * 0.38));
      }
      body.add(mesh(new THREE.BoxGeometry(r * 0.5, r * 0.42, r * 0.55), stone, r * 0.3, r * 1.85, 0));
      body.add(mesh(new THREE.BoxGeometry(r * 0.12, r * 0.12, r * 0.4), eye, r * 0.58, r * 1.88, 0));
      height = r * 2.2;
      break;
    }
    case 'wisp': {
      const cloth = lambert(0xe6ecf5);
      const glow = lambert(0xffffff, TEAM_LIGHT[team], 1.5);
      mats.push(cloth, glow);
      hover = r * 0.5;
      const cone = new THREE.ConeGeometry(r * 0.62, r * 2.1, 5);
      cone.rotateX(Math.PI); // point down
      body.add(mesh(cone, teamMat, 0, r * 1.45, 0));
      body.add(mesh(new THREE.OctahedronGeometry(r * 0.36, 0), cloth, 0, r * 2.75, 0));
      body.add(mesh(new THREE.ConeGeometry(r * 0.42, r * 0.8, 5), darkMat, -r * 0.08, r * 3.1, 0));
      // Bow: a vertical half-ring in front, glowing.
      const bow = mesh(new THREE.TorusGeometry(r * 0.95, r * 0.07, 3, 10, Math.PI), glow, r * 0.55, r * 1.75, 0);
      bow.rotation.set(0, Math.PI / 2, -Math.PI / 2);
      body.add(bow);
      // Trailing ribbons.
      for (const s of [-1, 1]) {
        const rib = mesh(new THREE.BoxGeometry(r * 1.1, r * 0.06, r * 0.22), cloth, -r * 0.75, r * 2.2, s * r * 0.25);
        rib.rotation.z = 0.35;
        body.add(rib);
      }
      height = r * 3.6;
      break;
    }
    case 'loom': {
      const gold = lambert(0xf3e2a8, 0x6ee7a0, 0.35);
      const thread = lambert(0xffffff, 0x6ee7a0, 0.9);
      mats.push(gold, thread);
      body.add(mesh(new THREE.SphereGeometry(r * 0.88, 7, 5), teamMat, 0, r * 1.05, 0));
      body.add(mesh(new THREE.SphereGeometry(r * 0.38, 6, 4), gold, r * 0.05, r * 2.1, 0));
      const halo = mesh(new THREE.TorusGeometry(r * 1.05, r * 0.09, 3, 14), gold, 0, r * 1.25, 0);
      halo.rotation.x = Math.PI / 2;
      body.add(halo);
      orbit = new THREE.Group();
      orbit.position.y = r * 1.3;
      for (let i = 0; i < 3; i++) {
        const a = (i * Math.PI * 2) / 3;
        const sp = mesh(new THREE.CylinderGeometry(r * 0.13, r * 0.13, r * 0.8, 5), thread, Math.cos(a) * r * 1.45, 0, Math.sin(a) * r * 1.45);
        orbit.add(sp);
      }
      body.add(orbit);
      body.add(mesh(new THREE.ConeGeometry(r * 0.16, r * 0.4, 4), thread, r * 0.9, r * 1.1, 0).rotateZ(-Math.PI / 2));
      height = r * 2.5;
      break;
    }
    case 'harrow': {
      const hide = lambert(0x5b4a3c);
      const bone = lambert(0xf1e6cc);
      const eye = lambert(0xffffff, 0xff5d40, 1.4);
      mats.push(hide, bone, eye);
      const torso = mesh(new THREE.BoxGeometry(r * 1.85, r * 0.95, r * 1.3), teamMat, -r * 0.1, r * 0.95, 0);
      torso.rotation.z = 0.08;
      body.add(torso);
      body.add(mesh(new THREE.DodecahedronGeometry(r * 0.62, 0), hide, -r * 0.25, r * 1.5, 0));
      body.add(mesh(new THREE.BoxGeometry(r * 0.72, r * 0.62, r * 0.78), darkMat, r * 0.95, r * 0.85, 0));
      for (const s of [-1, 1]) {
        // Horns: long cones sweeping forward and out.
        const horn = mesh(new THREE.ConeGeometry(r * 0.17, r * 1.15, 5), bone, r * 1.45, r * 1.12, s * r * 0.42);
        horn.rotation.set(s * -0.35, 0, -Math.PI / 2 + 0.25);
        body.add(horn);
        body.add(mesh(new THREE.BoxGeometry(r * 0.1, r * 0.1, r * 0.1), eye, r * 1.32, r * 0.98, s * r * 0.24));
        for (const fx of [-1, 1]) body.add(mesh(new THREE.BoxGeometry(r * 0.3, r * 0.62, r * 0.3), hide, fx * r * 0.62 - r * 0.1, r * 0.3, s * r * 0.45));
      }
      height = r * 2.0;
      break;
    }
    case 'tessel': {
      const crystal = lambert(0xe2d6ff, 0xb48cff, 0.6);
      const prism = lambert(0xffffff, 0xc7a6ff, 1.4);
      mats.push(crystal, prism);
      hover = r * 0.25;
      body.add(mesh(new THREE.CylinderGeometry(r * 0.45, r * 0.85, r * 0.9, 6), darkMat, 0, r * 0.45, 0));
      const core = mesh(new THREE.OctahedronGeometry(r * 0.85, 0), teamMat, 0, r * 1.65, 0);
      core.scale.set(0.9, 1.5, 0.9);
      body.add(core);
      body.add(mesh(new THREE.OctahedronGeometry(r * 0.34, 0), crystal, 0, r * 2.95, 0));
      // Prism staff held forward-left.
      body.add(mesh(new THREE.CylinderGeometry(r * 0.06, r * 0.06, r * 2.8, 4), crystal, r * 0.55, r * 1.4, r * 0.75));
      const tip = mesh(new THREE.OctahedronGeometry(r * 0.32, 0), prism, r * 0.55, r * 2.95, r * 0.75);
      tip.scale.y = 1.6;
      body.add(tip);
      spinners.push(tip);
      orbit = new THREE.Group();
      orbit.position.y = r * 3.0;
      for (let i = 0; i < 3; i++) {
        const a = (i * Math.PI * 2) / 3;
        orbit.add(mesh(new THREE.OctahedronGeometry(r * 0.2, 0), prism, Math.cos(a) * r * 0.75, 0, Math.sin(a) * r * 0.75));
      }
      body.add(orbit);
      height = r * 3.6;
      break;
    }
  }
  return { root, body, spinners, orbit, hover, mats, height };
}

export interface MinionRig {
  root: THREE.Group;
  body: THREE.Mesh;
  shield: THREE.Mesh;
  mats: THREE.MeshLambertMaterial[];
}

const minionGeo = [
  (() => {
    // West: arrowhead drone pointing forward.
    const g = new THREE.ConeGeometry(12, 28, 3);
    g.rotateZ(-Math.PI / 2);
    return g;
  })(),
  new THREE.BoxGeometry(21, 21, 21),
];
const shieldGeo = new THREE.IcosahedronGeometry(19, 1);

export function buildMinion(team: 0 | 1): MinionRig {
  const mat = lambert(TEAM_COLOR[team]);
  const root = new THREE.Group();
  const body = mesh(minionGeo[team], mat, 0, team === 0 ? 13 : 12, 0);
  root.add(body);
  const legMat = lambert(TEAM_DARK[team]);
  root.add(mesh(new THREE.BoxGeometry(15, 5, 15), legMat, 0, 2.5, 0));
  const shield = new THREE.Mesh(shieldGeo, new THREE.MeshBasicMaterial({ color: 0xe8eef6, transparent: true, opacity: 0.28, wireframe: true }));
  shield.position.y = 12;
  root.add(shield);
  return { root, body, shield, mats: [mat, legMat] };
}

export interface StructRig {
  root: THREE.Group;
  alive: THREE.Group;
  rubble: THREE.Group;
  crystal: THREE.Mesh;
  dome: THREE.Mesh | null;
  fadeMats: THREE.Material[];
  mats: THREE.MeshLambertMaterial[];
  height: number;
}

export function buildTower(team: 0 | 1): StructRig {
  const root = new THREE.Group();
  const alive = new THREE.Group();
  root.add(alive);
  const stone = lambert(0x6b6f78);
  const teamMat = lambert(TEAM_DARK[team]);
  const glow = lambert(TEAM_COLOR[team], TEAM_COLOR[team], 0.8);
  alive.add(mesh(new THREE.CylinderGeometry(32, 38, 14, 6), stone, 0, 7, 0));
  alive.add(mesh(new THREE.CylinderGeometry(15, 23, 74, 6), teamMat, 0, 51, 0));
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI * 2) / 3 + 0.5;
    const fin = mesh(new THREE.BoxGeometry(6, 46, 16), stone, Math.cos(a) * 20, 40, Math.sin(a) * 20);
    fin.rotation.y = -a;
    alive.add(fin);
  }
  const crystal = mesh(new THREE.OctahedronGeometry(17, 0), glow, 0, 108, 0);
  crystal.scale.y = 1.4;
  alive.add(crystal);
  const rubble = makeRubble(0x4a4d55, 28);
  root.add(rubble);
  const mats = [stone, teamMat, glow];
  return { root, alive, rubble, crystal, dome: null, fadeMats: mats, mats, height: 130 };
}

export function buildCore(team: 0 | 1): StructRig {
  const root = new THREE.Group();
  const alive = new THREE.Group();
  root.add(alive);
  const stone = lambert(0x5d616b);
  const teamMat = lambert(TEAM_DARK[team]);
  const glow = lambert(TEAM_COLOR[team], TEAM_COLOR[team], 0.9);
  alive.add(mesh(new THREE.CylinderGeometry(50, 56, 16, 6), stone, 0, 8, 0));
  alive.add(mesh(new THREE.CylinderGeometry(38, 44, 10, 6), teamMat, 0, 21, 0));
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    alive.add(mesh(new THREE.BoxGeometry(8, 34, 8), stone, Math.cos(a) * 40, 38, Math.sin(a) * 40));
  }
  const crystal = mesh(new THREE.OctahedronGeometry(26, 0), glow, 0, 66, 0);
  crystal.scale.y = 1.35;
  alive.add(crystal);
  const domeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, wireframe: true });
  const dome = new THREE.Mesh(new THREE.IcosahedronGeometry(68, 1), domeMat);
  dome.position.y = 18;
  dome.scale.y = 0.85;
  alive.add(dome);
  const rubble = makeRubble(0x41444c, 44);
  root.add(rubble);
  const mats = [stone, teamMat, glow];
  return { root, alive, rubble, crystal, dome, fadeMats: mats, mats, height: 105 };
}

function makeRubble(color: number, r: number): THREE.Group {
  const g = new THREE.Group();
  const mat = lambert(color);
  for (let i = 0; i < 7; i++) {
    const a = i * 1.7;
    const d = (i % 3) * r * 0.3;
    const m = mesh(new THREE.DodecahedronGeometry(6 + (i % 4) * 3, 0), mat, Math.cos(a) * d, 4, Math.sin(a) * d);
    m.rotation.set(i, i * 2, 0);
    g.add(m);
  }
  g.visible = false;
  return g;
}

export interface RelayRig {
  root: THREE.Group;
  ring: THREE.Mesh;
  core: THREE.Mesh;
  pylons: THREE.Mesh[];
  glow: THREE.MeshLambertMaterial;
  pylonMats: THREE.MeshLambertMaterial[];
}

/** The relay: a stone dais with four pylons and a floating, turning ring around a beacon. */
export function buildRelay(radius: number): RelayRig {
  const root = new THREE.Group();
  const stone = lambert(0x575c66);
  const glow = lambert(0xffd166, 0xffd166, 0.6);
  root.add(mesh(new THREE.CylinderGeometry(radius * 0.42, radius * 0.5, 6, 8), stone, 0, 3, 0));
  const pylons: THREE.Mesh[] = [];
  const pylonMats: THREE.MeshLambertMaterial[] = [];
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const pm = lambert(0x9aa3b0, 0x000000, 0.8);
    pylonMats.push(pm);
    const p = mesh(new THREE.CylinderGeometry(4, 7, 44, 5), stone, Math.cos(a) * (radius + 10), 22, Math.sin(a) * (radius + 10));
    root.add(p);
    const cap = mesh(new THREE.OctahedronGeometry(7, 0), pm, Math.cos(a) * (radius + 10), 50, Math.sin(a) * (radius + 10));
    root.add(cap);
    pylons.push(cap);
  }
  const ring = mesh(new THREE.TorusGeometry(24, 3.5, 4, 16), glow, 0, 40, 0);
  root.add(ring);
  const core = mesh(new THREE.OctahedronGeometry(11, 0), glow, 0, 40, 0);
  root.add(core);
  return { root, ring, core, pylons, glow, pylonMats };
}
