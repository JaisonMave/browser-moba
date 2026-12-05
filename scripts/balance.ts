// Reproducible balance batch: seeded bot-only matches in direct simulation.
//
//   npm run balance -- [--matches 60] [--comp classic|random|cairn,wisp,loom/harrow,tessel,loom]
//                      [--set breachBonus=0] [--label name] [--out test-results/balance-x.json]
//
// Seeds are 1000 + i * 7919 (the same series as scripts/measure.ts), so two runs with the same
// --matches and --comp play the same seeds and differ only in rules/tuning.
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Simulation } from '../src/shared/sim';
import { CORE, HEROES, HERO_IDS, MATCH, MINION, TICK_RATE, TOWER, type HeroId } from '../src/shared/tuning';
import type { MatchConfig, SimEvent } from '../src/shared/types';
import { Rng } from '../src/shared/rng';
import { randomTeam } from '../src/shared/lineup';

const argv = process.argv.slice(2);
function arg(name: string, def: string): string {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def;
}
function args(name: string): string[] {
  const out: string[] = [];
  argv.forEach((a, i) => {
    if (a === `--${name}` && argv[i + 1] !== undefined) out.push(argv[i + 1]);
  });
  return out;
}

const count = Number(arg('matches', '60'));
const comp = arg('comp', 'classic');
const label = arg('label', comp);
const out = arg('out', '');
// --set key=value overrides MATCH.key; --set TOWER.key=value / CORE.key / MINION.key for those tables.
const TABLES: Record<string, Record<string, number>> = { MATCH, TOWER, CORE, MINION } as unknown as Record<string, Record<string, number>>;
for (const kv of args('set')) {
  const [path, v] = kv.split('=');
  const [tbl, key] = path.includes('.') ? path.split('.') : ['MATCH', path];
  const t = TABLES[tbl];
  if (!t || !(key in t)) throw new Error(`unknown tuning key ${path}`);
  t[key] = Number(v);
}

function teams(i: number, seed: number): [HeroId[], HeroId[]] {
  if (comp === 'classic') return [['cairn', 'wisp', 'loom'], ['cairn', 'wisp', 'loom']];
  if (comp === 'random') {
    // Each team draws three different heroes; the draw depends only on the seed.
    const rng = new Rng(seed ^ 0x5bd1e995);
    const pick = (): HeroId[] => {
      const pool = [...HERO_IDS];
      const t: HeroId[] = [];
      for (let k = 0; k < 3; k++) t.push(pool.splice(rng.int(pool.length), 1)[0]);
      return t;
    };
    const w = pick();
    const e = pick();
    // Alternate sides every other match so a lineup is not tied to one side.
    return i % 2 ? [e, w] : [w, e];
  }
  if (comp === 'roles') {
    // The draw used for random practice opponents: one frontliner and two ranged heroes.
    const w = randomTeam(seed);
    const e = randomTeam(seed * 31 + 7);
    return i % 2 ? [e, w] : [w, e];
  }
  const [w, e] = comp.split('/').map((s) => s.split(',') as HeroId[]);
  for (const h of [...w, ...e]) if (!HEROES[h]) throw new Error(`unknown hero ${h}`);
  return [w, e];
}

interface Row {
  seed: number;
  west: HeroId[];
  east: HeroId[];
  winner: number;
  reason: string;
  duration: number;
  towerDown: [number | null, number | null];
  firstTowerTeam: number; // team that DESTROYED the first tower, -1 none
  firstTowerTime: number | null;
  secondTowerTime: number | null;
  firstTowerTakerWon: boolean | null;
  relay: [number, number];
  kills: [number, number];
  firstFightTeam: number; // first team to win a fight by 2+ kills, -1 none
  firstFightTime: number | null;
  /** Core health fraction of the losing side when the first tower fell (for timing context). */
  coreHpAtEnd: [number, number];
  rebuilds: [number, number];
  players: { hero: HeroId; team: number; k: number; d: number; dmg: number; heal: number }[];
}

