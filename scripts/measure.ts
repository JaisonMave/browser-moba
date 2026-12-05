// Accelerated bot-vs-bot matches: measures duration, first tower time and relay use.
// Usage: npm run measure -- [matches=8] [humansIdle=0]
import { Simulation, defaultSeats } from '../src/shared/sim';
import { TICK_RATE, MATCH } from '../src/shared/tuning';

const count = Number(process.argv[2] ?? 8);
const idleHumans = Number(process.argv[3] ?? 0);

const fmt = (s: number | null) => (s === null ? '  -  ' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const rows: { dur: number; first: number | null; caps: number; winner: number; reason: string }[] = [];
const t0 = Date.now();
for (let i = 0; i < count; i++) {
  const humans = new Map<number, string>();
  for (let s = 0; s < idleHumans; s++) humans.set(s, `idle${s}`);
  const sim = new Simulation({ matchId: i + 1, seed: 1000 + i * 7919, mode: 'match', seats: defaultSeats(humans) });
  const max = (MATCH.timeLimit + 5) * TICK_RATE;
  while (!sim.result && sim.tick < max) {
    sim.step();
    if (sim.tick % 60 === 0) sim.snapshot(); // drain events like a real host would
  }
  const r = sim.result!;
  const first = [r.towerDown[0], r.towerDown[1]].filter((x): x is number => x !== null).sort((a, b) => a - b)[0] ?? null;
  rows.push({ dur: r.duration, first, caps: r.relayCaptures[0] + r.relayCaptures[1], winner: r.winner, reason: r.reason });
  console.log(
    `match ${i + 1}: ${fmt(r.duration)} winner=${r.winner === -1 ? 'draw' : r.winner === 0 ? 'West' : 'East'} (${r.reason}) ` +
      `firstTower=${fmt(first)} relay W${r.relayCaptures[0]}/E${r.relayCaptures[1]} shieldedWaves W${r.shieldedWaves[0]}/E${r.shieldedWaves[1]} ` +
      `K/D ${r.players.map((p) => `${p.kills}/${p.deaths}`).join(' ')}`,
  );
}
const durs = rows.map((r) => r.dur).sort((a, b) => a - b);
const avg = durs.reduce((a, b) => a + b, 0) / durs.length;
console.log(`\n${count} matches in ${((Date.now() - t0) / 1000).toFixed(1)}s real time`);
console.log(`duration min ${fmt(durs[0])} median ${fmt(durs[Math.floor(durs.length / 2)])} max ${fmt(durs[durs.length - 1])} mean ${fmt(avg)}`);
console.log(`in 8-12 min target: ${rows.filter((r) => r.dur >= 480 && r.dur <= 720).length}/${count}; timeouts: ${rows.filter((r) => r.reason === 'timeout').length}`);
const firsts = rows.map((r) => r.first).filter((x): x is number => x !== null);
console.log(`first tower mean ${fmt(firsts.reduce((a, b) => a + b, 0) / Math.max(1, firsts.length))}; relay captures/match mean ${(rows.reduce((a, r) => a + r.caps, 0) / count).toFixed(1)}`);
