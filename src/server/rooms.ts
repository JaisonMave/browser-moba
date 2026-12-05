// Room authority: seats, hero choice, host role, the server-side simulation and snapshots.
// Transport-agnostic: a client is anything with send() and close().
import { randomBytes, randomInt } from 'node:crypto';
import { Simulation } from '../shared/sim';
import { DEFAULT_LINEUP, botName, buildSeats, pickHero, seatTeam } from '../shared/lineup';
import { SNAPSHOT_EVERY, TICK_RATE, isHeroId, type HeroId } from '../shared/tuning';
import type { InputCmd, MatchConfig } from '../shared/types';
import {
  RATE_BURST, RATE_PER_SEC, cleanCode, cleanName, decodeInput,
  type ClientMsg, type RoomInfo, type RoomPhase, type ServerMsg,
} from '../shared/protocol';

export interface Client {
  id: string;
  name: string;
  token: string;
  joinedAt: number;
  room: Room | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  /** Hero this player last chose; it follows them when they change seats. */
  hero: HeroId | null;
  // rate limiting
  tokens: number;
  lastRefill: number;
  dropped: number;
}

export interface RoomOptions {
  /** Simulation ticks per real tick (tests use > 1 to accelerate matches). */
  tickScale: number;
  log: (msg: string) => void;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
const MAX_QUEUE = 6;
let clientCounter = 0;

export function makeClient(send: (d: string) => void, close: (code?: number, reason?: string) => void): Client {
  return {
    id: `c${++clientCounter}${randomBytes(2).toString('hex')}`,
    name: 'Player',
    token: randomBytes(12).toString('hex'),
    joinedAt: 0,
    room: null,
    hero: null,
    send,
    close,
    tokens: RATE_BURST,
    lastRefill: Date.now(),
    dropped: 0,
  };
}

function sendMsg(c: Client, m: ServerMsg): void {
  c.send(JSON.stringify(m));
}

export class Room {
  readonly code: string;
  phase: RoomPhase = 'lobby';
  hostId = '';
  readonly clients = new Map<string, Client>();
  /** clientId per seat, null = bot. */
  readonly seats: (string | null)[] = [null, null, null, null, null, null];
  /** Hero per seat, chosen independently of the seat. Kept across rematches and lobby returns. */
  heroes: HeroId[] = [...DEFAULT_LINEUP];
  /** Seats vacated mid-match, keyed by the leaver's resume token. */
  readonly vacated = new Map<string, number>();
  sim: Simulation | null = null;
  matchId = 0;
  private queues = new Map<number, InputCmd[]>();
  private lastRecv = new Map<number, number>();
  private timer: NodeJS.Timeout | null = null;
  private loopStart = 0;
  private ticksDone = 0;
  private joinCounter = 0;
  private readonly opts: RoomOptions;
  private readonly onEmpty: (room: Room) => void;

  constructor(code: string, opts: RoomOptions, onEmpty: (room: Room) => void) {
    this.code = code;
    this.opts = opts;
    this.onEmpty = onEmpty;
  }

  seatOf(clientId: string): number {
    return this.seats.indexOf(clientId);
  }

  info(): RoomInfo {
    const host = this.clients.get(this.hostId);
    return {
      code: this.code,
      phase: this.phase,
      hostId: this.hostId,
      hostName: host?.name ?? '',
      matchId: this.matchId,
      seats: this.seats.map((cid, seat) => ({
        seat,
        team: seatTeam(seat),
        hero: this.heroes[seat],
        clientId: cid,
        name: cid ? (this.clients.get(cid)?.name ?? null) : null,
      })),
      clients: [...this.clients.values()]
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .map((c) => ({ id: c.id, name: c.name, seat: this.seatOf(c.id) >= 0 ? this.seatOf(c.id) : null })),
    };
  }

  broadcastRoom(): void {
    const info = this.info();
    for (const c of this.clients.values()) sendMsg(c, { t: 'room', room: info, you: c.id, token: c.token });
  }

