// All gameplay numbers live here so server and client share them.
// Seconds are converted to ticks by the simulation.

export const TICK_RATE = 30;
export const DT = 1 / TICK_RATE;
/** Server broadcasts a snapshot every N ticks (30 / 2 = 15 per second). */
export const SNAPSHOT_EVERY = 2;

export const WORLD_W = 1600;
export const WORLD_H = 900;

export type HeroId = 'cairn' | 'wisp' | 'loom' | 'harrow' | 'tessel';
export const HERO_IDS: HeroId[] = ['cairn', 'wisp', 'loom', 'harrow', 'tessel'];
export const isHeroId = (v: unknown): v is HeroId => typeof v === 'string' && (HERO_IDS as string[]).includes(v);
export type Slot = 'basic' | 'q' | 'e' | 'r';
export const SLOTS: Slot[] = ['basic', 'q', 'e', 'r'];

export const MATCH = {
  /** First wave spawns at this time, then every waveInterval. 0 => waves at 0:00, 0:20, ... 1:40 ... */
  firstWave: 0,
  waveInterval: 20,
  minionsPerWave: 3,
  respawnSeconds: 8,
  relayOpenAt: 90,
  relayCaptureSeconds: 5,
  relayReopenSeconds: 90,
  relayShieldFraction: 0.3,
  relayRadius: 72,
  upgradeAt: 240,
  /** Hard cap; the match is decided on structure health if it is reached. */
  timeLimit: 15 * 60,
  /** Heroes standing on their own spawn pad regain this fraction of max health per second. */
  spawnRegen: 0.12,
  spawnPadRadius: 95,
  /** Regeneration only works after this long without taking damage. */
  spawnRegenSafeSeconds: 4,
  /** Hero damage multiplier against a tower with no enemy minions near it. */
  heroStructureMult: 0.5,
  escortRadius: 320,
  /** Kill credit window. */
  assistSeconds: 6,
  /** Minion strength grows each minute so matches resolve. */
  minionGrowthPerMinute: 0.12,
  // --- Tower fall and comeback (tuned with scripts/balance.ts; see docs/balance/README.md) ---
  /** After a team destroys the enemy tower, its next `breachWaves` waves spawn this much stronger. */
  breachBonus: 0.35,
  breachWaves: 3,
  /** Bonus kept by later waves once that one-minute breach window has passed. */
  breachLasting: 0.25,
  /** Respawn time for a team whose own tower has fallen (home-defence advantage). */
  defenderRespawnSeconds: 6,
  /** Relay wave-shield fraction for a team whose own tower has fallen. */
  relayComebackShield: 0.6,
  /** A destroyed tower rebuilds once, this long after falling, as soon as no enemy minion is near it. */
  towerRebuildSeconds: 60,
  /** Health fraction a rebuilt tower returns with. */
  towerRebuildHp: 0.5,
  /** Towers that fall after this match time (seconds) do not rebuild. */
  towerRebuildUntil: 510,
  /** From this match time (seconds) minions grow by lateSurgePerMinute extra each minute. */
  lateSurgeAt: 540,
  lateSurgePerMinute: 0.6,
};

export const DASH = {
  duration: 0.15,
  speed: 760, // 0.15 s * 760 = 114 units
  cooldown: 5,
};

export interface AbilityTuning {
  name: string;
  cooldown: number;
  /** Wind-up before the effect lands. Telegraphed during this time. */
  windup: number;
  /** Lockout after the effect while the hero cannot cast and moves slowly. */
  recovery: number;
  /** Movement multiplier while winding up / recovering. */
  castMove: number;
  range: number;
  damage: number;
  radius: number;
  /** Projectile speed when the ability fires one. */
  speed: number;
  /** Cone half angle in degrees (for cones/sweeps). */
  arc: number;
  duration: number;
  amount: number;
  /** Fraction (slow strength etc.) */
  power: number;
  count: number;
  desc: string;
}

function ab(p: Partial<AbilityTuning> & { name: string; desc: string }): AbilityTuning {
  return {
    cooldown: 1,
    windup: 0,
    recovery: 0,
    castMove: 1,
    range: 0,
    damage: 0,
    radius: 0,
    speed: 0,
    arc: 0,
    duration: 0,
    amount: 0,
    power: 0,
    count: 1,
    ...p,
  };
}

export interface HeroTuning {
  id: HeroId;
  name: string;
  role: string;
  /** One line: what this hero is for and what beats it. */
  blurb: string;
  /** Short counterplay hint for its signature ability (controls panel, hero cards). */
  counter: string;
  maxHp: number;
  speed: number;
  radius: number;
  basic: AbilityTuning;
  q: AbilityTuning;
  e: AbilityTuning;
  r: AbilityTuning;
  /** Upgrade descriptions offered at 4:00. */
  upgradeQ: string;
  upgradeE: string;
  /** In-match callouts: how to answer each telegraphed ability when it targets you. */
  tells: Partial<Record<Slot, string>>;
}

