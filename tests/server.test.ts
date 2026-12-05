import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { startGameServer, type GameServer } from '../src/server/app';
import type { RoomInfo, ServerMsg, WireInput } from '../src/shared/protocol';
import type { MatchConfig, Snapshot } from '../src/shared/types';

const servers: GameServer[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  for (const s of servers.splice(0)) await s.close();
});

async function server(tickScale = 1, lagMs = 0): Promise<GameServer> {
  const s = await startGameServer({ port: 0, host: '127.0.0.1', tickScale, lagMs });
  servers.push(s);
  return s;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

class TestClient {
  ws: WebSocket;
  msgs: ServerMsg[] = [];
  room: RoomInfo | null = null;
  you = '';
  token = '';
  config: MatchConfig | null = null;
  seat = -1;
  snap: Snapshot | null = null;
  ack = 0;
  snaps = 0;
  errors: string[] = [];
  closed = false;
  closeCode = 0;
  seq = 0;

  constructor(port: number) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    sockets.push(this.ws);
    this.ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as ServerMsg;
      this.msgs.push(m);
      if (m.t === 'room') {
        this.room = m.room;
        this.you = m.you;
        this.token = m.token;
      } else if (m.t === 'start') {
        this.config = m.config;
        this.seat = m.seat;
      } else if (m.t === 'snap') {
        this.snap = m.s as Snapshot;
        this.ack = m.ack;
        this.snaps++;
      } else if (m.t === 'err') this.errors.push(m.msg);
    });
    this.ws.on('close', (code) => {
      this.closed = true;
      this.closeCode = code;
    });
  }

  open(): Promise<void> {
    return new Promise((r) => (this.ws.readyState === WebSocket.OPEN ? r() : this.ws.once('open', () => r())));
  }

  send(m: unknown): void {
    this.ws.send(JSON.stringify(m));
  }

  input(p: Partial<{ mx: number; my: number; ax: number; ay: number; b: number; up: number }> = {}): number {
    const w: WireInput = [++this.seq, p.mx ?? 0, p.my ?? 0, p.ax ?? 800, p.ay ?? 560, p.b ?? 0, p.up ?? 0];
    this.send({ t: 'in', c: w });
    return this.seq;
  }

  me() {
    return this.snap?.heroes.find((h) => h.seat === this.seat);
  }
}

async function until(fn: () => boolean, ms = 5000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await wait(10);
  }
}

async function connect(port: number, n: number): Promise<TestClient[]> {
  const cs = Array.from({ length: n }, () => new TestClient(port));
  await Promise.all(cs.map((c) => c.open()));
  return cs;
}

async function makeRoom(port: number, n: number): Promise<TestClient[]> {
  const cs = await connect(port, n);
  cs[0].send({ t: 'create', name: 'Host' });
  await until(() => !!cs[0].room, 3000, 'room');
  const code = cs[0].room!.code;
  for (let i = 1; i < n; i++) {
    cs[i].send({ t: 'join', code, name: `P${i}` });
    await until(() => !!cs[i].room, 3000, 'join');
  }
  await until(() => cs.every((c) => c.room?.clients.length === n), 3000, 'all joined');
  return cs;
}

