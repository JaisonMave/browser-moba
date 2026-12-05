// HTTP + WebSocket server: serves the built client and hosts rooms on one port.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, statSync, createReadStream } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { networkInterfaces } from 'node:os';
import { WebSocketServer, type WebSocket } from 'ws';
import { MAX_MESSAGE_BYTES, WS_PATH } from '../shared/protocol';
import { RoomManager, makeClient } from './rooms';

export interface GameServerOptions {
  port: number;
  host?: string;
  /** Directory with the built client (index.html). Optional in development. */
  staticDir?: string | null;
  tickScale?: number;
  /** Artificial one-way delay in ms applied to every message in both directions. */
  lagMs?: number;
  log?: (msg: string) => void;
}

export interface GameServer {
  port: number;
  rooms: RoomManager;
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
};

function serveStatic(root: string, req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? '/', 'http://x');
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || !extname(rel)) rel = '/index.html';
  const file = normalize(join(root, rel));
  if (!file.startsWith(root + sep) && file !== root) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'cache-control': rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(res);
}

export function startGameServer(opts: GameServerOptions): Promise<GameServer> {
  const log = opts.log ?? (() => {});
  const lag = Math.max(0, opts.lagMs ?? 0);
  const rooms = new RoomManager({ tickScale: opts.tickScale ?? 1, log });
  const root = opts.staticDir ? resolve(opts.staticDir) : null;

  const http = createServer((req, res) => {
    if (req.url === '/info') {
      // Addresses friends on the same network can use to reach this host.
      const lan = Object.values(networkInterfaces())
        .flat()
        .filter((n) => n && n.family === 'IPv4' && !n.internal)
        .map((n) => n!.address);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache' });
      res.end(JSON.stringify({ lan }));
      return;
    }
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, rooms: rooms.rooms.size, tickScale: rooms.opts.tickScale, lagMs: lag }));
      return;
    }
    if (root) serveStatic(root, req, res);
    else res.writeHead(404, { 'content-type': 'text/plain' }).end('Client not built. Use the Vite dev server (npm run dev) or run npm run build.');
  });

  const wss = new WebSocketServer({ server: http, path: WS_PATH, maxPayload: MAX_MESSAGE_BYTES });
  const alive = new WeakMap<WebSocket, boolean>();

  wss.on('connection', (ws) => {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    const send = (d: string) => {
      const out = () => {
        if (ws.readyState === ws.OPEN) ws.send(d);
      };
      if (lag) setTimeout(out, lag);
      else out();
    };
    const client = makeClient(send, (code, reason) => ws.close(code, reason));
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const raw = data.toString();
      if (lag) setTimeout(() => rooms.onMessage(client, raw), lag);
      else rooms.onMessage(client, raw);
    });
    ws.on('close', () => rooms.onClose(client));
    ws.on('error', () => ws.terminate());
  });

  // Detect dead connections (closed laptops, pulled cables) and free their seats.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, 10000);

  return new Promise((resolvePromise, reject) => {
    http.once('error', reject);
    http.listen(opts.port, opts.host ?? '0.0.0.0', () => {
      const addr = http.address();
      const port = typeof addr === 'object' && addr ? addr.port : opts.port;
      resolvePromise({
        port,
        rooms,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(heartbeat);
            rooms.shutdown();
            for (const ws of wss.clients) ws.terminate();
            wss.close();
            http.close(() => done());
            http.closeAllConnections?.();
          }),
      });
    });
  });
}