export const UPGRADE = {
  qCooldownMult: 0.65,
  cairnShieldMult: 1.5,
  wispFieldRadiusMult: 1.35,
  wispFieldSlow: 0.55,
  loomBarrierLengthMult: 1.45,
  loomBarrierExtraSeconds: 1.5,
  harrowBraceExtraSeconds: 1,
  harrowBraceReduction: 0.65,
  tesselRootExtraSeconds: 0.4,
  tesselMarkRadiusMult: 1.2,
};

/** Shared crowd-control numbers. */
export const CONTROL = {
  /** Extra stagger and damage when a shove drives a unit into terrain or the map edge. */
  wallSlamStagger: 0.9,
  wallSlamDamage: 35,
  /** Ticks a shove lasts (its distance is covered evenly over this time). */
  knockSeconds: 0.2,
  /** Harrow's leap flight time after the landing circle has been shown. */
  leapSeconds: 0.3,
  /** Movement multiplier while Brace is up. */
  braceMove: 0.85,
  /** Radius of the mark a Brand puts on its carrier. */
  brandRadius: 52,
  brandDamageMult: 1.5,
  brandRootExtra: 0.5,
  /** Ignite damage multiplier against minions. */
  igniteMinionMult: 0.6,
};

export const HEROES: Record<HeroId, HeroTuning> = {
  cairn: {
    id: 'cairn',
    name: 'Cairn',
    role: 'Frontline',
    blurb: 'Durable bruiser who punishes clumps with slow, marked slams. Kite it; it has no gap closer.',
    counter: 'Faultline and Landfall show their exact area before landing: step out sideways or dash.',
    maxHp: 900,
    speed: 182,
    radius: 21,
    basic: ab({
      name: 'Sweep', desc: 'Short aimed sweep in front of you.',
      cooldown: 0.85, windup: 0.18, recovery: 0.1, castMove: 0.75, range: 88, arc: 55, damage: 62,
    }),
    q: ab({
      name: 'Faultline', desc: 'Mark a cone, then stagger every enemy inside it.',
      cooldown: 8, windup: 0.4, recovery: 0.45, castMove: 0.35, range: 190, arc: 34, damage: 70, duration: 0.9,
    }),
    e: ab({
      name: 'Bulwark', desc: 'Shield yourself, or the ally nearest your cursor.',
      cooldown: 10, range: 260, amount: 170, duration: 3.5,
    }),
    r: ab({
      name: 'Landfall', desc: 'Mark a circle; it slams after a delay and staggers.',
      cooldown: 16, windup: 0.85, recovery: 0.35, castMove: 0.5, range: 280, radius: 100, damage: 150, duration: 0.6,
    }),
    upgradeQ: 'Faultline cooldown -35%',
    upgradeE: 'Bulwark shield +50%',
    tells: { q: 'step out of the cone', r: 'leave the circle' },
  },
  wisp: {
    id: 'wisp',
    name: 'Wisp',
    role: 'Ranged',
    blurb: 'Fragile long-range damage. Dive it, root it, or hide behind a Weave.',
    counter: 'Lance charges for 0.6 s along a visible lane: move off the line. Weave blocks it.',
    maxHp: 580,
    speed: 200,
    radius: 17,
    basic: ab({
      name: 'Bolt', desc: 'Aimed bolt.',
      cooldown: 0.55, range: 540, speed: 680, radius: 7, damage: 40,
    }),
    q: ab({
      name: 'Lance', desc: 'Charge, then release a piercing shot that tracks your aim while charging.',
      cooldown: 7, windup: 0.6, recovery: 0.15, castMove: 0.45, range: 780, speed: 1050, radius: 11, damage: 105,
    }),
    e: ab({
      name: 'Mire', desc: 'Place a visible field that slows enemies.',
      cooldown: 11, range: 400, radius: 96, duration: 3.2, power: 0.4,
    }),
    r: ab({
      name: 'Flurry', desc: 'Fire a short aimed volley.',
      cooldown: 15, range: 560, speed: 760, radius: 7, damage: 38, count: 6, duration: 0.6,
    }),
    upgradeQ: 'Lance cooldown -35%',
    upgradeE: 'Mire radius +35%, slow 55%',
    tells: { q: 'move off the line', e: 'walk out of the field' },
  },
  loom: {
    id: 'loom',
    name: 'Loom',
    role: 'Support',
    blurb: 'Keeps allies alive and blocks shots. Kill it first or bait out Weave.',
    counter: 'Weave only stops projectiles; melee, slams and marks go through. Haven is a fixed circle: fight outside it.',
    maxHp: 660,
    speed: 195,
    radius: 18,
    basic: ab({
      name: 'Needle', desc: 'Aimed needle.',
      cooldown: 0.5, range: 500, speed: 720, radius: 6, damage: 30,
    }),
    q: ab({
      name: 'Mend', desc: 'Pulse that heals the first ally hero it touches.',
      cooldown: 7, range: 560, speed: 620, radius: 14, amount: 140,
    }),
    e: ab({
      name: 'Weave', desc: 'Place a barrier that absorbs enemy projectiles.',
      cooldown: 12, range: 320, radius: 70, duration: 4,
    }),
    r: ab({
      name: 'Haven', desc: 'Mark an area that heals allies inside over time.',
      cooldown: 18, range: 360, radius: 112, duration: 4, amount: 45,
    }),
    upgradeQ: 'Mend cooldown -35%',
    upgradeE: 'Weave 45% longer and lasts 1.5 s more',
    tells: { r: 'fight outside the circle' },
  },
  harrow: {
    id: 'harrow',
    name: 'Harrow',
    role: 'Vanguard',
    blurb: 'Short-range initiator that shoves heroes out of position. Committed once it charges: root, slow or wall it off.',
    counter: 'Ram locks its direction while the horns lower (0.45 s): sidestep the marked lane, keep walls away from your back. Roots stop it from charging.',
    maxHp: 1200,
    speed: 186,
    radius: 22,
    basic: ab({
      name: 'Gore', desc: 'Short, wide horn swipe.',
      cooldown: 0.75, windup: 0.16, recovery: 0.1, castMove: 0.7, range: 78, arc: 62, damage: 72,
    }),
    q: ab({
      name: 'Ram',
      desc: 'Lower your horns for 0.45 s (the lane is marked and locked), then charge. The first enemy hero hit is shoved back and staggered; slamming it into a wall staggers longer.',
      cooldown: 8, windup: 0.45, recovery: 0.3, castMove: 0, range: 330, speed: 900, radius: 24, damage: 95,
      amount: 120, duration: 0.45,
    }),
    e: ab({
      name: 'Brace', desc: 'For 2 s take 50% less damage and ignore stagger, roots and shoves. You move 15% slower.',
      cooldown: 12, duration: 2, power: 0.5,
    }),
    r: ab({
      name: 'Breakline',
      desc: 'Mark a landing circle (0.7 s), then leap to it. Enemies inside are knocked outward and staggered.',
      cooldown: 18, windup: 0.7, recovery: 0.3, castMove: 0, range: 380, radius: 120, damage: 130, amount: 75, duration: 0.5,
    }),
    upgradeQ: 'Ram cooldown -35%',
    upgradeE: 'Brace lasts 1 s longer and blocks 65%',
    tells: { q: 'sidestep the lane', r: 'leave the circle' },
  },
  tessel: {
    id: 'tessel',
    name: 'Tessel',
    role: 'Controller',
    blurb: 'Zones the lane with visible marks, then roots whoever stays in them. Weak if rushed before marks are down.',
    counter: 'Marks are visible to everyone and flash for 0.4 s before Ignite: walk out. A Branded hero carries a mark: stay apart until it erupts.',
    maxHp: 650,
    speed: 194,
    radius: 17,
    basic: ab({
      name: 'Shard', desc: 'Aimed crystal shard.',
      cooldown: 0.6, range: 520, speed: 640, radius: 7, damage: 48,
    }),
    q: ab({
      name: 'Etch', desc: 'Etch a glowing mark on the ground at the cursor. Up to 3 marks last 7 s each; everyone can see them.',
      cooldown: 3.2, range: 520, radius: 78, duration: 7, count: 3,
    }),
    e: ab({
      name: 'Ignite',
      desc: 'Your marks and Branded enemies flash for 0.4 s, then erupt: damage and a 0.9 s root to enemies inside. Needs at least one mark.',
      cooldown: 7, damage: 110, duration: 0.9, power: 0.4,
    }),
    r: ab({
      name: 'Brand',
      desc: 'Focus for 0.3 s (aim line shown), then fire a fast bolt. The first enemy hero hit is Branded for 4 s and carries a mark; Ignite hits it 50% harder.',
      cooldown: 15, windup: 0.3, recovery: 0.1, castMove: 0.5, range: 720, speed: 1100, radius: 10, damage: 60, duration: 4,
    }),
    upgradeQ: 'Etch cooldown -35%',
    upgradeE: 'Ignite roots 0.4 s longer; marks 20% wider',
    tells: { q: 'walk out of the mark', e: 'leave the marks now', r: 'step off the line' },
  },
};

export const MINION = {
  maxHp: 300,
  speed: 92,
  radius: 12,
  damage: 20,
  attackInterval: 1.0,
  windup: 0.3,
  attackRange: 34,
  aggroRange: 170,
  /** Damage multiplier against structures. */
  structureMult: 1.6,
};

export const TOWER = {
  maxHp: 1300,
  radius: 30,
  range: 255,
  interval: 1.2,
  orbSpeed: 560,
  damageMinion: 110,
  damageHero: 135,
};

export const CORE = {
  maxHp: 1000,
  radius: 46,
};