describe('rooms and lobby', () => {
  it('creates a room with a 4-letter code and lets a second client join', async () => {
    const s = await server();
    const [a, b] = await makeRoom(s.port, 2);
    expect(a.room!.code).toMatch(/^[A-Z]{4}$/);
    expect(b.room!.code).toBe(a.room!.code);
    expect(a.room!.hostId).toBe(a.you);
    const seats = a.room!.seats.filter((x) => x.clientId).map((x) => x.seat);
    expect(new Set(seats).size).toBe(2);
    // Teams are balanced on join
    expect(a.room!.seats.find((x) => x.clientId === a.you)!.team).not.toBe(a.room!.seats.find((x) => x.clientId === b.you)!.team);
  });

  it('six clients get six unique seats; a seventh is refused', async () => {
    const s = await server();
    const cs = await makeRoom(s.port, 6);
    const seats = cs.map((c) => c.room!.seats.find((x) => x.clientId === c.you)!.seat);
    expect(new Set(seats).size).toBe(6);
    const [seventh] = await connect(s.port, 1);
    seventh.send({ t: 'join', code: cs[0].room!.code, name: 'Late' });
    await until(() => seventh.errors.length > 0, 3000, 'full error');
    expect(seventh.errors[0]).toMatch(/full/i);
  });

  it('hero selection: a client can move to a free seat but not a taken one', async () => {
    const s = await server();
    const [a, b] = await makeRoom(s.port, 2);
    const bSeat = a.room!.seats.find((x) => x.clientId === b.you)!.seat;
    a.send({ t: 'seat', seat: bSeat });
    await until(() => a.errors.length > 0, 2000, 'taken');
    a.send({ t: 'seat', seat: 2 });
    await until(() => a.room!.seats[2].clientId === a.you, 2000, 'moved');
    expect(b.room!.seats[2].clientId).toBe(a.you);
  });

  it('only the host can start; bots fill empty seats', async () => {
    const s = await server();
    const [a, b] = await makeRoom(s.port, 2);
    b.send({ t: 'start' });
    await until(() => b.errors.length > 0, 2000, 'non-host refused');
    a.send({ t: 'start' });
    await until(() => !!a.config && !!b.config, 3000, 'start');
    expect(a.config!.seats.filter((x) => x.bot).length).toBe(4);
    expect(a.config!.matchId).toBe(1);
    await until(() => !!a.snap && !!b.snap, 3000, 'snapshots');
  });

  it('when the host leaves, the longest-connected player becomes host', async () => {
    const s = await server();
    const [a, b, c] = await makeRoom(s.port, 3);
    a.ws.close();
    await until(() => b.room?.clients.length === 2, 3000, 'host gone');
    expect(b.room!.hostId).toBe(b.you);
    expect(c.room!.hostId).toBe(b.you);
  });

  it('rooms are isolated and are removed when the last player leaves', async () => {
    const s = await server();
    const [a] = await makeRoom(s.port, 1);
    const [b] = await makeRoom(s.port, 1);
    expect(a.room!.code).not.toBe(b.room!.code);
    expect(s.rooms.rooms.size).toBe(2);
    a.send({ t: 'start' });
    await until(() => !!a.snap, 3000, 'a snap');
    await wait(200);
    expect(b.snaps).toBe(0); // nothing from room A leaks into room B
    expect(b.room!.clients.length).toBe(1);
    a.send({ t: 'leave' });
    await until(() => s.rooms.rooms.size === 1, 2000, 'room A removed');
    b.ws.close();
    await until(() => s.rooms.rooms.size === 0, 2000, 'room B removed');
  });

  it('joining an unknown code reports an error', async () => {
    const s = await server();
    const [a] = await connect(s.port, 1);
    a.send({ t: 'join', code: 'ZZZZ', name: 'x' });
    await until(() => a.errors.length > 0, 2000, 'error');
    expect(a.errors[0]).toMatch(/not found/i);
  });
});

describe('match traffic', () => {
  it('applies inputs in sequence and acknowledges the last processed one', async () => {
    const s = await server();
    const [a] = await makeRoom(s.port, 1);
    a.send({ t: 'start' });
    await until(() => !!a.snap, 3000, 'snap');
    const x0 = a.me()!.x;
    let last = 0;
    for (let i = 0; i < 15; i++) {
      last = a.input({ mx: a.seat < 3 ? 1 : -1 });
      await wait(33);
    }
    await until(() => a.ack >= last, 3000, 'ack');
    expect(Math.abs(a.me()!.x - x0)).toBeGreaterThan(50);
  });

  it('ignores stale, malformed and out-of-range inputs', async () => {
    const s = await server();
    const [a] = await makeRoom(s.port, 1);
    a.send({ t: 'start' });
    await until(() => !!a.snap, 3000, 'snap');
    a.seq = 100;
    a.input({});
    await until(() => a.ack === 101, 2000, 'ack 101');
    a.send({ t: 'in', c: [50, 1, 0, 800, 560, 0, 0] }); // stale
    a.send({ t: 'in', c: [102, 5, 0, 800, 560, 0, 0] }); // mx out of range
    a.send({ t: 'in', c: [103, 1, 0, 99999, 560, 0, 0] }); // aim out of range
    a.send({ t: 'in', c: [104, 1, 0, 800, 560, 64, 0] }); // unknown button bits
    a.send({ t: 'in', c: 'nope' });
    a.ws.send('{not json');
    await wait(300);
    expect(a.ack).toBe(101);
    expect(a.closed).toBe(false);
  });

  it('closes connections that send oversized messages', async () => {
    const s = await server();
    const [a] = await connect(s.port, 1);
    a.ws.send(JSON.stringify({ t: 'create', name: 'x'.repeat(5000) }));
    await until(() => a.closed, 3000, 'closed');
    expect(a.closeCode).toBe(1009);
  });

  it('rate-limits floods by dropping excess messages', async () => {
    const s = await server();
    const [a] = await connect(s.port, 1);
    for (let i = 0; i < 400; i++) a.send({ t: 'ping', n: i });
    await wait(400);
    const pongs = a.msgs.filter((m) => m.t === 'pong').length;
    expect(pongs).toBeLessThan(400);
    expect(pongs).toBeGreaterThan(100);
  });

  it('disconnect hands the seat to a bot with no held input, and the player can resume it', async () => {
    const s = await server();
    const [a, b] = await makeRoom(s.port, 2);
    a.send({ t: 'start' });
    await until(() => !!a.snap && !!b.snap, 3000, 'snaps');
    const aSeat = a.seat;
    const token = a.token;
    const code = a.room!.code;
    // Hold movement, then drop the connection mid-stride.
    for (let i = 0; i < 5; i++) {
      a.input({ mx: 1 });
      await wait(33);
    }
    a.ws.terminate();
    await until(() => b.snap!.heroes.find((h) => h.seat === aSeat)!.bot === true, 3000, 'bot takeover');
    expect(b.room!.clients.length).toBe(1);
    expect(s.rooms.rooms.size).toBe(1); // room kept alive while a human remains
    // Resume with the token from the first connection.
    const [a2] = await connect(s.port, 1);
    a2.send({ t: 'join', code, name: 'Back', token });
    await until(() => a2.seat >= 0, 3000, 'resume start');
    expect(a2.seat).toBe(aSeat);
    await until(() => b.snap!.heroes.find((h) => h.seat === aSeat)!.bot === false, 3000, 'human again');
    expect(b.snap!.heroes.find((h) => h.seat === aSeat)!.n).toBe('Back');
  });

  it('a client joining a running match takes over a bot seat', async () => {
    const s = await server();
    const [a] = await makeRoom(s.port, 1);
    a.send({ t: 'start' });
    await until(() => !!a.snap, 3000, 'snap');
    const [late] = await connect(s.port, 1);
    late.send({ t: 'join', code: a.room!.code, name: 'Late' });
    await until(() => late.seat >= 0 && !!late.snap, 3000, 'late start');
    expect(late.seat).not.toBe(a.seat);
    expect(late.me()!.bot).toBe(false);
  });

  it('simulated latency still delivers ordered snapshots and acks', async () => {
    const s = await server(1, 60);
    const [a] = await makeRoom(s.port, 1);
    a.send({ t: 'start' });
    await until(() => !!a.snap, 4000, 'snap');
    const t0 = Date.now();
    const seq = a.input({ mx: 1 });
    await until(() => a.ack >= seq, 3000, 'ack');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(100); // ~2 x 60 ms
  });
});