  private freeSeatFor(): number {
    // Balance teams by humans, then take the lowest free seat.
    const humans = [0, 1].map((t) => this.seats.filter((s, i) => s && seatTeam(i) === t).length);
    const order = humans[0] <= humans[1] ? [0, 1, 2, 3, 4, 5] : [3, 4, 5, 0, 1, 2];
    for (const i of order) if (!this.seats[i]) return i;
    return -1;
  }

  /** Adds a client. Returns an error message when the room cannot take them. */
  add(c: Client, token?: string): string | null {
    let seat = -1;
    if (token && this.vacated.has(token)) {
      const s = this.vacated.get(token)!;
      if (!this.seats[s]) seat = s;
    }
    if (seat < 0) seat = this.freeSeatFor();
    if (seat < 0) return 'Room is full (6 players).';
    if (token && this.vacated.get(token) === seat) this.vacated.delete(token);
    for (const [tk, s] of this.vacated) if (s === seat) this.vacated.delete(tk);
    c.room = this;
    c.joinedAt = ++this.joinCounter;
    this.clients.set(c.id, c);
    this.seats[seat] = c.id;
    // In the lobby a returning player's preferred hero follows them into the seat.
    if (!this.sim && c.hero) this.applyHero(seat, c.hero);
    if (!this.hostId || !this.clients.has(this.hostId)) this.hostId = c.id;
    this.opts.log(`room ${this.code}: ${c.name} joined seat ${seat}`);
    if (this.sim) {
      // Take over the bot in that seat in the running (or finished) match.
      this.sim.setBot(seat, false, c.name);
      this.queues.set(seat, []);
      this.lastRecv.set(seat, 0);
      sendMsg(c, { t: 'start', config: this.currentConfig(), seat });
      const snap = this.sim.snapshot();
      // Do not swallow other clients' events: re-broadcast this snapshot to everyone.
      this.sendSnapshot(JSON.stringify(snap));
    }
    this.broadcastRoom();
    return null;
  }

  remove(c: Client, reason: string): void {
    if (!this.clients.has(c.id)) return;
    this.clients.delete(c.id);
    c.room = null;
    const seat = this.seatOf(c.id);
    if (seat >= 0) {
      this.seats[seat] = null;
      if (this.sim) {
        // Disconnect takeover: the seat becomes a bot with no held input.
        this.sim.setBot(seat, true, botName(this.sim.heroBySeat(seat)?.heroId ?? this.heroes[seat]));
        this.queues.delete(seat);
        this.vacated.set(c.token, seat);
      }
    }
    this.opts.log(`room ${this.code}: ${c.name} left (${reason})`);
    if (this.clients.size === 0) {
      this.destroy();
      this.onEmpty(this);
      return;
    }
    if (this.hostId === c.id) {
      // Predictable host migration: the longest-connected remaining player.
      const next = [...this.clients.values()].sort((a, b) => a.joinedAt - b.joinedAt)[0];
      this.hostId = next.id;
      this.opts.log(`room ${this.code}: host is now ${next.name}`);
    }
    this.broadcastRoom();
  }