const fmt = (s: number | null) => (s === null ? '-' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const rows: Row[] = [];
const t0 = Date.now();
for (let i = 0; i < count; i++) {
  const seed = 1000 + i * 7919;
  const [west, east] = teams(i, seed);
  const seats: MatchConfig['seats'] = [];
  for (let s = 0; s < 6; s++) {
    const team = s < 3 ? 0 : 1;
    const hero = (team === 0 ? west : east)[s % 3];
    seats.push({ seat: s, hero, team, name: `${HEROES[hero].name} bot`, bot: true });
  }
  if (argv.includes('--reverse-seats')) seats.reverse();
  const sim = new Simulation({ matchId: i + 1, seed, mode: 'match', seats });
  const max = (MATCH.timeLimit + 5) * TICK_RATE;
  const kills: [number, number] = [0, 0];
  const recentDeaths: { t: number; team: number }[] = [];
  let firstFightTeam = -1;
  let firstFightTime: number | null = null;
  const teamOf = new Map(sim.heroes.map((h) => [h.id, h.team]));
  while (!sim.result && sim.tick < max) {
    sim.step();
    const evs: SimEvent[] = sim.snapshot().events;
    for (const ev of evs) {
      if (ev.e === 'death' && ev.kind === 'hero') {
        const victim = teamOf.get(ev.id)!;
        kills[1 - victim]++;
        recentDeaths.push({ t: sim.time, team: victim });
        while (recentDeaths.length && recentDeaths[0].t < sim.time - 12) recentDeaths.shift();
        if (firstFightTeam < 0) {
          const lost = [0, 1].map((tm) => recentDeaths.filter((d) => d.team === tm).length);
          for (const tm of [0, 1]) {
            // tm won a fight: the other side lost 2+ heroes while tm lost at most one.
            if (lost[1 - tm] >= 2 && lost[tm] <= 1) {
              firstFightTeam = tm;
              firstFightTime = sim.time;
            }
          }
        }
      }
    }
  }
  const r = sim.result!;
  const td = r.towerDown;
  let firstTowerTeam = -1;
  let firstTowerTime: number | null = null;
  let secondTowerTime: number | null = null;
  if (td[0] !== null || td[1] !== null) {
    // towerDown is indexed by owner; the destroyer is the other team.
    const ownerFirst = td[1] === null || (td[0] !== null && td[0] <= td[1]) ? 0 : 1;
    firstTowerTeam = 1 - ownerFirst;
    firstTowerTime = td[ownerFirst];
    secondTowerTime = td[1 - ownerFirst];
  }
  const core = (tm: 0 | 1) => {
    const c = sim.core(tm)!;
    return Math.max(0, c.hp) / c.maxHp;
  };
  rows.push({
    seed, west, east, winner: r.winner, reason: r.reason, duration: r.duration, towerDown: td,
    firstTowerTeam, firstTowerTime, secondTowerTime,
    firstTowerTakerWon: firstTowerTeam < 0 || r.winner < 0 ? null : r.winner === firstTowerTeam,
    relay: r.relayCaptures, kills, firstFightTeam, firstFightTime,
    coreHpAtEnd: [core(0), core(1)],
    rebuilds: [sim.rebuilds[0], sim.rebuilds[1]],
    players: r.players.map((p) => ({ hero: p.hero, team: p.team, k: p.kills, d: p.deaths, dmg: p.damage, heal: p.healing })),
  });
  console.log(
    `#${String(i + 1).padStart(2)} seed ${seed}: ${fmt(r.duration)} ${r.winner === -1 ? 'draw' : r.winner === 0 ? 'West' : 'East'} (${r.reason})` +
      ` firstTower ${fmt(firstTowerTime)} by ${firstTowerTeam < 0 ? '-' : firstTowerTeam ? 'E' : 'W'} second ${fmt(secondTowerTime)}` +
      ` relay ${r.relayCaptures.join('/')} kills ${kills.join('/')}` +
      (comp === 'classic' ? '' : ` [${west.join(',')} vs ${east.join(',')}]`),
  );
}

// ---------------------------------------------------------------------------
const durs = rows.map((r) => r.duration).sort((a, b) => a - b);
const q = (p: number) => durs[Math.min(durs.length - 1, Math.floor(p * durs.length))];
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const withTower = rows.filter((r) => r.firstTowerTakerWon !== null);
const takerWins = withTower.filter((r) => r.firstTowerTakerWon).length;
const ftimes = rows.map((r) => r.firstTowerTime).filter((x): x is number => x !== null).sort((a, b) => a - b);
const afterFirst = rows.filter((r) => r.firstTowerTime !== null).map((r) => r.duration - r.firstTowerTime!);
const bothTowers = rows.filter((r) => r.secondTowerTime !== null).length;
const fights = rows.filter((r) => r.firstFightTeam >= 0 && r.winner >= 0);
const fightWins = fights.filter((r) => r.winner === r.firstFightTeam).length;
const heroStats = new Map<HeroId, { games: number; wins: number }>();
for (const r of rows) {
  for (const [team, list] of [[0, r.west], [1, r.east]] as [number, HeroId[]][]) {
    for (const h of list) {
      const s = heroStats.get(h) ?? { games: 0, wins: 0 };
      s.games++;
      if (r.winner === team) s.wins++;
      heroStats.set(h, s);
    }
  }
}
const perHero = new Map<HeroId, { n: number; k: number; d: number; dmg: number; heal: number }>();
for (const r of rows) for (const p of r.players) {
  const s = perHero.get(p.hero) ?? { n: 0, k: 0, d: 0, dmg: 0, heal: 0 };
  s.n++; s.k += p.k; s.d += p.d; s.dmg += p.dmg; s.heal += p.heal;
  perHero.set(p.hero, s);
}
const summary = {
  label,
  comp,
  matches: count,
  seeds: `1000 + i*7919, i = 0..${count - 1}`,
  overrides: args('set'),
  westWins: rows.filter((r) => r.winner === 0).length,
  eastWins: rows.filter((r) => r.winner === 1).length,
  draws: rows.filter((r) => r.winner === -1).length,
  timeouts: rows.filter((r) => r.reason === 'timeout').length,
  duration: { min: durs[0], p25: q(0.25), median: q(0.5), p75: q(0.75), max: durs[durs.length - 1], mean: mean(durs) },
  inTarget: rows.filter((r) => r.duration >= 480 && r.duration <= 720).length,
  under8: rows.filter((r) => r.duration < 480).length,
  over12: rows.filter((r) => r.duration > 720).length,
  firstTower: { matches: ftimes.length, mean: mean(ftimes), median: ftimes[Math.floor(ftimes.length / 2)] ?? null },
  firstTowerTakerWinRate: withTower.length ? takerWins / withTower.length : null,
  firstTowerTakerWins: `${takerWins}/${withTower.length}`,
  bothTowersFell: bothTowers,
  meanSecondsFromFirstTowerToEnd: mean(afterFirst),
  firstFightWinnerWinRate: fights.length ? fightWins / fights.length : null,
  firstFightWinnerWins: `${fightWins}/${fights.length}`,
  relayCapturesPerMatch: mean(rows.map((r) => r.relay[0] + r.relay[1])),
  matchesWithRebuild: rows.filter((r) => r.rebuilds[0] + r.rebuilds[1] > 0).length,
  heroAverages: Object.fromEntries([...perHero].map(([h, s]) => [h, { kills: +(s.k / s.n).toFixed(2), deaths: +(s.d / s.n).toFixed(2), damage: Math.round(s.dmg / s.n), healing: Math.round(s.heal / s.n) }])),
  heroWinRates: Object.fromEntries([...heroStats].map(([h, s]) => [h, { games: s.games, wins: s.wins, rate: +(s.wins / s.games).toFixed(3) }])),
  realSeconds: (Date.now() - t0) / 1000,
};
console.log(`\n== ${label}: ${count} matches (${summary.realSeconds.toFixed(1)} s real time) ==`);
console.log(`wins West ${summary.westWins} / East ${summary.eastWins} / draws ${summary.draws}; timeouts ${summary.timeouts}`);
console.log(`duration min ${fmt(summary.duration.min)} p25 ${fmt(summary.duration.p25)} median ${fmt(summary.duration.median)} p75 ${fmt(summary.duration.p75)} max ${fmt(summary.duration.max)} mean ${fmt(summary.duration.mean)}`);
console.log(`8-12 min: ${summary.inTarget}/${count} (under 8: ${summary.under8}, over 12: ${summary.over12})`);
console.log(`first tower: ${summary.firstTower.matches} matches, mean ${fmt(summary.firstTower.mean)}, median ${fmt(summary.firstTower.median)}; taker won ${summary.firstTowerTakerWins}`);
console.log(`both towers fell in ${bothTowers}/${count}; mean ${summary.meanSecondsFromFirstTowerToEnd.toFixed(0)} s from first tower to end`);
console.log(`first won fight (2+ kills, <=1 loss in 12 s): winner's team won ${summary.firstFightWinnerWins}`);
console.log(`relay captures per match ${summary.relayCapturesPerMatch.toFixed(1)}; matches with a tower rebuild ${summary.matchesWithRebuild}`);
for (const [h, s] of Object.entries(summary.heroWinRates)) {
  const a = summary.heroAverages[h];
  console.log(`  ${h.padEnd(7)} ${comp === 'classic' ? '' : `win ${s.wins}/${s.games} = ${(s.rate * 100).toFixed(0)}%  `}K/D ${a.kills}/${a.deaths}  dmg ${a.damage}  heal ${a.healing}`);
}
if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ summary, rows }, null, 1));
  console.log(`wrote ${out}`);
}
