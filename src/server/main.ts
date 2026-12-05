// Production / development entry point.
//   PORT       listening port (default 8080)
//   HOST       bind address (default 0.0.0.0 so friends on your network can join)
//   TICK_SCALE simulation speed multiplier for accelerated testing (default 1)
//   LAG_MS     artificial one-way latency for testing (default 0)
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGameServer } from './app';

const here = dirname(fileURLToPath(import.meta.url));
const candidates = [join(here, '../client'), join(here, '../../dist/client')];
const staticDir = candidates.find((d) => existsSync(join(d, 'index.html'))) ?? null;

const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? '0.0.0.0';
const tickScale = Math.max(1, Number(process.env.TICK_SCALE ?? 1));
const lagMs = Number(process.env.LAG_MS ?? 0);
const quiet = process.env.QUIET === '1';

const server = await startGameServer({
  port,
  host,
  staticDir,
  tickScale,
  lagMs,
  log: quiet ? () => {} : (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`),
});

const lan = Object.values(networkInterfaces())
  .flat()
  .filter((n) => n && n.family === 'IPv4' && !n.internal)
  .map((n) => n!.address);
console.log(`BrowserMOBA server listening on port ${server.port}`);
if (staticDir) {
  console.log(`  Play here:          http://localhost:${server.port}/`);
  for (const ip of lan) console.log(`  Friends on your LAN: http://${ip}:${server.port}/`);
} else {
  console.log('  No built client found; run "npm run build" or use "npm run dev" (client on http://localhost:5173/).');
}
if (tickScale !== 1) console.log(`  TICK_SCALE=${tickScale} (accelerated simulation)`);
if (lagMs) console.log(`  LAG_MS=${lagMs} (simulated latency each way)`);

const stop = () => {
  void server.close().then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