  handle(c: Client, m: ClientMsg): void {
    const isHost = c.id === this.hostId;
    switch (m.t) {
      case 'seat': {
        if (this.phase !== 'lobby') return sendMsg(c, { t: 'err', msg: 'Seats can only change in the lobby.' });
        const s = m.seat;
        if (!Number.isInteger(s) || s < 0 || s > 5) return;
        if (this.seats[s]) return sendMsg(c, { t: 'err', msg: 'That seat is taken.' });
        const cur = this.seatOf(c.id);
        if (cur >= 0) this.seats[cur] = null;
        this.seats[s] = c.id;
        // The player keeps their hero when they move, unless a human teammate already plays it.
        const want = c.hero ?? (cur >= 0 ? this.heroes[cur] : null);
        if (want) this.applyHero(s, want);
        this.broadcastRoom();
        return;
      }
      case 'hero': {
        if (this.phase !== 'lobby') return sendMsg(c, { t: 'err', msg: 'Heroes can only change in the lobby.' });
        if (!isHeroId(m.hero)) return;
        const own = this.seatOf(c.id);
        const seat = m.seat === undefined ? own : m.seat;
        if (!Number.isInteger(seat) || seat < 0 || seat > 5) return;
        // A player picks for their own seat; the host may also pick for empty (bot) seats.
        if (seat !== own && !(isHost && !this.seats[seat])) return sendMsg(c, { t: 'err', msg: 'You can only pick for your own seat (the host can set bot seats).' });
        if (!this.applyHero(seat, m.hero)) return sendMsg(c, { t: 'err', msg: `A teammate already plays that hero.` });
        if (seat === own) c.hero = m.hero;
        this.broadcastRoom();
        return;
      }
      case 'start':
        if (!isHost) return sendMsg(c, { t: 'err', msg: 'Only the host can start.' });
        if (this.phase !== 'lobby') return;
        return this.startMatch();
      case 'rematch':
        if (!isHost) return sendMsg(c, { t: 'err', msg: 'Only the host can start a rematch.' });
        if (this.phase !== 'results') return;
        return this.startMatch();
      case 'lobby':
        if (!isHost || this.phase !== 'results') return;
        this.stopLoop();
        this.sim = null;
        this.phase = 'lobby';
        this.broadcastRoom();
        return;
      case 'in': {
        if (this.phase !== 'playing' || !this.sim) return;
        const seat = this.seatOf(c.id);
        if (seat < 0) return;
        const cmd = decodeInput(m.c);
        if (!cmd) return; // reject invalid values silently
        const last = this.lastRecv.get(seat) ?? 0;
        if (cmd.seq <= last) return; // stale or duplicate
        this.lastRecv.set(seat, cmd.seq);
        let q = this.queues.get(seat);
        if (!q) this.queues.set(seat, (q = []));
        q.push(cmd);
        // Bound added latency: merge the oldest commands, keeping their button presses.
        while (q.length > MAX_QUEUE) {
          const old = q.shift()!;
          q[0] = { ...q[0], b: q[0].b | old.b, up: q[0].up || old.up };
        }
        return;
      }
    }
  }

  /** Set a seat's hero; a bot teammate with that hero swaps. False if a human teammate has it. */
  private applyHero(seat: number, hero: HeroId): boolean {
    const humans = new Set(this.seats.map((cid, i) => (cid ? i : -1)).filter((i) => i >= 0 && i !== seat));
    const next = pickHero(this.heroes, seat, hero, humans);
    if (!next) return false;
    this.heroes = next;
    return true;
  }

  private currentConfig(): MatchConfig {
    return this.sim!.config;
  }

  private startMatch(): void {
    this.matchId++;
    const humans = new Map<number, string>();
    this.seats.forEach((cid, seat) => {
      const human = cid ? this.clients.get(cid) : undefined;
      if (human) humans.set(seat, human.name);
    });
    const config: MatchConfig = {
      matchId: this.matchId,
      seed: randomInt(1, 2 ** 31 - 1),
      mode: 'match',
      seats: buildSeats(this.heroes, humans, 'match'),
    };
    this.sim = new Simulation(config);
    this.queues.clear();
    this.lastRecv.clear();
    this.phase = 'playing';
    this.opts.log(`room ${this.code}: match ${this.matchId} started with ${this.clients.size} human(s)`);
    for (const c of this.clients.values()) sendMsg(c, { t: 'start', config, seat: this.seatOf(c.id) });
    this.broadcastRoom();
    this.startLoop();
  }

  private startLoop(): void {
    this.stopLoop();
    this.loopStart = performance.now();
    this.ticksDone = 0;
    this.timer = setInterval(() => this.pump(), 1000 / (TICK_RATE * 2));
  }