describe('accelerated full match over the network', () => {
  it('all clients see the same winner; upgrade, rematch and lobby work', async () => {
    const s = await server(40);
    const [a, b] = await makeRoom(s.port, 2);
    a.send({ t: 'start' });
    await until(() => !!a.snap && !!b.snap, 3000, 'snaps');
    // Choose the Q upgrade once 4:00 has passed.
    await until(() => (a.snap?.time ?? 0) > 241, 20000, '4:00');
    a.input({ up: 1 });
    await until(() => a.me()?.up === 1, 3000, 'upgrade applied');
    await until(() => !!a.snap?.result && !!b.snap?.result, 60000, 'result');
    expect(a.snap!.result!.winner).toBe(b.snap!.result!.winner);
    expect(a.snap!.result!.matchId).toBe(1);
    await until(() => a.room?.phase === 'results', 2000, 'results phase');
    b.send({ t: 'rematch' }); // not host: refused
    await until(() => b.errors.length > 0, 2000, 'refused');
    a.send({ t: 'rematch' });
    await until(() => a.config?.matchId === 2 && b.config?.matchId === 2, 3000, 'rematch');
    await until(() => a.snap?.matchId === 2, 3000, 'fresh snapshots');
    expect(a.snap!.time).toBeLessThan(30);
    expect(a.snap!.result).toBeNull();
    expect(a.snap!.structs.every((x) => x.alive)).toBe(true);
    // finish it and go back to the lobby
    await until(() => !!a.snap?.result, 60000, 'second result');
    await until(() => a.room?.phase === 'results', 2000, 'results phase 2');
    a.send({ t: 'lobby' });
    await until(() => a.room?.phase === 'lobby' && b.room?.phase === 'lobby', 2000, 'lobby');
  }, 150000);
});

