import type { HeroId, Slot } from './tuning';
import type { Team } from './map';

/** Button bits in an input command. */
export const BTN = {
  basic: 1,
  q: 2,
  e: 4,
  r: 8,
  dash: 16,
} as const;
export const BTN_MASK = 31;

/** The single command format used by humans (local or online) and bots. */
export interface InputCmd {
  seq: number;
  /** Movement axis, each -1, 0 or 1. */
  mx: number;
  my: number;
  /** Aim point in world coordinates. */
  ax: number;
  ay: number;
  /** Held or freshly pressed buttons (BTN bits). */
  b: number;
  /** Upgrade choice: 0 none, 1 = Q cooldown, 2 = larger E. */
  up: number;
}

export function emptyInput(seq = 0): InputCmd {
  return { seq, mx: 0, my: 0, ax: 800, ay: 560, b: 0, up: 0 };
}

export type MatchMode = 'match' | 'duel';

export interface SeatConfig {
  seat: number;
  hero: HeroId;
  team: Team;
  name: string;
  bot: boolean;
}

export interface MatchConfig {
  matchId: number;
  seed: number;
  mode: MatchMode;
  seats: SeatConfig[];
}

// ---------------------------------------------------------------------------
// Snapshot: everything a client needs to render one tick.

export interface CastSnap {
  s: Slot;
  /** progress 0..1 */
  p: number;
  a: number;
  tx: number;
  ty: number;
}

/** Forced movement: Harrow's charge or leap, or a unit being shoved. p = progress 0..1. */
export interface MotionSnap {
  k: 'charge' | 'leap' | 'knock';
  p: number;
  /** Charge/leap: destination. Knock: end point of the shove. */
  tx: number;
  ty: number;
}

export interface HeroSnap {
  id: number;
  seat: number;
  t: Team;
  h: HeroId;
  n: string;
  bot: boolean;
  x: number;
  y: number;
  hp: number;
  mhp: number;
  sh: number;
  a: number;
  alive: boolean;
  /** Respawn seconds remaining when dead. */
  rs: number;
  cast: CastSnap | null;
  rec: boolean;
  /** Cooldowns remaining in seconds: basic, q, e, r, dash */
  cd: number[];
  cdMax: number[];
  stg: boolean;
  slow: boolean;
  /** Rooted: cannot walk, dash, charge or leap. */
  root: boolean;
  /** Harrow's Brace: damage reduced, immune to stagger, root and shoves. */
  brace: boolean;
  mo: MotionSnap | null;
  dash: boolean;
  up: number;
  upOffer: boolean;
  k: number;
  d: number;
  dmg: number;
  heal: number;
}

export interface MinionSnap {
  id: number;
  t: Team;
  x: number;
  y: number;
  hp: number;
  mhp: number;
  sh: number;
  /** Attack wind-up progress 0..1, or -1. */
  w: number;
}

export interface StructSnap {
  id: number;
  k: 'tower' | 'core';
  t: Team;
  x: number;
  y: number;
  hp: number;
  mhp: number;
  alive: boolean;
  /** Protected (core while tower stands). */
  prot: boolean;
  /** Fortified: hero damage reduced because no enemy minion escorts are near. */
  fort: boolean;
  /** Current target entity id (towers), or 0. */
  tg: number;
  /** Seconds until a fallen tower rebuilds, or -1 when it will not. */
  rb: number;
}

export type ProjKind = 'bolt' | 'lance' | 'needle' | 'mend' | 'flurry' | 'orb' | 'shard' | 'brand';

export interface ProjSnap {
  id: number;
  k: ProjKind;
  t: Team;
  x: number;
  y: number;
  a: number;
  r: number;
}

export type ZoneKind = 'mire' | 'haven';

export interface ZoneSnap {
  id: number;
  k: ZoneKind;
  t: Team;
  x: number;
  y: number;
  r: number;
  /** Remaining fraction 0..1 */
  p: number;
}

/** Tessel's ground mark (or a Brand carried by a hero when `on` is set). */
export interface MarkSnap {
  id: number;
  t: Team;
  x: number;
  y: number;
  r: number;
  /** Remaining life fraction 0..1 */
  p: number;
  /** Ignite fuse progress 0..1 once detonation is triggered, else -1. */
  f: number;
  /** Hero id carrying a Brand, or 0 for a ground mark. */
  on: number;
}

export interface BarrierSnap {
  id: number;
  t: Team;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  p: number;
}

export interface RelaySnap {
  open: boolean;
  /** Seconds until open (when closed). */
  opensIn: number;
  /** Capture progress 0..1 */
  prog: number;
  /** Team currently capturing (-1 none). */
  cap: number;
  contested: boolean;
  /** Pending reward per team: the next wave of that team is shielded. */
  reward: [boolean, boolean];
  captures: [number, number];
}

export type SimEvent =
  | { e: 'dmg'; id: number; x: number; y: number; v: number; src: number; shield: boolean }
  | { e: 'heal'; id: number; x: number; y: number; v: number }
  | { e: 'shield'; id: number; x: number; y: number; v: number }
  | { e: 'blocked'; x: number; y: number }
  | { e: 'death'; id: number; x: number; y: number; kind: 'hero' | 'minion'; t: Team; by: number }
  | { e: 'cast'; id: number; s: Slot | 'dash'; h: HeroId; x: number; y: number }
  | { e: 'fire'; id: number; s: Slot; h: HeroId; x: number; y: number }
  | { e: 'slam'; x: number; y: number; r: number; t: Team }
  | { e: 'capture'; t: Team }
  | { e: 'contest' }
  | { e: 'relayOpen' }
  | { e: 'wave'; t: Team; shielded: boolean }
  | { e: 'structDown'; id: number; k: 'tower' | 'core'; t: Team; x: number; y: number }
  | { e: 'impact'; k: 'ram' | 'wall' | 'land' | 'ignite' | 'brand'; x: number; y: number; r: number; t: Team }
  | { e: 'structUp'; id: number; t: Team; x: number; y: number }
  | { e: 'upgradeOffer' }
  | { e: 'upgrade'; id: number; choice: number }
  | { e: 'respawn'; id: number }
  | { e: 'end' };

export interface PlayerResult {
  seat: number;
  name: string;
  hero: HeroId;
  team: Team;
  bot: boolean;
  kills: number;
  deaths: number;
  damage: number;
  healing: number;
  upgrade: number;
}

export interface MatchResult {
  matchId: number;
  mode: MatchMode;
  /** 0 west, 1 east, -1 draw */
  winner: number;
  reason: 'core' | 'draw' | 'timeout' | 'duel';
  duration: number;
  /** Seconds at which each team's tower fell, or null. Index by tower owner. */
  towerDown: [number | null, number | null];
  relayCaptures: [number, number];
  shieldedWaves: [number, number];
  /** Towers rebuilt per team. */
  rebuilds: [number, number];
  players: PlayerResult[];
}

export interface Snapshot {
  matchId: number;
  mode: MatchMode;
  tick: number;
  time: number;
  heroes: HeroSnap[];
  minions: MinionSnap[];
  structs: StructSnap[];
  projs: ProjSnap[];
  zones: ZoneSnap[];
  barriers: BarrierSnap[];
  marks: MarkSnap[];
  relay: RelaySnap;
  nextWave: number;
  upgradeOpen: boolean;
  events: SimEvent[];
  result: MatchResult | null;
}

export const TEAM_NAMES = ['West', 'East'] as const;