  private stopLoop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs as many fixed ticks as real time (times tickScale) calls for. */
  private pump(): void {
    const sim = this.sim;
    if (!sim) return;
    const due = Math.floor(((performance.now() - this.loopStart) / 1000) * TICK_RATE * this.opts.tickScale);
    let n = due - this.ticksDone;
    const maxCatchUp = 8 * this.opts.tickScale;
    if (n > maxCatchUp) {
      // Fell behind (e.g. process stalled): skip ahead rather than spiral.
      this.ticksDone = due - maxCatchUp;
      n = maxCatchUp;
    }
    const snapEvery = SNAPSHOT_EVERY * Math.max(1, Math.round(this.opts.tickScale));
    for (let i = 0; i < n; i++) {
      this.ticksDone++;
      for (const [seat, q] of this.queues) {
        const cmd = q.shift();
        if (cmd) sim.setInput(seat, cmd);
      }
      sim.step();
      if (sim.result || sim.tick % snapEvery === 0) {
        this.sendSnapshot(JSON.stringify(sim.snapshot()));
      }
      if (sim.result) {
        this.phase = 'results';
        this.stopLoop();
        this.opts.log(`room ${this.code}: match ${this.matchId} ended, winner ${sim.result.winner} at ${sim.result.duration}s`);
        this.broadcastRoom();
        return;
      }
    }
  }

  private sendSnapshot(json: string): void {
    const sim = this.sim;
    if (!sim) return;
    for (const c of this.clients.values()) {
      const seat = this.seatOf(c.id);
      const ack = seat >= 0 ? (sim.heroBySeat(seat)?.lastSeq ?? 0) : 0;
      c.send(`{"t":"snap","ack":${ack},"s":${json}}`);
    }
  }

  destroy(): void {
    this.stopLoop();
    this.sim = null;
  }
}

export class RoomManager {
  readonly rooms = new Map<string, Room>();
  readonly opts: RoomOptions;

  constructor(opts: Partial<RoomOptions> = {}) {
    this.opts = { tickScale: opts.tickScale ?? 1, log: opts.log ?? (() => {}) };
  }

  private newCode(): string {
    for (;;) {
      let s = '';
      for (let i = 0; i < 4; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
      if (!this.rooms.has(s)) return s;
    }
  }

  /** Rate limit: token bucket per client. Returns false when the message must be dropped. */
  private allow(c: Client): boolean {
    const now = Date.now();
    c.tokens = Math.min(RATE_BURST, c.tokens + ((now - c.lastRefill) / 1000) * RATE_PER_SEC);
    c.lastRefill = now;
    if (c.tokens >= 1) {
      c.tokens -= 1;
      return true;
    }
    c.dropped++;
    if (c.dropped > 300) c.close(1008, 'Too many messages');
    return false;
  }

  onMessage(c: Client, raw: string): void {
    if (!this.allow(c)) return;
    let m: ClientMsg;
    try {
      m = JSON.parse(raw);
    } catch {
      return sendMsg(c, { t: 'err', msg: 'Malformed message.' });
    }
    if (!m || typeof m !== 'object' || typeof (m as { t?: unknown }).t !== 'string') return;
    switch (m.t) {
      case 'ping':
        if (typeof m.n === 'number') sendMsg(c, { t: 'pong', n: m.n });
        return;
      case 'create': {
        if (c.room) c.room.remove(c, 'switched room');
        c.name = cleanName(m.name);
        const room = new Room(this.newCode(), this.opts, (r) => this.rooms.delete(r.code));
        this.rooms.set(room.code, room);
        this.opts.log(`room ${room.code} created by ${c.name}`);
        room.add(c);
        return;
      }
      case 'join': {
        const code = cleanCode(m.code);
        const room = code ? this.rooms.get(code) : undefined;
        if (!room) return sendMsg(c, { t: 'err', msg: `Room ${code ?? ''} not found.` });
        if (c.room === room) return;
        if (c.room) c.room.remove(c, 'switched room');
        c.name = cleanName(m.name);
        const err = room.add(c, typeof m.token === 'string' ? m.token.slice(0, 64) : undefined);
        if (err) sendMsg(c, { t: 'err', msg: err });
        return;
      }
      case 'leave':
        if (c.room) c.room.remove(c, 'left');
        sendMsg(c, { t: 'left' });
        return;
      default:
        if (c.room) c.room.handle(c, m);
    }
  }

  onClose(c: Client): void {
    if (c.room) c.room.remove(c, 'disconnected');
  }

  shutdown(): void {
    for (const r of this.rooms.values()) r.destroy();
    this.rooms.clear();
  }
}