describe('hero picks are independent of seats', () => {
  const seatOf = (c: TestClient) => c.room!.seats.find((x) => x.clientId === c.you)!;

  it('players pick any of the five heroes; mirrors across teams are allowed, repeats within a team are not', async () => {
    const s = await server();
    const [a, b, c] = await makeRoom(s.port, 3);
    // Put a and c on the same team (West), b on East.
    const westFree = () => a.room!.seats.find((x) => x.team === 0 && !x.clientId)!.seat;
    const eastFree = () => a.room!.seats.find((x) => x.team === 1 && !x.clientId)!.seat;
    if (seatOf(a).team !== 0) a.send({ t: 'seat', seat: westFree() });
    await until(() => seatOf(a).team === 0, 3000, 'a west');
    b.send({ t: 'seat', seat: eastFree() });
    await until(() => seatOf(b).team === 1, 3000, 'b east');
    if (seatOf(c).team !== 0) c.send({ t: 'seat', seat: westFree() });
    await until(() => seatOf(c).team === 0, 3000, 'c west');
    a.send({ t: 'hero', hero: 'harrow' });
    b.send({ t: 'hero', hero: 'harrow' }); // mirror on the other team
    await until(() => seatOf(a).hero === 'harrow' && seatOf(b).hero === 'harrow', 3000, 'mirror');
    // A human teammate already plays Harrow: refused.
    c.send({ t: 'hero', hero: 'harrow' });
    await until(() => c.errors.length > 0, 3000, 'conflict error');
    expect(seatOf(c).hero).not.toBe('harrow');
    c.send({ t: 'hero', hero: 'tessel' });
    await until(() => seatOf(c).hero === 'tessel', 3000, 'tessel');
    // The host fills an empty bot seat; a non-host cannot.
    const botSeat = a.room!.seats.find((x) => x.team === 1 && !x.clientId)!.seat;
    b.send({ t: 'hero', hero: 'tessel', seat: botSeat });
    await wait(150);
    expect(a.room!.seats.find((x) => x.seat === botSeat)!.hero).not.toBe('tessel');
    a.send({ t: 'hero', hero: 'tessel', seat: botSeat });
    await until(() => a.room!.seats.find((x) => x.seat === botSeat)!.hero === 'tessel', 3000, 'host bot pick');
    // The match starts with exactly these heroes.
    a.send({ t: 'start' });
    await until(() => !!a.config && !!b.config && !!c.config, 3000, 'start');
    const heroAt = (seat: number) => a.config!.seats.find((x) => x.seat === seat)!.hero;
    expect(heroAt(a.seat)).toBe('harrow');
    expect(heroAt(b.seat)).toBe('harrow');
    expect(heroAt(c.seat)).toBe('tessel');
    expect(heroAt(botSeat)).toBe('tessel');
    await until(() => !!a.snap, 3000, 'snap');
    expect(a.snap!.heroes.find((h) => h.seat === a.seat)!.h).toBe('harrow');
  });

  it('moving seats keeps your hero', async () => {
    const s = await server();
    const [a] = await makeRoom(s.port, 1);
    a.send({ t: 'hero', hero: 'tessel' });
    await until(() => seatOf(a).hero === 'tessel', 3000, 'pick');
    for (const target of [4, 0, 5]) {
      if (seatOf(a).seat === target) continue;
      a.send({ t: 'seat', seat: target });
      await until(() => seatOf(a).seat === target, 3000, `seat ${target}`);
      expect(seatOf(a).hero).toBe('tessel');
    }
  });

  it('a picked hero survives bot takeover, reconnect and rematch', async () => {
    const s = await server(40);
    const [a, b] = await makeRoom(s.port, 2);
    a.send({ t: 'hero', hero: 'harrow' });
    b.send({ t: 'hero', hero: 'tessel' });
    await until(() => seatOf(a).hero === 'harrow' && seatOf(b).hero === 'tessel', 3000, 'picks');
    a.send({ t: 'start' });
    await until(() => !!a.snap && !!b.snap, 3000, 'snaps');
    const bSeat = b.seat;
    const token = b.token;
    const code = b.room!.code;
    b.ws.terminate();
    await until(() => a.snap!.heroes.find((h) => h.seat === bSeat)!.bot, 3000, 'bot takeover');
    const held = a.snap!.heroes.find((h) => h.seat === bSeat)!;
    expect(held.h).toBe('tessel');
    expect(held.n).toBe('Tessel bot');
    const [b2] = await connect(s.port, 1);
    b2.send({ t: 'join', code, name: 'Back', token });
    await until(() => b2.seat === bSeat && !!b2.snap, 3000, 'reconnect');
    expect(b2.me()!.h).toBe('tessel');
    expect(b2.me()!.bot).toBe(false);
    // Let the accelerated match finish, then rematch: same heroes.
    await until(() => !!a.snap?.result || a.room?.phase === 'results', 60000, 'match end');
    await until(() => a.room?.phase === 'results', 5000, 'results');
    const firstMatch = a.config!.matchId;
    a.send({ t: 'rematch' });
    await until(() => a.config!.matchId !== firstMatch && b2.config?.matchId === a.config!.matchId, 5000, 'rematch');
    expect(a.config!.seats.find((x) => x.seat === a.seat)!.hero).toBe('harrow');
    expect(a.config!.seats.find((x) => x.seat === bSeat)!.hero).toBe('tessel');
  }, 90000);
});
