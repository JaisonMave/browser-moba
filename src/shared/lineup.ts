// Seats and hero choice are independent: a seat fixes the team and spawn point, the lineup
// (one hero per seat) is chosen separately. Opposing teams may field the same hero (mirror
// matches); a team never fields the same hero twice.
import { HEROES, HERO_IDS, isHeroId, type HeroId } from './tuning';
import type { Team } from './map';
import type { MatchConfig, MatchMode, SeatConfig } from './types';
import { Rng } from './rng';

export const SEAT_COUNT = 6;
/** Seats used by a duel: one West seat against one East seat. */
export const DUEL_SEATS: [number, number] = [1, 4];
/** The seat a local player takes in practice and duels. */
export const LOCAL_SEAT = 1;

/** Default hero per seat before anyone chooses (seats 0-2 West, 3-5 East). */
export const DEFAULT_LINEUP: HeroId[] = ['cairn', 'wisp', 'loom', 'cairn', 'wisp', 'loom'];

export function seatTeam(seat: number): Team {
  return seat < 3 ? 0 : 1;
}

export function teamSeats(team: Team): number[] {
  return team === 0 ? [0, 1, 2] : [3, 4, 5];
}

export function botName(hero: HeroId): string {
  return `${HEROES[hero].name} bot`;
}

/** True when the lineup has six valid heroes and no team repeats one. */
export function validLineup(lineup: unknown): lineup is HeroId[] {
  if (!Array.isArray(lineup) || lineup.length !== SEAT_COUNT || !lineup.every(isHeroId)) return false;
  for (const t of [0, 1] as Team[]) {
    const hs = teamSeats(t).map((s) => lineup[s]);
    if (new Set(hs).size !== hs.length) return false;
  }
  return true;
}

/**
 * Builds the seat list for a match. `humans` maps seat -> player name; other seats are bots.
 * A duel uses only DUEL_SEATS.
 */
export function buildSeats(lineup: HeroId[], humans: Map<number, string>, mode: MatchMode = 'match'): SeatConfig[] {
  const list = mode === 'duel' ? DUEL_SEATS : [0, 1, 2, 3, 4, 5];
  return list.map((seat) => {
    const human = humans.get(seat);
    const hero = lineup[seat];
    return { seat, hero, team: seatTeam(seat), name: human ?? botName(hero), bot: human === undefined };
  });
}

/** Default lineup with the given humans (kept for tests and tools). */
export function defaultSeats(humans: Map<number, string>, mode: MatchMode = 'match'): MatchConfig['seats'] {
  return buildSeats(DEFAULT_LINEUP, humans, mode);
}

/** Teammates that round out a practice team around the player's hero. */
const PRACTICE_ALLIES: Record<HeroId, [HeroId, HeroId]> = {
  cairn: ['wisp', 'loom'],
  wisp: ['cairn', 'loom'],
  loom: ['cairn', 'wisp'],
  harrow: ['wisp', 'loom'],
  tessel: ['cairn', 'loom'],
};

export type EnemyLineup = 'random' | 'mirror' | 'classic';

/** Melee heroes that hold the front line. A team gets exactly one in a random draw. */
export const FRONTLINE: HeroId[] = ['cairn', 'harrow'];

/**
 * A role-shaped team for a seed: one frontliner and two different ranged heroes. Bot matches
 * with two frontliners lose about 3 in 4 (docs/balance/README.md), so random draws avoid them;
 * players can still pick any lineup in a room.
 */
export function randomTeam(seed: number): HeroId[] {
  const rng = new Rng(seed ^ 0x2c1b3c6d);
  const ranged = HERO_IDS.filter((h) => !FRONTLINE.includes(h));
  const front = FRONTLINE[rng.int(FRONTLINE.length)];
  const a = ranged.splice(rng.int(ranged.length), 1)[0];
  const b = ranged.splice(rng.int(ranged.length), 1)[0];
  return [a, front, b];
}

/**
 * Lineup for a local match: the player's hero in LOCAL_SEAT. In a duel, `opponent` plays the
 * East duel seat. In practice, two teammates fill the rest of West and `enemies` picks East.
 */
export function practiceLineup(hero: HeroId, mode: MatchMode, seed: number, enemies: EnemyLineup = 'random', opponent: HeroId = 'wisp'): HeroId[] {
  const [a, b] = PRACTICE_ALLIES[hero];
  const west: HeroId[] = [a, hero, b];
  let east: HeroId[];
  if (mode === 'duel') {
    east = [...DEFAULT_LINEUP.slice(3)];
    // Keep the East team unique while putting the chosen opponent in the duel seat.
    const i = east.indexOf(opponent);
    if (i >= 0) east[i] = east[1];
    east[1] = opponent;
  } else if (enemies === 'mirror') east = [...west];
  else if (enemies === 'classic') east = ['cairn', 'wisp', 'loom'];
  else east = randomTeam(seed);
  return [...west, ...east];
}

/**
 * Returns the lineup after `seat` switches to `hero`. A bot teammate already playing that hero
 * swaps to the seat's old hero. Returns null when a human teammate (in `humanSeats`) plays it.
 */
export function pickHero(lineup: HeroId[], seat: number, hero: HeroId, humanSeats: Set<number>): HeroId[] | null {
  const next = [...lineup];
  const old = next[seat];
  if (old === hero) return next;
  for (const s of teamSeats(seatTeam(seat))) {
    if (s === seat || next[s] !== hero) continue;
    if (humanSeats.has(s)) return null;
    next[s] = old;
  }
  next[seat] = hero;
  return next;
}
